import hashlib
import os
import re
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

from openpyxl import load_workbook
import xlrd


DEFAULT_ARCHIVE_ROOT = Path(r"E:\siglow\SIGLOW资料库 ARCHIVIO")
SHIPMENT_BOOK = Path("清关资料 DOCUMENTI PER SDOGANARE") / "SIGLOW已出货柜子数据.xlsx"
CONTAINER_PATTERN = re.compile(r"\b[A-Z]{4}\d{7}\b", re.IGNORECASE)


def archive_root():
    return Path(os.getenv("SIGLOW_ARCHIVE_ROOT", str(DEFAULT_ARCHIVE_ROOT))).resolve()


def _safe_path(root, relative):
    path = (root / relative).resolve()
    if path != root and root not in path.parents:
        raise ValueError("源文件路径超出已授权的 ARCHIVIO 根目录")
    return path


def _sha256(path, chunk_size=1024 * 1024):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _key(prefix, value):
    digest = hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:32]
    return f"archive:{prefix}:{digest}"


def _json_value(value):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return value


def _text(value):
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return "" if value is None else str(value).strip()


def _date_value(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = _text(value)
    for pattern in ("%Y/%m/%d", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None


def _headers(sheet, max_rows=30):
    for row_number, row in enumerate(sheet.iter_rows(min_row=1, max_row=max_rows, values_only=True), start=1):
        names = [_text(value) for value in row]
        lowered = {name.lower() for name in names if name}
        if "barcode" in lowered or "柜号" in names:
            return row_number, names
    return None, []


def _invoice_books(root):
    customs = _safe_path(root, "清关资料 DOCUMENTI PER SDOGANARE")
    modern = []
    legacy = []
    if customs.is_dir():
        for path in customs.rglob("*"):
            if not path.is_file() or path.parent.name != "Invoice & Packing List":
                continue
            if path.suffix.lower() in {".xlsx", ".xlsm"}:
                modern.append(path)
            elif path.suffix.lower() == ".xls":
                legacy.append(path)
    return sorted(modern), sorted(legacy)


def probe_archive():
    root = archive_root()
    if not root.is_dir():
        raise ValueError(f"ARCHIVIO 根目录不存在: {root}")
    master = _safe_path(root, SHIPMENT_BOOK)
    if not master.is_file():
        raise ValueError(f"柜子总表不存在: {master}")
    modern, legacy = _invoice_books(root)
    workbook = load_workbook(master, read_only=True, data_only=True)
    sheet = workbook.active
    shipment_rows = sum(1 for row in sheet.iter_rows(min_row=2, values_only=True) if _text(row[0]))
    workbook.close()
    stat = master.stat()
    return {
        "source_type": "archive",
        "source_path": str(root),
        "source_modified_at": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
        "source_size": stat.st_size,
        "source_sha256": _sha256(master),
        "shipment_rows": shipment_rows,
        "supported_invoice_workbooks": len(modern) + len(legacy),
        "modern_invoice_workbooks": len(modern),
        "legacy_invoice_workbooks": len(legacy),
        "read_only": True,
    }


def _shipment_records(root):
    path = _safe_path(root, SHIPMENT_BOOK)
    workbook = load_workbook(path, read_only=True, data_only=True)
    sheet = workbook.active
    headers = [_text(value) for value in next(sheet.iter_rows(min_row=1, max_row=1, values_only=True))]
    try:
        for row_number, values in enumerate(sheet.iter_rows(min_row=2, values_only=True), start=2):
            raw = {headers[index] or f"column_{index + 1}": _json_value(value) for index, value in enumerate(values)}
            container = _text(values[0] if values else None)
            if not container:
                continue
            ship_date = _date_value(values[6] if len(values) > 6 else None)
            etd = _date_value(values[7] if len(values) > 7 else None)
            eta = _date_value(values[8] if len(values) > 8 else None)
            status_text = _text(values[9] if len(values) > 9 else None)
            warnings = []
            if ship_date and etd and etd < ship_date:
                warnings.append("ETD 早于出货日期")
            if etd and eta and eta < etd:
                warnings.append("ETA 早于 ETD")
            if not etd:
                warnings.append("缺少 ETD")
            if not eta:
                warnings.append("缺少 ETA")
            if not status_text:
                warnings.append("缺少清关状态")
            normalized = {
                "container_number": container,
                "commercial_invoice": _text(values[1] if len(values) > 1 else None),
                "goods": _text(values[2] if len(values) > 2 else None),
                "goods_amount": _text(values[3] if len(values) > 3 else None),
                "freight_amount": _text(values[4] if len(values) > 4 else None),
                "insurance_amount": _text(values[5] if len(values) > 5 else None),
                "ship_date": ship_date.isoformat() if ship_date else "",
                "etd": etd.isoformat() if etd else "",
                "eta": eta.isoformat() if eta else "",
                "customs_status": status_text,
                "free_container_until": _text(values[10] if len(values) > 10 else None),
                "notes": _text(values[14] if len(values) > 14 else None),
            }
            yield {
                "record_type": "inbound_shipment",
                "external_key": f"archive:container:{container}",
                "source_sheet": sheet.title,
                "row_number": row_number,
                "raw_data": raw,
                "normalized_data": normalized,
                "warnings": warnings,
                "errors": [],
            }
    finally:
        workbook.close()


def _line_record(relative, sheet_name, row_number, headers, values):
    canonical = {name.lower(): index for index, name in enumerate(headers) if name}
    barcode_index = canonical.get("barcode")
    art_index = next((index for name, index in canonical.items() if name in {"art no.", "art no", "art.no."}), None)
    barcode = _text(values[barcode_index] if barcode_index is not None and barcode_index < len(values) else None)
    art_no = _text(values[art_index] if art_index is not None and art_index < len(values) else None)
    if not barcode and not art_no:
        return None
    raw = {
        headers[index] or f"column_{index + 1}": _json_value(value)
        for index, value in enumerate(values)
        if value not in (None, "")
    }
    normalized = {
        "workbook": str(relative),
        "shipment_folder": str(relative.parent.parent if relative.parent.name == "Invoice & Packing List" else relative.parent),
        "container_candidates": sorted(set(CONTAINER_PATTERN.findall(str(relative).upper()))),
        "document_type": sheet_name.lower(),
        "barcode": barcode,
        "art_no": art_no,
    }
    for key, value in raw.items():
        lowered = key.lower().replace(" ", "")
        if "quantit" in lowered:
            normalized["quantity"] = _text(value)
        elif "carton" in lowered:
            normalized["carton_count"] = _text(value)
        elif "gr.wt" in lowered:
            normalized["gross_weight_kg"] = _text(value)
        elif "net.wt" in lowered:
            normalized["net_weight_kg"] = _text(value)
        elif lowered == "cbm":
            normalized["volume_cbm"] = _text(value)
        elif "unitprice" in lowered:
            normalized["unit_price"] = _text(value)
        elif lowered == "amount":
            normalized["amount"] = _text(value)
    return {
        "record_type": "commercial_invoice_line" if sheet_name == "CI" else "packing_list_line",
        "external_key": _key("line", f"{relative.as_posix()}:{sheet_name}:{row_number}"),
        "source_sheet": sheet_name,
        "row_number": row_number,
        "raw_data": raw,
        "normalized_data": normalized,
        "warnings": [] if barcode else ["缺少条码，只能尝试 Art No. 匹配"],
        "errors": [],
    }


def _workbook_error(relative, exc):
    return {
        "record_type": "workbook_error",
        "external_key": _key("error", relative.as_posix()),
        "source_sheet": "",
        "row_number": 0,
        "raw_data": {"path": str(relative)},
        "normalized_data": {},
        "warnings": [],
        "errors": [f"工作簿无法读取: {exc}"],
    }


def _modern_invoice_records(root, paths):
    for path in paths:
        relative = path.relative_to(root)
        try:
            workbook = load_workbook(path, read_only=True, data_only=True)
        except Exception as exc:
            yield _workbook_error(relative, exc)
            continue
        try:
            for sheet_name in ("CI", "PL"):
                if sheet_name not in workbook.sheetnames:
                    continue
                sheet = workbook[sheet_name]
                header_row, headers = _headers(sheet)
                if not header_row:
                    continue
                for row_number, values in enumerate(
                    sheet.iter_rows(min_row=header_row + 1, values_only=True), start=header_row + 1
                ):
                    record = _line_record(relative, sheet_name, row_number, headers, values)
                    if record:
                        yield record
        finally:
            workbook.close()


def _legacy_invoice_records(root, paths):
    for path in paths:
        relative = path.relative_to(root)
        workbook = None
        try:
            workbook = xlrd.open_workbook(path, on_demand=True)
            for sheet_name in ("CI", "PL"):
                if sheet_name not in workbook.sheet_names():
                    continue
                sheet = workbook.sheet_by_name(sheet_name)
                header_index = None
                headers = []
                for index in range(min(sheet.nrows, 30)):
                    names = [_text(sheet.cell_value(index, column)) for column in range(sheet.ncols)]
                    if "barcode" in {name.lower() for name in names if name}:
                        header_index = index
                        headers = names
                        break
                if header_index is None:
                    continue
                for index in range(header_index + 1, sheet.nrows):
                    values = [sheet.cell_value(index, column) for column in range(sheet.ncols)]
                    record = _line_record(relative, sheet_name, index + 1, headers, values)
                    if record:
                        yield record
        except Exception as exc:
            yield _workbook_error(relative, exc)
        finally:
            if workbook is not None:
                workbook.release_resources()


def _invoice_records(root):
    modern, legacy = _invoice_books(root)
    yield from _modern_invoice_records(root, modern)
    yield from _legacy_invoice_records(root, legacy)


def iter_archive_records():
    root = archive_root()
    if not root.is_dir():
        raise ValueError(f"ARCHIVIO 根目录不存在: {root}")
    yield from _shipment_records(root)
    yield from _invoice_records(root)
