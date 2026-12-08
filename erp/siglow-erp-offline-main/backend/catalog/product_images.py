import os
import sqlite3
from hashlib import sha256
from contextlib import closing
from pathlib import Path

from django.conf import settings


DEFAULT_PRODUCT_HUB_DB = (
    Path(os.getenv("LOCALAPPDATA", Path.home()))
    / "SIGLOW-ERP"
    / "integrations"
    / "product-hub.sqlite"
)

IMAGE_MIME_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
MAX_PRODUCT_IMAGE_SIZE = 10 * 1024 * 1024
_PRODUCT_IMAGE_ID_CACHE = {"signature": None, "ids": frozenset()}


class UnsupportedProductImage(ValueError):
    pass


def validate_uploaded_product_image(uploaded):
    name = str(getattr(uploaded, "name", ""))
    extension = Path(name).suffix.lower()
    if extension not in IMAGE_MIME_TYPES:
        raise UnsupportedProductImage("只允许上传 JPG、PNG、WebP 或 GIF 图片。")
    if getattr(uploaded, "size", 0) > MAX_PRODUCT_IMAGE_SIZE:
        raise UnsupportedProductImage("商品图片不能超过 10 MB。")

    position = uploaded.tell() if hasattr(uploaded, "tell") else 0
    header = uploaded.read(16)
    if hasattr(uploaded, "seek"):
        uploaded.seek(position)
    signatures = {
        ".jpg": header.startswith(b"\xff\xd8\xff"),
        ".jpeg": header.startswith(b"\xff\xd8\xff"),
        ".png": header.startswith(b"\x89PNG\r\n\x1a\n"),
        ".gif": header.startswith((b"GIF87a", b"GIF89a")),
        ".webp": header.startswith(b"RIFF") and header[8:12] == b"WEBP",
    }
    if not signatures.get(extension, False):
        raise UnsupportedProductImage("文件内容与图片格式不匹配。")
    return IMAGE_MIME_TYPES[extension]


def product_hub_db_path():
    return Path(os.getenv("PRODUCT_HUB_DB", str(DEFAULT_PRODUCT_HUB_DB))).resolve()


def registered_product_image_ids():
    """Return Panda product ids that have a supported latest image asset.

    Product list serializers call this for every row, so the product-hub
    database is indexed once per database revision instead of opened once per
    product.  The signature also keeps long-running workers fresh after the
    read-only product hub database is replaced or updated.
    """
    database = product_hub_db_path()
    if not database.is_file():
        signature = (str(database), None, None)
        _PRODUCT_IMAGE_ID_CACHE.update(signature=signature, ids=frozenset())
        return _PRODUCT_IMAGE_ID_CACHE["ids"]

    stat = database.stat()
    signature = (str(database), stat.st_mtime_ns, stat.st_size)
    if _PRODUCT_IMAGE_ID_CACHE["signature"] == signature:
        return _PRODUCT_IMAGE_ID_CACHE["ids"]

    supported_extensions = tuple(IMAGE_MIME_TYPES)
    placeholders = ",".join("?" for _ in supported_extensions)
    connection = sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)
    connection.execute("PRAGMA query_only = ON")
    with closing(connection):
        with closing(
            connection.execute(
                f"""
                SELECT DISTINCT panda_id
                FROM assets
                WHERE is_latest=1
                  AND LOWER(
                    CASE
                      WHEN extension IS NULL OR extension='' THEN
                        CASE
                          WHEN INSTR(filename, '.') > 0 THEN SUBSTR(filename, INSTR(filename, '.'))
                          ELSE ''
                        END
                      WHEN SUBSTR(extension, 1, 1)='.' THEN extension
                      ELSE '.' || extension
                    END
                  ) IN ({placeholders})
                """,
                supported_extensions,
            )
        ) as cursor:
            image_ids = frozenset(str(row[0]).strip() for row in cursor if str(row[0] or "").strip())

    _PRODUCT_IMAGE_ID_CACHE.update(signature=signature, ids=image_ids)
    return image_ids


def has_registered_product_image(panda_id):
    panda_id = str(panda_id or "").strip()
    if not panda_id:
        return False
    if panda_id in registered_product_image_ids():
        return True
    return cached_product_image(panda_id) is not None


def product_image_cache_dir():
    return Path(
        os.getenv("PRODUCT_IMAGE_CACHE_DIR", str(Path(settings.MEDIA_ROOT) / "product-image-cache"))
    ).resolve()


def product_image_cache_path(panda_id, extension):
    identity = sha256(str(panda_id).encode("utf-8")).hexdigest()
    return product_image_cache_dir() / f"{identity}{extension}"


def product_image_record(panda_id):
    panda_id = str(panda_id or "").strip()
    database = product_hub_db_path()
    if not panda_id or not database.is_file():
        return None

    connection = sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only = ON")
    with closing(connection):
        with closing(
            connection.execute(
                """
                SELECT id,source_path,filename,extension,source_language
                FROM assets
                WHERE panda_id=? AND is_latest=1
                ORDER BY CASE source_language WHEN 'zh' THEN 0 WHEN 'it' THEN 1 ELSE 2 END,id
                LIMIT 1
                """,
                (panda_id,),
            )
        ) as cursor:
            row = cursor.fetchone()

    if row is None:
        return None
    source_path = Path(row["source_path"])
    extension = str(row["extension"] or source_path.suffix).lower()
    if extension and not extension.startswith("."):
        extension = f".{extension}"
    content_type = IMAGE_MIME_TYPES.get(extension)
    if not content_type:
        raise UnsupportedProductImage(f"Unsupported image extension: {extension or '(none)'}")
    return {
        "asset_id": row["id"],
        "source_path": source_path,
        "cache_path": product_image_cache_path(panda_id, extension),
        "filename": row["filename"] or source_path.name,
        "content_type": content_type,
        "source_language": row["source_language"] or "unknown",
    }


def cached_product_image(panda_id):
    identity = sha256(str(panda_id or "").strip().encode("utf-8")).hexdigest()
    if not str(panda_id or "").strip():
        return None
    for extension, content_type in IMAGE_MIME_TYPES.items():
        candidate = product_image_cache_dir() / f"{identity}{extension}"
        if candidate.is_file():
            return {
                "asset_id": f"cache:{identity[:12]}",
                "source_path": candidate,
                "cache_path": candidate,
                "path": candidate,
                "filename": candidate.name,
                "content_type": content_type,
                "source_language": "cached",
                "storage": "cache",
            }
    return None


def primary_product_image(panda_id):
    image = product_image_record(panda_id)
    if image is None:
        return cached_product_image(panda_id)
    if image["cache_path"].is_file():
        image["path"] = image["cache_path"]
        image["storage"] = "cache"
        return image
    if image["source_path"].is_file():
        image["path"] = image["source_path"]
        image["storage"] = "source"
        return image
    return cached_product_image(panda_id)
