import os
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from desktop.runtime import (
    BACKUP_FORMAT,
    create_data_backup,
    data_fingerprint,
    data_root,
    ensure_secret,
    restore_data_backup,
    validate_backup_archive,
)


class RuntimePathTests(unittest.TestCase):
    def test_explicit_data_root_is_resolved(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.dict(os.environ, {"SIGLOW_OFFLINE_DATA_DIR": temp}):
                self.assertEqual(data_root(), Path(temp).resolve())

    def test_secret_is_created_once_and_reused(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            first = ensure_secret(root)
            second = ensure_secret(root)
            self.assertEqual(first, second)
            self.assertGreaterEqual(len(first), 50)

    def test_database_fingerprint_changes_with_content(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.assertEqual(data_fingerprint(root), "new")
            (root / "db.sqlite3").write_bytes(b"offline-data")
            self.assertNotEqual(data_fingerprint(root), "new")

    def test_backup_restore_round_trip_and_pre_restore_snapshot(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "media"
            media.mkdir()
            database = sqlite3.connect(root / "db.sqlite3")
            database.execute("create table sample (value text)")
            database.execute("insert into sample values ('before')")
            database.commit()
            database.close()
            (media / "proof.txt").write_text("before", encoding="utf-8")
            archive = create_data_backup(root)
            database = sqlite3.connect(root / "db.sqlite3")
            database.execute("update sample set value='after'")
            database.commit()
            database.close()
            (media / "proof.txt").write_text("after", encoding="utf-8")
            rollback = restore_data_backup(root, archive)
            database = sqlite3.connect(root / "db.sqlite3")
            try:
                value = database.execute("select value from sample").fetchone()[0]
            finally:
                database.close()
            self.assertEqual(value, "before")
            self.assertEqual((media / "proof.txt").read_text(encoding="utf-8"), "before")
            self.assertTrue(rollback and rollback.is_file())

    def test_restore_rejects_path_traversal(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "unsafe.zip"
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("manifest.json", json.dumps({"format": BACKUP_FORMAT, "database": "db.sqlite3"}))
                bundle.writestr("db.sqlite3", b"not-a-database")
                bundle.writestr("../escape.txt", "unsafe")
            with self.assertRaisesRegex(RuntimeError, "不安全路径"):
                validate_backup_archive(archive)


if __name__ == "__main__":
    unittest.main()

