import json
import sqlite3
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404
from django.views.static import serve
from rest_framework import permissions, response, status, views


def _safe_frontend_path(relative_path: str) -> Path:
    root = Path(settings.OFFLINE_FRONTEND_ROOT).resolve()
    candidate = (root / relative_path).resolve()
    if candidate != root and root not in candidate.parents:
        raise Http404
    return candidate


def frontend_asset(request, asset_path=""):
    candidate = _safe_frontend_path(asset_path or "index.html")
    if candidate.is_file():
        return FileResponse(candidate.open("rb"))
    if asset_path and "." in Path(asset_path).name:
        raise Http404
    index = _safe_frontend_path("index.html")
    if not index.is_file():
        raise Http404("离线前端尚未构建。")
    return FileResponse(index.open("rb"), content_type="text/html; charset=utf-8")


def offline_media(request, path):
    return serve(request, path, document_root=settings.MEDIA_ROOT)


def _backup_name() -> str:
    return datetime.now(timezone.utc).astimezone().strftime("siglow-erp-%Y%m%d-%H%M%S.zip")


def create_backup_archive() -> Path:
    backup_root = Path(settings.OFFLINE_BACKUP_ROOT)
    backup_root.mkdir(parents=True, exist_ok=True)
    destination = backup_root / _backup_name()
    database = Path(settings.DATABASES["default"]["NAME"])
    media_root = Path(settings.MEDIA_ROOT)
    with tempfile.TemporaryDirectory(prefix="siglow-backup-") as temp_dir:
        temp = Path(temp_dir)
        snapshot = temp / "db.sqlite3"
        source = sqlite3.connect(database)
        target = sqlite3.connect(snapshot)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        manifest = {
            "format": "siglow-erp-offline-backup-v1",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "database": "db.sqlite3",
            "media_prefix": "media/",
        }
        with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.write(snapshot, "db.sqlite3")
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            if media_root.exists():
                for item in media_root.rglob("*"):
                    if item.is_file():
                        archive.write(item, (Path("media") / item.relative_to(media_root)).as_posix())
    return destination


class OfflineStatusView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return response.Response({
            "offline": True,
            "data_root": str(settings.DATA_ROOT),
            "backup_root": str(settings.OFFLINE_BACKUP_ROOT),
            "external_connectors_enabled": False,
        })


class OfflineBackupView(views.APIView):
    permission_classes = [permissions.IsAdminUser]

    def get(self, request):
        rows = []
        for item in sorted(Path(settings.OFFLINE_BACKUP_ROOT).glob("*.zip"), reverse=True):
            stat = item.stat()
            rows.append({"name": item.name, "size": stat.st_size, "modified_at": stat.st_mtime})
        return response.Response({"results": rows})

    def post(self, request):
        archive = create_backup_archive()
        return response.Response(
            {"name": archive.name, "size": archive.stat().st_size},
            status=status.HTTP_201_CREATED,
        )


class OfflineBackupDownloadView(views.APIView):
    permission_classes = [permissions.IsAdminUser]

    def get(self, request, name):
        root = Path(settings.OFFLINE_BACKUP_ROOT).resolve()
        target = (root / name).resolve()
        if target.parent != root or target.suffix.lower() != ".zip" or not target.is_file():
            raise Http404
        return FileResponse(target.open("rb"), as_attachment=True, filename=target.name)

