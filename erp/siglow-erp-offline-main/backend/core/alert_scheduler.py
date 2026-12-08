from datetime import timedelta
from decimal import Decimal

from django.utils import timezone

from core.models import OperationalAlert


def _upsert(*, category, source_type, source_id, severity, title, detail="", due_date=None):
    alert, created = OperationalAlert.objects.update_or_create(
        category=category,
        source_type=source_type,
        source_id=str(source_id),
        defaults={
            "severity": severity,
            "title": title,
            "detail": detail,
            "due_date": due_date,
            "status": OperationalAlert.Status.OPEN,
            "resolved_at": None,
            "resolution_note": "",
        },
    )
    return alert, created


def refresh_scheduled_operational_alerts(*, today=None):
    """Refresh internal alerts without contacting any external service."""
    from finance.models import SupplierInvoice
    from integrations.models import IntegrationJob
    from inventory.models import SafetyStockRule
    from inventory.services import available_quantity, inventory_aging_report
    from sales.models import SalesInvoice

    today = today or timezone.localdate()
    generated = 0

    for invoice in SupplierInvoice.objects.exclude(
        status__in=[SupplierInvoice.Status.PAID, SupplierInvoice.Status.CANCELLED]
    ).filter(due_date__isnull=False, due_date__lte=today + timedelta(days=7)):
        _, created = _upsert(
            category="payable_due",
            source_type="SupplierInvoice",
            source_id=invoice.pk,
            severity=(
                OperationalAlert.Severity.CRITICAL
                if invoice.due_date < today else OperationalAlert.Severity.WARNING
            ),
            title=f"供应商发票 {invoice.number} 即将到期",
            detail=f"待付 {invoice.outstanding_amount} {invoice.currency}",
            due_date=invoice.due_date,
        )
        generated += int(created)

    for invoice in SalesInvoice.objects.exclude(
        status__in=[SalesInvoice.Status.PAID, SalesInvoice.Status.CANCELLED]
    ).filter(due_date__isnull=False, due_date__lte=today + timedelta(days=7)):
        _, created = _upsert(
            category="receivable_due",
            source_type="SalesInvoice",
            source_id=invoice.pk,
            severity=(
                OperationalAlert.Severity.CRITICAL
                if invoice.due_date < today else OperationalAlert.Severity.WARNING
            ),
            title=f"客户发票 {invoice.number} 即将到期",
            detail=f"待收 {invoice.outstanding_amount} {invoice.currency}",
            due_date=invoice.due_date,
        )
        generated += int(created)

    for rule in SafetyStockRule.objects.select_related("product", "location"):
        available = available_quantity(rule.product_id, rule.location_id)
        if available >= rule.minimum_quantity:
            OperationalAlert.objects.filter(
                category="low_stock", source_type="SafetyStockRule", source_id=str(rule.pk),
                status__in=[OperationalAlert.Status.OPEN, OperationalAlert.Status.ACKNOWLEDGED],
            ).update(status=OperationalAlert.Status.RESOLVED, resolved_at=timezone.now())
            continue
        _, created = _upsert(
            category="low_stock",
            source_type="SafetyStockRule",
            source_id=rule.pk,
            severity=OperationalAlert.Severity.WARNING,
            title=f"{rule.product.sku} 低于安全库存",
            detail=(
                f"仓库 {rule.location.code} 可用 {available}，安全下限 {rule.minimum_quantity}，"
                f"目标库存 {rule.target_quantity}。"
            ),
        )
        generated += int(created)

    aging = inventory_aging_report(as_of=today, age_bucket="over_365", limit=1)
    stale_quantity = Decimal(aging["totals"]["over_365"])
    stale_value = Decimal(aging["value_totals_eur"]["over_365"])
    if stale_quantity > 0:
        _, created = _upsert(
            category="inventory_aging",
            source_type="InventoryAging",
            source_id="over_365",
            severity=OperationalAlert.Severity.WARNING,
            title="存在 365 天以上长期库存",
            detail=f"数量 {stale_quantity}，参考库存金额 {stale_value} EUR。",
        )
        generated += int(created)

    for invoice in SalesInvoice.objects.filter(sdi_status=SalesInvoice.SdiStatus.REJECTED):
        _, created = _upsert(
            category="sdi_rejected",
            source_type="SalesInvoice",
            source_id=invoice.pk,
            severity=OperationalAlert.Severity.CRITICAL,
            title=f"SDI 发票 {invoice.number} 被拒收",
            detail=invoice.sdi_last_error,
        )
        generated += int(created)

    for job in IntegrationJob.objects.filter(status=IntegrationJob.Status.FAILED):
        _, created = _upsert(
            category="integration_failed",
            source_type="IntegrationJob",
            source_id=job.pk,
            severity=OperationalAlert.Severity.CRITICAL,
            title=f"{job.connector} 接口任务失败",
            detail=job.last_error,
        )
        generated += int(created)

    return {
        "created": generated,
        "open": OperationalAlert.objects.filter(status=OperationalAlert.Status.OPEN).count(),
    }
