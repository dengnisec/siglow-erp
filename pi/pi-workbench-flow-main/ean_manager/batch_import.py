from __future__ import annotations

import io
import re
from datetime import date, datetime

import pandas as pd

COLUMN_ALIASES: dict[str, list[str]] = {
    "gtin": ["ean", "gtin", "gtin *", "barcode", "条形码", "ean码", "条码"],
    "xgy_art_no": ["xgy", "xgy货号", "xgy art.no.", "xgy art.no", "货号", "xgy_article"],
    "tipologia": ["产品类型", "tipologia di prodotto", "tipologia", "type", "类型"],
    "variant": ["产品型号", "型号", "variante prodotto", "variant", "model", "sku"],
    "description": [
        "产品描述",
        "描述",
        "descrizione prodotto *",
        "descrizione prodotto",
        "desc",
        "description",
    ],
    "marca": ["品牌", "marca *", "marca", "brand"],
    "operation_date": ["操作日期", "日期", "date", "operazione data", "operation_date"],
}


def _normalize_header(name: str) -> str:
    return re.sub(r"\s+", " ", str(name).strip().lower())


def _map_columns(headers: list[str]) -> dict[str, str]:
    normalized = {_normalize_header(h): h for h in headers}
    mapping: dict[str, str] = {}
    for field, aliases in COLUMN_ALIASES.items():
        for alias in aliases:
            key = _normalize_header(alias)
            if key in normalized:
                mapping[field] = normalized[key]
                break
    return mapping


def _cell_str(value) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    text = str(value).strip()
    if text.lower() == "nan":
        return ""
    if text.endswith(".0") and text[:-2].isdigit():
        text = text[:-2]
    return text


def parse_operation_date(value, default: str) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return default
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, date):
        return value.strftime("%Y-%m-%d")
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return default
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%d-%m-%Y", "%Y%m%d"):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    try:
        parsed = pd.to_datetime(text, dayfirst=True)
        return parsed.strftime("%Y-%m-%d")
    except Exception:
        return default


def read_import_file(file_bytes: bytes, filename: str) -> pd.DataFrame:
    lower = filename.lower()
    if lower.endswith(".csv"):
        for encoding in ("utf-8-sig", "utf-8", "gbk", "gb2312"):
            try:
                return pd.read_csv(io.BytesIO(file_bytes), encoding=encoding, dtype=str)
            except UnicodeDecodeError:
                continue
        raise ValueError("无法解析 CSV 文件编码")
    if lower.endswith((".xlsx", ".xls")):
        return pd.read_excel(io.BytesIO(file_bytes), dtype=str)
    raise ValueError("仅支持 .xlsx、.xls、.csv 文件")


def parse_import_rows(
    df: pd.DataFrame,
    *,
    import_type: str,
    default_operation_date: str,
) -> list[dict]:
    if df.empty:
        raise ValueError("导入文件为空")

    mapping = _map_columns(list(df.columns))
    if import_type == "existing_ean" and "gtin" not in mapping:
        raise ValueError("已有 EAN 模式需要 EAN/GTIN 列")

    has_variant = "variant" in mapping
    has_description = "description" in mapping
    if not has_variant and not has_description:
        raise ValueError("导入文件需要「产品型号」或「产品描述」列")

    rows: list[dict] = []
    for idx, raw in df.iterrows():
        row_num = int(idx) + 2  # Excel row number (1-based header)
        gtin = _cell_str(raw.get(mapping["gtin"])) if "gtin" in mapping else ""
        variant = _cell_str(raw.get(mapping["variant"])) if has_variant else ""
        description = _cell_str(raw.get(mapping["description"])) if has_description else ""
        op_date = default_operation_date
        if "operation_date" in mapping:
            op_date = parse_operation_date(raw.get(mapping["operation_date"]), default_operation_date)

        if not gtin and not variant and not description:
            continue

        rows.append(
            {
                "row_num": row_num,
                "gtin": gtin,
                "xgy_art_no": _cell_str(raw.get(mapping["xgy_art_no"])) if "xgy_art_no" in mapping else "",
                "tipologia": _cell_str(raw.get(mapping["tipologia"])) if "tipologia" in mapping else "",
                "variant": variant,
                "description": description,
                "marca": _cell_str(raw.get(mapping["marca"])) if "marca" in mapping else "PALMEEDOR",
                "operation_date": op_date,
            }
        )

    if not rows:
        raise ValueError("没有可导入的数据行")
    return rows


def build_template_bytes(import_type: str) -> bytes:
    if import_type == "existing_ean":
        columns = ["EAN", "XGY货号", "产品类型", "产品型号", "产品描述", "品牌", "操作日期"]
        sample = [
            ["8053291560014", "656734", "ADAPTER", "8031 - S11 White", "ADAPTER 8031 White S11", "PALMEEDOR", "2025-12-15"],
            ["8053291560021", "656740", "ADAPTER", "8031A - S17 White", "ADAPTER 8031A White S17", "PALMEEDOR", "2025-12-15"],
        ]
    else:
        columns = ["XGY货号", "产品类型", "产品型号", "产品描述", "品牌", "操作日期"]
        sample = [
            ["656850", "ADAPTER", "NEW-SKU-001 White", "ADAPTER NEW-SKU-001 White S11", "PALMEEDOR", "2025-12-15"],
            ["656851", "MULTISOCKET", "NEW-SKU-002 3m", "MULTISOCKET NEW-SKU-002 3m White", "PALMEEDOR", "2025-12-15"],
        ]
    df = pd.DataFrame(sample, columns=columns)
    buf = io.BytesIO()
    df.to_excel(buf, index=False, sheet_name="导入模板")
    return buf.getvalue()
