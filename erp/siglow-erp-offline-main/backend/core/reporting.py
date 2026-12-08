import csv
from datetime import timedelta
from decimal import Decimal
from io import StringIO

from django.core.files.base import ContentFile
from django.db.models import Q, Sum
from django.utils import timezone

from catalog.models import Product
from integrations.models import OutboundEmail
from inventory.models import StockMovement
from purchasing.models import PurchaseOrder
from sales.models import SalesOrder

from .models import CustomReport, CustomReportRun


SOURCE_COLUMNS = {
    "products": {
        "sku": "SKU", "ean": "EAN", "name": "商品名称", "category": "分类",
        "purchase_price": "采购价", "retail_price": "零售价", "wholesale_price": "批发价", "active": "启用",
    },
    "inventory": {
        "sku": "SKU", "name": "商品名称", "inbound": "累计入库", "outbound": "累计出库", "balance": "当前库存",
    },
    "sales_orders": {
        "number": "订单号", "customer": "客户", "status": "状态", "order_date": "订单日期", "total": "订单金额", "salesperson": "业务员",
    },
    "purchase_orders": {
        "number": "采购单", "supplier": "供应商", "status": "状态", "order_date": "采购日期", "total": "采购金额", "supplier_pi": "供应商PI",
    },
}


def available_columns():
    return SOURCE_COLUMNS


def _selected_columns(report):
    allowed = SOURCE_COLUMNS[report.source]
    selected = report.columns or list(allowed)
    return [column for column in selected if column in allowed] or list(allowed)


def build_report_rows(report):
    filters = report.filters or {}
    search = str(filters.get("search", "")).strip()
    status_value = str(filters.get("status", "")).strip()
    rows = []
    if report.source == CustomReport.Source.PRODUCTS:
        queryset = Product.objects.select_related("category").order_by("sku")
        if search:
            queryset = queryset.filter(Q(sku__icontains=search) | Q(name_zh__icontains=search) | Q(ean__icontains=search))
        if filters.get("active") in [True, False]:
            queryset = queryset.filter(active=filters["active"])
        rows = [{
            "sku": item.sku, "ean": item.ean, "name": item.name_zh,
            "category": item.category.name_zh if item.category else item.category_name,
            "purchase_price": item.purchase_price, "retail_price": item.retail_price,
            "wholesale_price": item.wholesale_price, "active": "是" if item.active else "否",
        } for item in queryset]
    elif report.source == CustomReport.Source.INVENTORY:
        movements = StockMovement.objects.values("product_id").annotate(
            inbound=Sum("quantity", filter=~Q(destination_location__kind="customer")),
            outbound=Sum("quantity", filter=~Q(source_location__kind="supplier")),
        )
        movement_map = {row["product_id"]: row for row in movements}
        queryset = Product.objects.filter(active=True).order_by("sku")
        if search:
            queryset = queryset.filter(Q(sku__icontains=search) | Q(name_zh__icontains=search))
        for item in queryset:
            data = movement_map.get(item.pk, {})
            inbound = data.get("inbound") or Decimal("0")
            outbound = data.get("outbound") or Decimal("0")
            rows.append({"sku": item.sku, "name": item.name_zh, "inbound": inbound, "outbound": outbound, "balance": inbound - outbound})
    elif report.source == CustomReport.Source.SALES_ORDERS:
        queryset = SalesOrder.objects.select_related("customer", "sales_owner").order_by("-order_date", "number")
        if search:
            queryset = queryset.filter(Q(number__icontains=search) | Q(customer__name__icontains=search))
        if status_value:
            queryset = queryset.filter(status=status_value)
        rows = [{
            "number": item.number, "customer": item.customer.name, "status": item.get_status_display(),
            "order_date": item.order_date, "total": item.total,
            "salesperson": item.sales_owner.username if item.sales_owner else "",
        } for item in queryset]
    else:
        queryset = PurchaseOrder.objects.select_related("supplier").prefetch_related("lines").order_by("-order_date", "number")
        if search:
            queryset = queryset.filter(Q(number__icontains=search) | Q(supplier__name__icontains=search))
        if status_value:
            queryset = queryset.filter(status=status_value)
        rows = [{
            "number": item.number, "supplier": item.supplier.name, "status": item.get_status_display(),
            "order_date": item.order_date,
            "total": sum((line.quantity * line.unit_price for line in item.lines.all()), Decimal("0")),
            "supplier_pi": item.supplier_pi_number,
        } for item in queryset]
    columns = _selected_columns(report)
    return columns, [{column: row.get(column, "") for column in columns} for row in rows]


def render_report_csv(report):
    columns, rows = build_report_rows(report)
    output = StringIO()
    output.write("\ufeff")
    writer = csv.writer(output)
    writer.writerow([SOURCE_COLUMNS[report.source][column] for column in columns])
    for row in rows:
        writer.writerow([row[column] for column in columns])
    return output.getvalue().encode("utf-8"), rows


def execute_report(report, actor=None, queue_email=True):
    try:
        content, rows = render_report_csv(report)
        run = CustomReportRun.objects.create(report=report, status=CustomReportRun.Status.SUCCESS, row_count=len(rows), executed_by=actor)
        filename = f"report-{report.pk}-{timezone.now():%Y%m%d-%H%M%S}.csv"
        run.file.save(filename, ContentFile(content), save=True)
        if queue_email:
            for recipient in report.recipients or []:
                OutboundEmail.objects.create(
                    entity_type="CustomReport", entity_id=str(report.pk), document_number=report.name,
                    recipient_email=recipient, subject=f"SIGLOW ERP 定时报表：{report.name}",
                    body=f"报表已生成，共 {len(rows)} 行。请在ERP报表中心下载。",
                    attachments=[{"name": filename, "url": run.file.url}], status=OutboundEmail.Status.READY,
                    created_by=actor,
                )
        report.last_run_at = timezone.now()
        report.last_run_status = "success"
        if report.frequency == CustomReport.Frequency.DAILY:
            report.next_run_at = report.last_run_at + timedelta(days=1)
        elif report.frequency == CustomReport.Frequency.WEEKLY:
            report.next_run_at = report.last_run_at + timedelta(days=7)
        elif report.frequency == CustomReport.Frequency.MONTHLY:
            report.next_run_at = report.last_run_at + timedelta(days=30)
        report.save(update_fields=["last_run_at", "last_run_status", "next_run_at", "updated_at"])
        return run, rows
    except Exception as exc:
        run = CustomReportRun.objects.create(report=report, status=CustomReportRun.Status.FAILED, error=str(exc), executed_by=actor)
        report.last_run_at = timezone.now()
        report.last_run_status = "failed"
        report.save(update_fields=["last_run_at", "last_run_status", "updated_at"])
        raise
