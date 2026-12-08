import hashlib
import json
import os
import secrets
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from pathlib import PurePosixPath


APP_NAME = "SIGLOW-ERP"
BACKUP_FORMAT = "siglow-erp-offline-backup-v1"
RELEASE_VERSION = "2026.11.30.1"
MAX_RESTORE_BYTES = 10 * 1024 * 1024 * 1024


def bundle_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS")).resolve()
    return Path(__file__).resolve().parents[1]


def data_root() -> Path:
    override = os.getenv("SIGLOW_OFFLINE_DATA_DIR")
    if override:
        return Path(override).expanduser().resolve()
    local_app_data = os.getenv("LOCALAPPDATA")
    if not local_app_data:
        raise RuntimeError("LOCALAPPDATA 不可用，无法建立离线数据目录。")
    return (Path(local_app_data) / APP_NAME / "data").resolve()


def frontend_root() -> Path:
    root = bundle_root()
    bundled = root / "frontend_dist"
    return bundled if bundled.exists() else root / "frontend" / "dist"


def backend_root() -> Path:
    root = bundle_root()
    bundled = root / "backend"
    return bundled if bundled.exists() else root / "backend"


def ensure_secret(root: Path) -> str:
    root.mkdir(parents=True, exist_ok=True)
    secret_file = root / ".secret-key"
    if secret_file.exists():
        value = secret_file.read_text(encoding="utf-8").strip()
        if len(value) >= 50:
            return value
        raise RuntimeError("本地密钥文件无效，请从备份恢复或联系管理员。")
    value = secrets.token_urlsafe(64)
    secret_file.write_text(value, encoding="utf-8")
    return value


def configure_environment() -> Path:
    root = data_root()
    root.mkdir(parents=True, exist_ok=True)
    os.environ["SIGLOW_OFFLINE_DATA_DIR"] = str(root)
    os.environ["SIGLOW_OFFLINE_FRONTEND_DIR"] = str(frontend_root())
    os.environ["DJANGO_SECRET_KEY"] = ensure_secret(root)
    os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings_offline"
    backend = backend_root()
    if str(backend) not in sys.path:
        sys.path.insert(0, str(backend))
    return root


def data_fingerprint(root: Path) -> str:
    database = root / "db.sqlite3"
    if not database.exists():
        return "new"
    digest = hashlib.sha256()
    with database.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _timestamp() -> str:
    return datetime.now(timezone.utc).astimezone().strftime("%Y%m%d-%H%M%S")


def _sqlite_snapshot(source: Path, destination: Path):
    source_db = sqlite3.connect(source)
    target_db = sqlite3.connect(destination)
    try:
        source_db.backup(target_db)
    finally:
        target_db.close()
        source_db.close()


def _assert_sqlite_integrity(database: Path):
    connection = sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)
    try:
        result = connection.execute("PRAGMA integrity_check").fetchone()
    finally:
        connection.close()
    if not result or result[0] != "ok":
        raise RuntimeError("备份中的数据库完整性检查失败。")


def create_data_backup(root: Path, prefix: str = "siglow-erp") -> Path:
    database = root / "db.sqlite3"
    if not database.is_file():
        raise RuntimeError("当前没有可备份的离线数据库。")
    backup_root = root / "backups"
    backup_root.mkdir(parents=True, exist_ok=True)
    destination = backup_root / f"{prefix}-{_timestamp()}.zip"
    counter = 1
    while destination.exists():
        destination = backup_root / f"{prefix}-{_timestamp()}-{counter}.zip"
        counter += 1
    with tempfile.TemporaryDirectory(prefix="siglow-backup-") as temp_dir:
        snapshot = Path(temp_dir) / "db.sqlite3"
        _sqlite_snapshot(database, snapshot)
        _assert_sqlite_integrity(snapshot)
        manifest = {
            "format": BACKUP_FORMAT,
            "release_version": RELEASE_VERSION,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "database": "db.sqlite3",
            "media_prefix": "media/",
        }
        with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.write(snapshot, "db.sqlite3")
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            media_root = root / "media"
            if media_root.exists():
                for item in media_root.rglob("*"):
                    if item.is_file():
                        archive.write(item, (Path("media") / item.relative_to(media_root)).as_posix())
    return destination


def validate_backup_archive(archive_path: Path) -> dict:
    if not archive_path.is_file():
        raise RuntimeError("指定的备份文件不存在。")
    with zipfile.ZipFile(archive_path) as archive:
        names = set(archive.namelist())
        if "manifest.json" not in names or "db.sqlite3" not in names:
            raise RuntimeError("备份包缺少清单或数据库。")
        total_size = 0
        for info in archive.infolist():
            path = PurePosixPath(info.filename)
            if path.is_absolute() or ".." in path.parts:
                raise RuntimeError("备份包包含不安全路径。")
            if info.filename not in {"manifest.json", "db.sqlite3"} and not info.filename.startswith("media/"):
                raise RuntimeError("备份包包含无法识别的内容。")
            total_size += info.file_size
            if total_size > MAX_RESTORE_BYTES:
                raise RuntimeError("备份包解压后体积超过安全上限。")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("format") != BACKUP_FORMAT or manifest.get("database") != "db.sqlite3":
            raise RuntimeError("备份格式或版本不受支持。")
        with tempfile.TemporaryDirectory(prefix="siglow-validate-") as temp_dir:
            database = Path(temp_dir) / "db.sqlite3"
            database.write_bytes(archive.read("db.sqlite3"))
            _assert_sqlite_integrity(database)
    return manifest


def restore_data_backup(root: Path, archive_path: Path) -> Path | None:
    validate_backup_archive(archive_path)
    rollback = create_data_backup(root, "pre-restore") if (root / "db.sqlite3").is_file() else None
    with tempfile.TemporaryDirectory(prefix="siglow-restore-", dir=root) as temp_dir:
        staging = Path(temp_dir)
        with zipfile.ZipFile(archive_path) as archive:
            for info in archive.infolist():
                if info.filename == "db.sqlite3" or info.filename.startswith("media/"):
                    archive.extract(info, staging)
        staged_database = staging / "db.sqlite3"
        _assert_sqlite_integrity(staged_database)
        os.replace(staged_database, root / "db.sqlite3")
        staged_media = staging / "media"
        target_media = root / "media"
        old_media = root / ".media-restore-rollback"
        if old_media.exists():
            shutil.rmtree(old_media)
        if target_media.exists():
            os.replace(target_media, old_media)
        try:
            if staged_media.exists():
                os.replace(staged_media, target_media)
            else:
                target_media.mkdir(parents=True, exist_ok=True)
        except Exception:
            if old_media.exists() and not target_media.exists():
                os.replace(old_media, target_media)
            raise
        if old_media.exists():
            shutil.rmtree(old_media)
    return rollback


def backup_before_upgrade(root: Path) -> Path | None:
    marker = root / ".release-version"
    installed_version = marker.read_text(encoding="utf-8").strip() if marker.exists() else ""
    if installed_version == RELEASE_VERSION or not (root / "db.sqlite3").is_file():
        return None
    return create_data_backup(root, "pre-upgrade")


def mark_release_version(root: Path):
    (root / ".release-version").write_text(RELEASE_VERSION, encoding="utf-8")

