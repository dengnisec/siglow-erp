"""本地 EAN 池持久化（JSON，脱离 Excel 运行）。"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import pandas as pd

from .config import DATA_DIR, ensure_data_dir
from .workbook import PRODOTTI_COLUMNS, SHEET1_NAME

POOL_FILE = DATA_DIR / "ean_pool.json"
SHEET1_COLUMNS = ["XGY货号", "对应EAN"]


def pool_file() -> Path:
    return POOL_FILE


def load_pool() -> tuple[list[dict], pd.DataFrame, dict[str, dict]]:
    ensure_data_dir()
    path = pool_file()
    if not path.exists():
        return [], pd.DataFrame(columns=SHEET1_COLUMNS), {}

    with open(path, encoding="utf-8") as f:
        data = json.load(f)

    records = data.get("records") or []
    sheet1_rows = data.get("sheet1") or []
    prefix_meta = data.get("prefix_meta") or {}
    sheet1 = pd.DataFrame(sheet1_rows, columns=SHEET1_COLUMNS) if sheet1_rows else pd.DataFrame(columns=SHEET1_COLUMNS)
    return records, sheet1, prefix_meta


def save_pool(
    df: pd.DataFrame,
    sheet1: pd.DataFrame | None = None,
    *,
    prefix_meta: dict[str, dict] | None = None,
) -> None:
    ensure_data_dir()
    records = _df_to_records(df)
    sheet1_rows = _sheet1_to_records(sheet1) if sheet1 is not None and len(sheet1) > 0 else []

    if prefix_meta is None:
        _, _, prefix_meta = load_pool()

    payload = {
        "version": 1,
        "updated_at": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "records": records,
        "sheet1": sheet1_rows,
        "prefix_meta": prefix_meta,
    }

    path = pool_file()
    tmp = path.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    tmp.replace(path)


def clear_pool_file() -> None:
    save_pool(
        pd.DataFrame(columns=PRODOTTI_COLUMNS),
        pd.DataFrame(columns=SHEET1_COLUMNS),
        prefix_meta={},
    )


def _df_to_records(df: pd.DataFrame) -> list[dict]:
    if len(df) == 0:
        return []
    records: list[dict] = []
    for _, row in df.iterrows():
        rec: dict = {}
        for col in df.columns:
            val = row[col]
            if pd.isna(val) or val is None or str(val).strip().lower() == "nan":
                rec[col] = None
            elif isinstance(val, float) and val == int(val):
                rec[col] = int(val)
            else:
                rec[col] = val if isinstance(val, str) else str(val)
        records.append(rec)
    return records


def _sheet1_to_records(sheet1: pd.DataFrame) -> list[dict]:
    rows: list[dict] = []
    for _, row in sheet1.iterrows():
        rows.append({col: (None if pd.isna(row[col]) else str(row[col])) for col in sheet1.columns})
    return rows
