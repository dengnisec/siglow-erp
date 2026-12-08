from io import BytesIO
from decimal import Decimal

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side


BLUE = "2563EB"
LIGHT_BLUE = "DBEAFE"
RED = "DC2626"
LIGHT_RED = "FEE2E2"
TEAL = "0891B2"
LIGHT_TEAL = "CFFAFE"
GREEN = "16A34A"
LIGHT_GREEN = "DCFCE7"
GRAY = "64748B"
LIGHT_GRAY = "F1F5F9"
WHITE = "FFFFFF"


def _difference(line):
    if line.counted_quantity is None:
        return None
    return line.counted_quantity - line.expected_quantity


def _status(diff):
    if diff is None:
        return "待盘点"
    if diff < 0:
        return "盘亏"
    if diff > 0:
        return "盘盈"
    return "一致"


def build_inventory_count_xlsx(count):
    lines = list(count.lines.all())
    differences = [_difference(line) for line in lines]
    counted = sum(diff is not None for diff in differences)
    shortage_lines = sum(diff is not None and diff < 0 for diff in differences)
    surplus_lines = sum(diff is not None and diff > 0 for diff in differences)
    shortage_quantity = sum((-diff for diff in differences if diff is not None and diff < 0), Decimal("0"))
    surplus_quantity = sum((diff for diff in differences if diff is not None and diff > 0), Decimal("0"))
    valued = []
    for line, diff in zip(lines, differences):
        cost = getattr(line, "reference_unit_cost_eur", None)
        if diff is not None and diff != 0 and cost is not None:
            valued.append((diff, cost))
    shortage_amount = sum((-diff * cost for diff, cost in valued if diff < 0), Decimal("0"))
    surplus_amount = sum((diff * cost for diff, cost in valued if diff > 0), Decimal("0"))
    unvalued_variance_lines = shortage_lines + surplus_lines - len(valued)

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "盘点清单"
    sheet.freeze_panes = "A10"
    sheet.sheet_view.showGridLines = False
    sheet.merge_cells("A1:N1")
    sheet["A1"] = "库存盘点差异核对清单"
    sheet["A1"].font = Font(size=20, bold=True, color=WHITE)
    sheet["A1"].fill = PatternFill("solid", fgColor=BLUE)
    sheet["A1"].alignment = Alignment(horizontal="center", vertical="center")
    sheet.row_dimensions[1].height = 34

    metadata = [
        ("盘点单号", count.number, "盘点库位", f"{count.location.code} · {count.location.name}"),
        ("状态", count.get_status_display(), "快照时间", count.snapshot_at.strftime("%Y-%m-%d %H:%M") if count.snapshot_at else "未启动"),
    ]
    for row_index, values in enumerate(metadata, start=3):
        sheet.cell(row_index, 1, values[0])
        sheet.cell(row_index, 2, values[1])
        sheet.cell(row_index, 4, values[2])
        sheet.cell(row_index, 5, values[3])
        sheet.cell(row_index, 1).font = Font(bold=True, color=GRAY)
        sheet.cell(row_index, 4).font = Font(bold=True, color=GRAY)

    summary = [
        ("商品记录", len(lines), LIGHT_BLUE, BLUE),
        ("已盘", counted, LIGHT_GREEN, GREEN),
        ("待盘", len(lines) - counted, LIGHT_GRAY, GRAY),
        ("盘亏项目", shortage_lines, LIGHT_RED, RED),
        ("盘亏数量", shortage_quantity, LIGHT_RED, RED),
        ("盘盈项目", surplus_lines, LIGHT_TEAL, TEAL),
        ("盘盈数量", surplus_quantity, LIGHT_TEAL, TEAL),
        ("盘亏金额 EUR", shortage_amount, LIGHT_RED, RED),
        ("盘盈金额 EUR", surplus_amount, LIGHT_TEAL, TEAL),
        ("待核价差异", unvalued_variance_lines, LIGHT_GRAY, GRAY),
    ]
    for column, (label, value, fill, color) in enumerate(summary, start=1):
        cell = sheet.cell(6, column, label)
        cell.font = Font(bold=True, color=color)
        cell.fill = PatternFill("solid", fgColor=fill)
        sheet.cell(7, column, value).font = Font(size=16, bold=True, color=color)
        sheet.cell(7, column).fill = PatternFill("solid", fgColor=fill)

    headers = ["序号", "货号", "SKU", "商品名称", "库位", "单位", "账面数量", "实盘数量", "数量差异", "盘点状态", "差异原因", "成本状态", "参考单位成本(EUR)", "参考差异金额(EUR)"]
    header_row = 9
    for column, label in enumerate(headers, start=1):
        cell = sheet.cell(header_row, column, label)
        cell.font = Font(bold=True, color=WHITE)
        cell.fill = PatternFill("solid", fgColor=BLUE)
        cell.alignment = Alignment(horizontal="center", vertical="center")

    thin = Side(style="thin", color="D7E0EA")
    for index, line in enumerate(lines, start=1):
        row = header_row + index
        diff = _difference(line)
        status = _status(diff)
        cost = getattr(line, "reference_unit_cost_eur", None)
        cost_status = getattr(line, "reference_cost_status", None)
        amount = diff * cost if diff is not None and cost is not None else None
        values = [
            index,
            line.product.source_reference or "",
            line.product.sku,
            line.product.name_zh,
            line.product.position_code or "",
            line.product.base_uom or "",
            line.expected_quantity,
            line.counted_quantity,
            diff,
            status,
            line.variance_reason,
            {"base": "采购成本", "landed": "完整到岸成本"}.get(cost_status, "待核价"),
            cost,
            amount,
        ]
        for column, value in enumerate(values, start=1):
            cell = sheet.cell(row, column, value)
            cell.border = Border(bottom=thin)
            cell.alignment = Alignment(vertical="center", wrap_text=column in [4, 11])
        status_cell = sheet.cell(row, 10)
        style = {
            "盘亏": (LIGHT_RED, RED),
            "盘盈": (LIGHT_TEAL, TEAL),
            "一致": (LIGHT_GREEN, GREEN),
            "待盘点": (LIGHT_GRAY, GRAY),
        }[status]
        status_cell.fill = PatternFill("solid", fgColor=style[0])
        status_cell.font = Font(bold=True, color=style[1])
        for column in [7, 8, 9, 13, 14]:
            sheet.cell(row, column).number_format = '#,##0.###'

    sheet.auto_filter.ref = f"A9:N{max(header_row + len(lines), header_row)}"
    widths = [8, 18, 31, 40, 14, 10, 14, 14, 14, 13, 34, 18, 21, 22]
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[chr(64 + index)].width = width
    sheet["A8"] = "金额仅在商品存在正式库存计价层时提供；空白不代表金额为零。"
    sheet["A8"].font = Font(italic=True, color=GRAY)
    sheet.merge_cells("A8:N8")

    output = BytesIO()
    workbook.save(output)
    output.seek(0)
    return output
