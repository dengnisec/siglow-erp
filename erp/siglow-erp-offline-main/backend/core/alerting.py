from datetime import timedelta
from decimal import Decimal
from django.db.models import Sum
from django.utils import timezone
from core.models import OperationalAlert


def _upsert(category, source_type, source_id, **defaults):
    defaults.setdefault("status", OperationalAlert.Status.OPEN)
    _, created = OperationalAlert.objects.update_or_create(
        category=category, source_type=source_type, source_id=str(source_id), defaults=defaults,
    )
    return int(created)


def _balance(product_id, location_id):
    from inventory.models import StockMovement
    incoming = StockMovement.objects.filter(product_id=product_id, destination_location_id=location_id).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
    outgoing = StockMovement.objects.filter(product_id=product_id, source_location_id=location_id).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
    return incoming - outgoing


def generate_operational_alerts():
    from finance.models import SupplierInvoice
    from integrations.models import IntegrationJob
    from inventory.models import SafetyStockRule, StockMovement
    from sales.models import SalesInvoice

    today = timezone.localdate()
    created = 0
    horizon = today + timedelta(days=7)
    for invoice in SupplierInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(due_date__isnull=False, due_date__lte=horizon):
        overdue = invoice.due_date < today
        created += _upsert("payable_due", "SupplierInvoice", invoice.pk, severity=OperationalAlert.Severity.CRITICAL if overdue else OperationalAlert.Severity.WARNING, title=f"供应商发票 {invoice.number} {'已逾期' if overdue else '7 天内到期'}", detail=f"待付 {invoice.outstanding_amount} {invoice.currency}", due_date=invoice.due_date)
    for invoice in SalesInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(due_date__isnull=False, due_date__lte=horizon):
        overdue = invoice.due_date < today
        created += _upsert("receivable_due", "SalesInvoice", invoice.pk, severity=OperationalAlert.Severity.CRITICAL if overdue else OperationalAlert.Severity.WARNING, title=f"客户发票 {invoice.number} {'已逾期' if overdue else '7 天内到期'}", detail=f"待收 {invoice.outstanding_amount} {invoice.currency}", due_date=invoice.due_date)
    for invoice in SalesInvoice.objects.filter(sdi_status="rejected"):
        created += _upsert("sdi_rejected", "SalesInvoice", invoice.pk, severity=OperationalAlert.Severity.CRITICAL, title=f"SDI 单据 {invoice.number} 被拒收", detail="请查看回执、修正数据后重新提交。")
    for job in IntegrationJob.objects.filter(status="failed"):
        created += _upsert("integration_failed", "IntegrationJob", job.pk, severity=OperationalAlert.Severity.WARNING, title=f"{job.connector} 接口任务失败", detail=job.last_error)
    for rule in SafetyStockRule.objects.select_related("product", "location").filter(product__active=True, location__active=True):
        quantity = _balance(rule.product_id, rule.location_id)
        if quantity < rule.minimum_quantity:
            created += _upsert("low_stock", "SafetyStockRule", rule.pk, severity=OperationalAlert.Severity.WARNING, title=f"{rule.product.sku} 低于库存下限", detail=f"{rule.location.code} 当前 {quantity}，下限 {rule.minimum_quantity}，目标 {rule.target_quantity}")
    aging_cutoff = today - timedelta(days=180)
    aging_keys = StockMovement.objects.filter(movement_type="receipt", received_date__lte=aging_cutoff).values_list("product_id", "destination_location_id").distinct()
    for product_id, location_id in aging_keys:
        quantity = _balance(product_id, location_id)
        if quantity > 0:
            movement = StockMovement.objects.filter(product_id=product_id, destination_location_id=location_id, movement_type="receipt").select_related("product", "destination_location").order_by("received_date").first()
            created += _upsert("inventory_aging", "ProductLocation", f"{product_id}:{location_id}", severity=OperationalAlert.Severity.WARNING, title=f"{movement.product.sku} 存在超长库龄库存", detail=f"{movement.destination_location.code} 估算余额 {quantity}，最早收货 {movement.received_date}", due_date=movement.received_date)
    expiry_limit = today + timedelta(days=30)
    for movement in StockMovement.objects.filter(movement_type="receipt", expiry_date__isnull=False, expiry_date__lte=expiry_limit).select_related("product", "destination_location"):
        quantity = _balance(movement.product_id, movement.destination_location_id)
        if quantity > 0:
            created += _upsert("inventory_expiry", "StockMovement", movement.pk, severity=OperationalAlert.Severity.CRITICAL if movement.expiry_date < today else OperationalAlert.Severity.WARNING, title=f"{movement.product.sku} {'已过期' if movement.expiry_date < today else '30 天内到期'}", detail=f"批次 {movement.lot_code or '未填写'} · {movement.destination_location.code} 估算余额 {quantity}", due_date=movement.expiry_date)
    return {"created": created, "open": OperationalAlert.objects.filter(status=OperationalAlert.Status.OPEN).count()}