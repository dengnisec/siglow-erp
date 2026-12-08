from __future__ import annotations

import csv
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from .config import DATA_DIR

LOG_DIR = DATA_DIR
LOG_FILE = LOG_DIR / "import_log.csv"

LOG_COLUMNS = [
    "batch_id",
    "operation_date",
    "import_type",
    "row_num",
    "gtin",
    "xgy_art_no",
    "tipologia",
    "variant",
    "description",
    "marca",
    "status",
    "message",
    "created_at",
]


def _ensure_log_file() -> None:
    LOG_DIR.mkdir(exist_ok=True)
    if not LOG_FILE.exists():
        with open(LOG_FILE, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=LOG_COLUMNS)
            writer.writeheader()


def append_entries(entries: list[dict], *, batch_id: str | None = None) -> str:
    _ensure_log_file()
    bid = batch_id or uuid4().hex[:12]
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with open(LOG_FILE, "a", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=LOG_COLUMNS)
        for entry in entries:
            writer.writerow(
                {
                    "batch_id": bid,
                    "operation_date": entry.get("operation_date", ""),
                    "import_type": entry.get("import_type", ""),
                    "row_num": entry.get("row_num", ""),
                    "gtin": entry.get("gtin", ""),
                    "xgy_art_no": entry.get("xgy_art_no", ""),
                    "tipologia": entry.get("tipologia", ""),
                    "variant": entry.get("variant", ""),
                    "description": entry.get("description", ""),
                    "marca": entry.get("marca", ""),
                    "status": entry.get("status", ""),
                    "message": entry.get("message", ""),
                    "created_at": now,
                }
            )
    return bid


def list_entries(*, limit: int = 200, batch_id: str = "") -> list[dict]:
    _ensure_log_file()
    rows: list[dict] = []
    with open(LOG_FILE, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            if batch_id and row.get("batch_id") != batch_id:
                continue
            rows.append(row)
    rows.reverse()
    return rows[:limit]
