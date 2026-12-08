import json
import sqlite3
import tempfile
import zipfile
from pathlib import Path

from django.test import SimpleTestCase, override_settings

from config.offline_views import create_backup_archive


class OfflineBackupTests(SimpleTestCase):
    def test_backup_contains_database_manifest_and_media(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            database = root / "db.sqlite3"
            connection = sqlite3.connect(database)
            connection.execute("create table sample (value text)")
            connection.execute("insert into sample values ('kept')")
            connection.commit()
            connection.close()
            media = root / "media"
            media.mkdir()
            (media / "receipt.txt").write_text("evidence", encoding="utf-8")
            backups = root / "backups"
            with override_settings(
                DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": database}},
                MEDIA_ROOT=media,
                OFFLINE_BACKUP_ROOT=backups,
            ):
                archive = create_backup_archive()
            self.assertTrue(archive.is_file())
            with zipfile.ZipFile(archive) as bundle:
                self.assertEqual(
                    json.loads(bundle.read("manifest.json"))["format"],
                    "siglow-erp-offline-backup-v1",
                )
                self.assertEqual(bundle.read("media/receipt.txt"), b"evidence")
                restored = root / "restored.sqlite3"
                restored.write_bytes(bundle.read("db.sqlite3"))
            restored_db = sqlite3.connect(restored)
            try:
                value = restored_db.execute("select value from sample").fetchone()[0]
            finally:
                restored_db.close()
            self.assertEqual(value, "kept")

