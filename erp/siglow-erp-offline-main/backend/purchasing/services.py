from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from functools import wraps
from threading import RLock

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Prefetch, Q, Sum
from django.utils import timezone

from catalog.models import Product
from core.models import AuditEvent, OperationalAlert
from inventory.models import (
    InventoryLocation, InventoryReservation, SafetyStockRule, StockMovement, StorageBin,
    WarehouseExecutionTask, WarehouseSuggestion, PickingBackorder,
)
from inventory.services import create_movement, quantity_at_bin

from .models import (
    InboundReceipt,
    InboundReceiptLine,
    InboundShipment,
    InboundShipmentLine,
    PurchaseOrder,
    PurchaseOrderLine,
    InventoryValuationLayer,
    ReplenishmentLine,
    ReplenishmentRun,
    ReplenishmentPurchaseAllocation,
    FactoryProductionTask,
)


def update_base_valuation_layer(line):
    """Create or refresh a receipt's auditable PO-based cost layer.

    A product master price is deliberately not accepted here because it is not
    a historical source document. Posted landed-cost layers remain immutable to
    later receipt updates.
    """
    if not line.shipment.inventory_posting_enabled or line.received_quantity <= 0:
        return None
    po_line = line.purchase_order_line
    if not po_line or po_line.unit_price <= 0 or po_line.order.exchange_rate_to_eur <= 0:
        return None
    base_cost = po_line.unit_price * po_line.order.exchange_rate_to_eur
    layer = InventoryValuationLayer.objects.filter(
        shipment_line=line,
        cost_status=InventoryValuationLayer.CostStatus.BASE,
        landed_cost__isnull=True,
    ).order_by("-id").first()
    values = {
        "product": line.product,
        "quantity": line.received_quantity,
        "base_unit_cost_eur": base_cost,
        "landed_unit_cost_eur": Decimal("0"),
        "total_unit_cost_eur": base_cost,
        "posted_at": timezone.now(),
    }
    if layer:
        for key, value in values.items():
            setattr(layer, key, value)
        layer.save(update_fields=[*values.keys(), "updated_at"])
    else:
        layer = InventoryValuationLayer.objects.create(
            shipment_line=line,
            landed_cost=None,
            cost_status=InventoryValuationLayer.CostStatus.BASE,
            **values,
        )
    return layer


def create_receipt_payables(receipt, user=None):
    """Create one provisional AP invoice per PO represented in a receipt.

    The receipt is the immutable quantity source.  The generated invoice is a
    draft because the supplier's final tax invoice number and VAT can arrive
    later; finance must still review and approve it before posting.
    """
    from finance.models import SupplierInvoice

    receipt_lines = receipt.lines.select_related(
        "shipment_line__purchase_order_line__order__supplier"
    ).filter(
        received_quantity__gt=0,
        shipment_line__purchase_order_line__isnull=False,
    )
    by_order = defaultdict(lambda: Decimal("0"))
    orders = {}
    for receipt_line in receipt_lines:
        po_line = receipt_line.shipment_line.purchase_order_line
        orders[po_line.order_id] = po_line.order
        by_order[po_line.order_id] += receipt_line.received_quantity * po_line.unit_price

    created = []
    for order_id, net_amount in by_order.items():
        order = orders[order_id]
        net_amount = net_amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if net_amount <= 0:
            continue
        invoice, was_created = SupplierInvoice.objects.get_or_create(
            inbound_receipt=receipt,
            purchase_order=order,
            defaults={
                "number": f"AP-R{receipt.pk}-PO{order.pk}",
                "supplier": order.supplier,
                "invoice_date": receipt.receipt_date,
                "due_date": receipt.receipt_date + timedelta(days=order.supplier.payment_terms_days),
                "currency": order.currency,
                "net_amount": net_amount,
                "vat_amount": Decimal("0"),
                "total_amount": net_amount,
                "exchange_rate_to_eur": order.exchange_rate_to_eur,
                "status": SupplierInvoice.Status.DRAFT,
                "notes": f"Auto-created from inbound receipt {receipt.pk}; pending supplier invoice review.",
                "created_by": user,
            },
        )
        invoice.purchase_orders.add(order)
        invoice.inbound_receipts.add(receipt)
        if was_created:
            AuditEvent.objects.create(
                actor=user,
                action="finance.supplier_invoice.created_from_receipt",
                entity_type="SupplierInvoice",
                entity_id=str(invoice.pk),
                after={
                    "receipt": receipt.pk,
                    "purchase_order": order.number,
                    "currency": order.currency,
                    "total_amount": str(net_amount),
                    "status": invoice.status,
                },
            )
            created.append(invoice)
    return created


_replenishment_generation_lock = RLock()


def _serialize_replenishment_generation(func):
    @wraps(func)
    def wrapped(*args, **kwargs):
        with _replenishment_generation_lock:
            return func(*args, **kwargs)
    return wrapped


def _sum_map(queryset, keys):
    result = {}
    for row in queryset.values(*keys).annotate(total=Sum("quantity")):
        result[tuple(row[key] for key in keys)] = row["total"] or Decimal("0")
    return result


def _open_purchase_quantity_by_product():
    """Return only the not-yet-received quantity from active purchase orders."""
    result = defaultdict(lambda: Decimal("0"))
    active_lines = PurchaseOrderLine.objects.select_related("order").exclude(
        order__status__in=[PurchaseOrder.Status.CANCELLED, PurchaseOrder.Status.RECEIVED]
    )
    for line in active_lines:
        result[(line.product_id,)] += max(line.quantity - line.received_quantity, Decimal("0"))
    return result


def _replenishment_inputs_changed_since(moment):
    return any([
        Product.objects.filter(updated_at__gt=moment).exists(),
        SafetyStockRule.objects.filter(updated_at__gt=moment).exists(),
        StockMovement.objects.filter(created_at__gt=moment).exists(),
        InventoryReservation.objects.filter(updated_at__gt=moment).exists(),
        PurchaseOrder.objects.filter(updated_at__gt=moment).exists(),
        InboundShipment.objects.filter(updated_at__gt=moment).exists(),
    ])


def current_replenishment_run(user=None):
    """Return the current draft without creating or changing business data."""
    return ReplenishmentRun.objects.filter(
        status=ReplenishmentRun.Status.DRAFT
    ).order_by("-created_at").first()


def replenishment_run_is_stale(run):
    return bool(
        run
        and run.status == ReplenishmentRun.Status.DRAFT
        and _replenishment_inputs_changed_since(run.created_at)
    )


@_serialize_replenishment_generation
@transaction.atomic
def generate_replenishment_run(user=None):
    ReplenishmentRun.objects.filter(status=ReplenishmentRun.Status.DRAFT).update(
        status=ReplenishmentRun.Status.SUPERSEDED
    )
    run = ReplenishmentRun.objects.create(created_by=user)
    incoming_stock = _sum_map(StockMovement.objects.all(), ["product_id", "destination_location_id"])
    outgoing_stock = _sum_map(StockMovement.objects.all(), ["product_id", "source_location_id"])
    reservations = _sum_map(
        InventoryReservation.objects.filter(status=InventoryReservation.Status.ACTIVE),
        ["order_line__product_id", "location_id"],
    )
    open_po = _open_purchase_quantity_by_product()
    forecast_window_days = 30
    forecast_start = timezone.now() - timedelta(days=forecast_window_days)
    shipped_30d = _sum_map(StockMovement.objects.filter(movement_type=StockMovement.MovementType.SHIPMENT, created_at__gte=forecast_start), ["product_id", "source_location_id"])
    open_backorders = _sum_map(PickingBackorder.objects.filter(status=PickingBackorder.Status.OPEN), ["order_line__product_id", "source_picking_line__picking_list__location_id"])
    standalone_inbound = {}
    for row in (
        InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED)
        .filter(purchase_orders__isnull=True)
        .values("lines__product_id")
        .annotate(total=Sum("lines__quantity"))
    ):
        if row["lines__product_id"]:
            standalone_inbound[(row["lines__product_id"],)] = row["total"] or Decimal("0")

    created = 0
    covered_products = set()
    rules = (
        SafetyStockRule.objects.filter(product__active=True)
        .select_related("product__supplier", "location")
        .order_by("product__sku")
    )
    for rule in rules:
        product = rule.product
        covered_products.add(product.pk)
        key = (product.pk, rule.location_id)
        on_hand = incoming_stock.get(key, Decimal("0")) - outgoing_stock.get(key, Decimal("0"))
        reserved = reservations.get(key, Decimal("0"))
        incoming = open_po.get((product.pk,), Decimal("0")) + standalone_inbound.get((product.pk,), Decimal("0"))
        projected = on_hand - reserved + incoming
        average_daily_sales = (shipped_30d.get(key, Decimal("0")) / Decimal(forecast_window_days)).quantize(Decimal("0.001"))
        forecast_days = int(rule.lead_time_days)
        forecast_demand = (average_daily_sales * Decimal(forecast_days)).quantize(Decimal("0.001"))
        reorder_point = max(rule.minimum_quantity, forecast_demand)
        effective_target = max(rule.target_quantity, forecast_demand + rule.minimum_quantity)
        backorder_quantity = open_backorders.get(key, Decimal("0"))
        if projected >= reorder_point and backorder_quantity <= 0:
            continue
        pack = Decimal(str(product.units_per_case or 1))
        shortfall = max(effective_target - projected, Decimal("0"))
        recommended = (shortfall / pack).to_integral_value(rounding=ROUND_CEILING) * pack
        status = ReplenishmentLine.Status.SUGGESTED
        reason = ""
        if product.no_stock:
            status, reason, recommended = ReplenishmentLine.Status.EXCEPTION, "商品标记为不计库存", Decimal("0")
        elif product.safety_stock_pending:
            status, reason, recommended = ReplenishmentLine.Status.EXCEPTION, "安全库存规则待确认", Decimal("0")
        elif not product.supplier_id:
            status, reason, recommended = ReplenishmentLine.Status.EXCEPTION, "商品未设置供应商", Decimal("0")
        ReplenishmentLine.objects.update_or_create(
            run=run, product=product, location=rule.location,
            defaults={
                "supplier": product.supplier,
                "on_hand_quantity": on_hand,
                "reserved_quantity": reserved,
                "incoming_quantity": incoming,
                "projected_quantity": projected,
                "minimum_quantity": rule.minimum_quantity,
                "target_quantity": rule.target_quantity,
                "average_daily_sales": average_daily_sales, "forecast_days": forecast_days,
                "forecast_demand": forecast_demand, "reorder_point": reorder_point,
                "effective_target_quantity": effective_target, "backorder_quantity": backorder_quantity,
                "pack_quantity": pack,
                "recommended_quantity": recommended,
                "status": status,
                "reason": reason,
            },
        )
        created += 1

    main = InventoryLocation.objects.filter(kind=InventoryLocation.Kind.INTERNAL).order_by("pk").first()
    if main:
        pending = Product.objects.filter(active=True, safety_stock_pending=True).exclude(pk__in=covered_products)
        for product in pending.select_related("supplier"):
            key = (product.pk, main.pk)
            on_hand = incoming_stock.get(key, Decimal("0")) - outgoing_stock.get(key, Decimal("0"))
            reserved = reservations.get(key, Decimal("0"))
            incoming = open_po.get((product.pk,), Decimal("0")) + standalone_inbound.get((product.pk,), Decimal("0"))
            ReplenishmentLine.objects.update_or_create(
                run=run, product=product, location=main,
                defaults={
                    "supplier": product.supplier,
                "on_hand_quantity": on_hand, "reserved_quantity": reserved, "incoming_quantity": incoming,
                "projected_quantity": on_hand - reserved + incoming,
                "minimum_quantity": 0, "target_quantity": 0,
                "average_daily_sales": (shipped_30d.get(key, Decimal("0")) / Decimal(forecast_window_days)).quantize(Decimal("0.001")),
                "forecast_days": 0, "forecast_demand": 0, "reorder_point": 0, "effective_target_quantity": 0,
                "backorder_quantity": open_backorders.get(key, Decimal("0")),
                "pack_quantity": Decimal(str(product.units_per_case or 1)), "recommended_quantity": 0,
                "status": ReplenishmentLine.Status.EXCEPTION, "reason": "安全库存上下限无效或缺失",
                },
            )
            created += 1

    AuditEvent.objects.create(
        actor=user, action="purchasing.replenishment.generated", entity_type="ReplenishmentRun",
        entity_id=str(run.pk), after={"lines": created},
    )
    return run


@transaction.atomic
def review_replenishment_lines(run, changes, user=None):
    run = ReplenishmentRun.objects.select_for_update().get(pk=run.pk)
    if run.status != ReplenishmentRun.Status.DRAFT:
        raise ValidationError("只有待审核的补货批次可以修改。")
    if ReplenishmentRun.objects.filter(created_at__gt=run.created_at).exists():
        raise ValidationError("该补货批次已被更新方案替代，只能查看。")
    if not isinstance(changes, list) or not changes:
        raise ValidationError("请提交至少一条补货审核记录。")

    line_ids = [change.get("id") for change in changes if change.get("id")]
    lines = {
        line.pk: line
        for line in ReplenishmentLine.objects.select_for_update(of=("self",)).select_related("product").filter(
            run=run, pk__in=line_ids
        )
    }
    if len(lines) != len(set(line_ids)):
        raise ValidationError("存在不属于当前补货批次的明细。")

    reviewed_at = timezone.now()
    audit_changes = []
    for change in changes:
        line = lines.get(change.get("id"))
        if not line:
            raise ValidationError("补货明细不存在。")
        before = {
            "status": line.status,
            "selected_for_purchase": line.selected_for_purchase,
            "adjusted_quantity": str(line.adjusted_quantity) if line.adjusted_quantity is not None else None,
            "review_note": line.review_note,
        }
        excluded = bool(change.get("excluded", line.status == ReplenishmentLine.Status.EXCLUDED))
        selected = bool(change.get("selected_for_purchase", line.selected_for_purchase))
        adjusted_raw = change.get("adjusted_quantity", line.adjusted_quantity)
        note = str(change.get("review_note", line.review_note) or "").strip()[:255]

        if excluded:
            if line.status not in {ReplenishmentLine.Status.SUGGESTED, ReplenishmentLine.Status.EXCLUDED}:
                raise ValidationError(f"{line.product.sku} 当前状态不可排除。")
            line.status = ReplenishmentLine.Status.EXCLUDED
            selected = False
        elif line.status == ReplenishmentLine.Status.EXCLUDED:
            line.status = ReplenishmentLine.Status.SUGGESTED

        if line.status != ReplenishmentLine.Status.SUGGESTED and selected:
            raise ValidationError(f"{line.product.sku} 不是可采购建议，不能勾选。")

        adjusted = None
        if adjusted_raw not in (None, ""):
            try:
                adjusted = Decimal(str(adjusted_raw))
            except Exception as exc:
                raise ValidationError(f"{line.product.sku} 的调整数量不是有效数字。") from exc
            if adjusted <= 0:
                raise ValidationError(f"{line.product.sku} 的调整数量必须大于 0。")
            if line.pack_quantity <= 0 or adjusted % line.pack_quantity != 0:
                raise ValidationError(f"{line.product.sku} 的调整数量必须是整箱数量的整数倍。")

        line.selected_for_purchase = selected
        line.adjusted_quantity = adjusted
        line.review_note = note
        line.reviewed_by = user
        line.reviewed_at = reviewed_at
        line.save(update_fields=[
            "status", "selected_for_purchase", "adjusted_quantity", "review_note",
            "reviewed_by", "reviewed_at",
        ])
        audit_changes.append({
            "line_id": line.pk,
            "sku": line.product.sku,
            "before": before,
            "after": {
                "status": line.status,
                "selected_for_purchase": line.selected_for_purchase,
                "adjusted_quantity": str(line.adjusted_quantity) if line.adjusted_quantity is not None else None,
                "review_note": line.review_note,
            },
        })

    AuditEvent.objects.create(
        actor=user,
        action="purchasing.replenishment.reviewed",
        entity_type="ReplenishmentRun",
        entity_id=str(run.pk),
        after={"changes": audit_changes},
    )
    return run


@transaction.atomic
def approve_replenishment_run(run, user=None):
    run = ReplenishmentRun.objects.select_for_update().prefetch_related(
        Prefetch(
            "lines",
            queryset=ReplenishmentLine.objects.select_related(
                "product", "supplier", "purchase_order_line"
            ).order_by("pk"),
        )
    ).get(pk=run.pk)
    if run.status == ReplenishmentRun.Status.CONVERTED:
        return list(PurchaseOrder.objects.filter(lines__replenishment_lines__run=run).distinct())
    if run.status != ReplenishmentRun.Status.DRAFT:
        raise ValidationError("只有待审核的补货批次可以生成采购单。")
    if ReplenishmentRun.objects.filter(created_at__gt=run.created_at).exists():
        raise ValidationError("该补货批次已被更新方案替代，不能生成采购单。")
    selected_lines = [
        line for line in run.lines.all()
        if line.status == ReplenishmentLine.Status.SUGGESTED and line.selected_for_purchase
    ]
    if not selected_lines:
        raise ValidationError("请先明确勾选需要采购的商品。")

    errors = []
    groups = defaultdict(list)
    for line in selected_lines:
        quantity = line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity
        if not line.supplier_id:
            errors.append(f"{line.product.sku} 未设置供应商")
        if line.product.purchase_price <= 0:
            errors.append(f"{line.product.sku} 缺少有效采购价")
        if line.pack_quantity <= 0:
            errors.append(f"{line.product.sku} 整箱数量无效")
        elif quantity <= 0 or quantity % line.pack_quantity != 0:
            errors.append(f"{line.product.sku} 采购数量必须为整箱整数倍")
        if line.supplier_id and line.product.purchase_price > 0 and line.pack_quantity > 0 and quantity > 0:
            groups[line.supplier].append(line)
    if errors:
        suffix = "" if len(errors) <= 20 else f"；另有 {len(errors) - 20} 条错误"
        raise ValidationError("；".join(errors[:20]) + suffix)
    orders = []
    for supplier, lines in groups.items():
        number = f"PO-R{run.pk:05d}-{supplier.code}"[:40]
        order, _ = PurchaseOrder.objects.get_or_create(
            number=number,
            defaults={"supplier": supplier, "order_date": date.today(), "currency": "EUR", "status": "draft",
                      "notes": f"Generated from replenishment run {run.pk}"},
        )
        by_product = defaultdict(list)
        for line in lines:
            by_product[line.product].append(line)
        for product, product_lines in by_product.items():
            total_quantity = sum(
                (line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity)
                for line in product_lines
            )
            po_line, _ = PurchaseOrderLine.objects.get_or_create(
                order=order,
                product=product,
                defaults={"quantity": total_quantity, "unit_price": product.purchase_price},
            )
            for line in product_lines:
                allocated_quantity = (
                    line.adjusted_quantity if line.adjusted_quantity is not None
                    else line.recommended_quantity
                )
                ReplenishmentPurchaseAllocation.objects.update_or_create(
                    replenishment_line=line,
                    purchase_order_line=po_line,
                    defaults={"quantity": allocated_quantity},
                )
                line.purchase_order_line = po_line
                line.status = ReplenishmentLine.Status.CONVERTED
                line.save(update_fields=["purchase_order_line", "status"])
        orders.append(order)
    run.status = ReplenishmentRun.Status.CONVERTED
    run.approved_by = user
    run.approved_at = timezone.now()
    run.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="purchasing.replenishment.converted", entity_type="ReplenishmentRun",
        entity_id=str(run.pk), after={"purchase_orders": [order.number for order in orders]},
    )
    return orders


def sync_factory_production_tasks(order, user=None):
    """Create one traceable supplier-production task for each confirmed PO line; never posts inventory."""
    if order.status not in {
        PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.SENT,
        PurchaseOrder.Status.SUPPLIER_CONFIRMED, PurchaseOrder.Status.PARTIALLY_RECEIVED,
    }:
        return []
    tasks = []
    for line in order.lines.select_related("product").all():
        task, created = FactoryProductionTask.objects.get_or_create(
            purchase_order_line=line, batch_code="MAIN",
            defaults={
                "planned_quantity": line.quantity,
                "expected_completion_date": order.expected_date,
                "created_by": user, "updated_by": user,
            },
        )
        if not created and task.planned_quantity != line.quantity and not any((
            task.in_production_quantity, task.completed_quantity, task.rejected_quantity,
            task.staged_quantity, task.dispatched_quantity,
        )):
            task.planned_quantity = line.quantity
            task.expected_completion_date = order.expected_date
            task.updated_by = user
            task.save(update_fields=["planned_quantity", "expected_completion_date", "updated_by", "updated_at"])
        tasks.append(task)
    return tasks


@transaction.atomic
def transition_purchase_order(order, target_status, user=None):
    order = PurchaseOrder.objects.select_for_update().prefetch_related("lines").get(pk=order.pk)
    transitions = {
        PurchaseOrder.Status.DRAFT: {PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.CANCELLED},
        PurchaseOrder.Status.CONFIRMED: {PurchaseOrder.Status.SENT, PurchaseOrder.Status.CANCELLED},
        PurchaseOrder.Status.SENT: {PurchaseOrder.Status.SUPPLIER_CONFIRMED, PurchaseOrder.Status.CANCELLED},
        PurchaseOrder.Status.SUPPLIER_CONFIRMED: {PurchaseOrder.Status.CANCELLED},
    }
    if target_status not in transitions.get(order.status, set()):
        raise ValidationError(f"不允许从 {order.get_status_display()} 变更为该状态。")
    if target_status == PurchaseOrder.Status.CANCELLED and any(
        line.received_quantity > 0 for line in order.lines.all()
    ):
        raise ValidationError("已有到货数量的采购单不能取消。")
    if target_status == PurchaseOrder.Status.CANCELLED and FactoryProductionTask.objects.filter(
        purchase_order_line__order=order
    ).filter(
        Q(in_production_quantity__gt=0) | Q(completed_quantity__gt=0) | Q(staged_quantity__gt=0) | Q(dispatched_quantity__gt=0)
    ).exists():
        raise ValidationError("采购单已有供应商生产、完工或发运记录，不能直接取消。")
    if target_status == PurchaseOrder.Status.CANCELLED and order.shipments.exclude(
        status=InboundShipment.Status.RECEIVED
    ).exists():
        raise ValidationError("采购单已有未完成的在途货物，不能取消。")
    before = order.status
    now = timezone.now()
    order.status = target_status
    update_fields = ["status", "updated_at"]
    if target_status == PurchaseOrder.Status.CONFIRMED:
        order.confirmed_at = now
        update_fields.append("confirmed_at")
    elif target_status == PurchaseOrder.Status.SENT:
        order.sent_at = now
        update_fields.append("sent_at")
    elif target_status == PurchaseOrder.Status.SUPPLIER_CONFIRMED:
        order.supplier_confirmed_at = now
        update_fields.append("supplier_confirmed_at")
    order.save(update_fields=update_fields)
    if target_status in {PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.SENT, PurchaseOrder.Status.SUPPLIER_CONFIRMED}:
        sync_factory_production_tasks(order, user)
    AuditEvent.objects.create(
        actor=user, action="purchasing.purchase_order.transition", entity_type="PurchaseOrder",
        entity_id=str(order.pk), before={"status": before}, after={"status": target_status},
    )
    return order


@transaction.atomic
def create_inbound_from_purchase_order(order, data, user=None):
    order = PurchaseOrder.objects.select_for_update().prefetch_related("lines__product").get(pk=order.pk)
    if order.status not in {
        PurchaseOrder.Status.CONFIRMED,
        PurchaseOrder.Status.SENT,
        PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        PurchaseOrder.Status.PARTIALLY_RECEIVED,
    }:
        raise ValidationError("采购单确认后才能创建在途货物。")
    reference = str(data.get("reference", "")).strip()
    if not reference:
        raise ValidationError("在途批次号不能为空。")
    if InboundShipment.objects.filter(reference=reference).exists():
        raise ValidationError("在途批次号已存在。")
    target_location_id = data.get("target_location") or None
    receiving_bin_id = data.get("receiving_bin") or None
    if target_location_id:
        target = InventoryLocation.objects.filter(pk=target_location_id).first()
        if not target or target.kind != InventoryLocation.Kind.INTERNAL:
            raise ValidationError("目标仓库必须是内部仓库。")
    if not target_location_id or not receiving_bin_id:
        raise ValidationError("创建正式在途批次前必须选择目标仓库和收货暂存位。")
    receiving_bin = StorageBin.objects.select_related("zone__location").filter(pk=receiving_bin_id).first()
    if (
        not receiving_bin
        or not receiving_bin.active
        or receiving_bin.bin_type != StorageBin.BinType.BUFFER
        or receiving_bin.zone.location_id != target_location_id
    ):
        raise ValidationError("收货暂存位必须是目标仓库内已启用的缓冲库位。")
    allocated = defaultdict(lambda: Decimal("0"))
    for row in InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED).filter(
        lines__purchase_order_line__order=order
    ).values("lines__purchase_order_line_id").annotate(total=Sum("lines__quantity")):
        if row["lines__purchase_order_line_id"]:
            allocated[row["lines__purchase_order_line_id"]] = row["total"] or Decimal("0")
    requested_rows = data.get("lines") or []
    requested = {}
    if requested_rows:
        try:
            requested = {int(row["id"]): Decimal(str(row.get("quantity", 0))) for row in requested_rows}
        except (KeyError, TypeError, ValueError) as exc:
            raise ValidationError("在途商品明细格式无效。") from exc
    remaining = []
    for line in order.lines.all():
        available = max(line.quantity - line.received_quantity - allocated[line.pk], Decimal("0"))
        quantity = requested.get(line.pk, available if not requested_rows else Decimal("0"))
        if quantity < 0 or quantity > available:
            raise ValidationError(f"{line.product.sku} 的本次发运数量超过尚未安排数量。")
        if quantity > 0:
            remaining.append((line, quantity))
    if not remaining:
        raise ValidationError("该采购单没有尚未安排的到货数量。")
    shipment = InboundShipment.objects.create(
        reference=reference,
        container_number=str(data.get("container_number", "")).strip(),
        transport_mode=data.get("transport_mode") or "sea",
        etd=data.get("etd") or None,
        eta=data.get("eta") or None,
        target_location_id=target_location_id,
        receiving_bin=receiving_bin,
        legacy_direct_posting=False,
        source_system="purchase_order",
        source_key=f"purchase-order:{order.pk}:{reference}",
        inventory_posting_enabled=True,
        notes=str(data.get("notes", "")).strip(),
    )
    shipment.purchase_orders.add(order)
    InboundShipmentLine.objects.bulk_create([
        InboundShipmentLine(
            shipment=shipment, product=line.product, purchase_order_line=line,
            quantity=quantity, carton_count=0, source_key=f"po-line:{line.pk}",
        )
        for line, quantity in remaining
    ])
    AuditEvent.objects.create(
        actor=user, action="purchasing.purchase_order.inbound_created", entity_type="PurchaseOrder",
        entity_id=str(order.pk), after={"shipment": shipment.reference, "lines": len(remaining)},
    )
    return shipment


def _movement_exists(reference):
    return StockMovement.objects.filter(reference=reference).exists()


def _ensure_transit_stock(shipment, user=None):
    source, _ = InventoryLocation.objects.get_or_create(
        code="SUPPLIER-SOURCE", defaults={"name": "Supplier source", "kind": InventoryLocation.Kind.SUPPLIER}
    )
    transit, _ = InventoryLocation.objects.get_or_create(
        code="IN-TRANSIT", defaults={"name": "Goods in transit", "kind": InventoryLocation.Kind.TRANSIT}
    )
    if not shipment.inventory_posting_enabled:
        return transit
    for line in shipment.lines.select_related("product"):
        reference = f"INBOUND-DEPART-{shipment.pk}-{line.pk}"[:80]
        if not _movement_exists(reference):
            create_movement(
                product=line.product, source_location=source, destination_location=transit,
                quantity=line.quantity, reference=reference, movement_type=StockMovement.MovementType.RECEIPT,
                user=user, lot_code=line.lot_code, received_date=line.received_date,
                notes=f"Inbound shipment {shipment.reference} departed",
            )
    return transit


def _variance_location(code, name, kind):
    location, _ = InventoryLocation.objects.get_or_create(
        code=code, defaults={"name": name, "kind": kind}
    )
    return location


def _select_putaway_bin(*, shipment, product, quantity):
    category_tokens = {
        str(getattr(product.category, "code", "") or "").strip().lower(),
        str(getattr(product.category, "name_zh", "") or "").strip().lower(),
    } if product.category_id else set()
    category_tokens.discard("")
    ranked = []
    candidates = StorageBin.objects.select_related("zone__location").filter(
        zone__location=shipment.target_location, zone__location__active=True, active=True,
        bin_type__in=[StorageBin.BinType.STORAGE, StorageBin.BinType.PICKING],
    ).exclude(pk=shipment.receiving_bin_id)
    for candidate in candidates:
        hint = candidate.category_hint.strip().lower()
        if hint and hint not in category_tokens:
            continue
        totals = StockMovement.objects.filter(
            Q(source_bin=candidate) | Q(destination_bin=candidate),
            reversal_of__isnull=True, reversal__isnull=True,
        ).aggregate(
            incoming=Sum("quantity", filter=Q(destination_bin=candidate)),
            outgoing=Sum("quantity", filter=Q(source_bin=candidate)),
        )
        used = (totals["incoming"] or Decimal("0")) - (totals["outgoing"] or Decimal("0"))
        if candidate.capacity_quantity is not None and used + quantity > candidate.capacity_quantity:
            continue
        same_product = quantity_at_bin(product.pk, candidate.pk) > 0
        utilization = used / candidate.capacity_quantity if candidate.capacity_quantity else Decimal("0")
        ranked.append((0 if same_product else 1, 0 if hint else 1, utilization, candidate.pick_sequence, candidate.code, candidate))
    return sorted(ranked, key=lambda item: item[:-1])[0][-1] if ranked else None


def _create_putaway_task(*, shipment, receipt, receipt_line, quantity, user):
    destination = _select_putaway_bin(shipment=shipment, product=receipt_line.shipment_line.product, quantity=quantity)
    if destination is None:
        OperationalAlert.objects.get_or_create(
            category="putaway_capacity", source_type="InboundReceiptLine", source_id=str(receipt_line.pk),
            status=OperationalAlert.Status.OPEN,
            defaults={
                "severity": OperationalAlert.Severity.CRITICAL,
                "title": f"到货 {shipment.reference} 缺少可用上架库位",
                "detail": f"{receipt_line.shipment_line.product.sku} 数量 {quantity} 留在暂存位 {shipment.receiving_bin.code}。",
            },
        )
        return None
    suggestion = WarehouseSuggestion.objects.create(
        suggestion_type=WarehouseSuggestion.SuggestionType.PUTAWAY,
        product=receipt_line.shipment_line.product,
        source_bin=shipment.receiving_bin,
        destination_bin=destination,
        quantity=quantity,
        score=Decimal("100"),
        priority=1,
        reason="到货收货后自动生成；同品优先并校验库位容量。",
        source_reference=f"INBOUND-RECEIPT-{receipt.pk}-{receipt_line.pk}",
        status=WarehouseSuggestion.Status.ACCEPTED,
        accepted_by=user,
    )
    return WarehouseExecutionTask.objects.create(
        number=f"WH-IN-{receipt.pk}-{receipt_line.pk}",
        suggestion=suggestion,
        required_steps=["source_bin", "product", "destination_bin"],
        created_by=user,
    )


@transaction.atomic
def transition_inbound_shipment(shipment, target_status, user=None):
    shipment = InboundShipment.objects.select_for_update().prefetch_related("lines__product").get(pk=shipment.pk)
    transitions = {
        InboundShipment.Status.PLANNED: {InboundShipment.Status.DEPARTED},
        InboundShipment.Status.DEPARTED: {InboundShipment.Status.IN_TRANSIT},
        InboundShipment.Status.IN_TRANSIT: {InboundShipment.Status.CUSTOMS, InboundShipment.Status.ARRIVED},
        InboundShipment.Status.CUSTOMS: {InboundShipment.Status.ARRIVED},
    }
    if target_status not in transitions.get(shipment.status, set()):
        raise ValidationError(f"不允许从 {shipment.status} 变更为 {target_status}。")
    if target_status == InboundShipment.Status.DEPARTED:
        _ensure_transit_stock(shipment, user)
        if not shipment.actual_departure:
            shipment.actual_departure = date.today()
    if target_status == InboundShipment.Status.ARRIVED and not shipment.actual_arrival:
        shipment.actual_arrival = date.today()
    before = shipment.status
    shipment.status = target_status
    shipment.save(update_fields=["status", "actual_departure", "actual_arrival", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="purchasing.inbound.transition", entity_type="InboundShipment", entity_id=str(shipment.pk),
        before={"status": before}, after={"status": target_status},
    )
    return shipment


@transaction.atomic
def receive_inbound_shipment(shipment, user=None, receipt_data=None):
    shipment = InboundShipment.objects.select_for_update().prefetch_related(
        "lines__product", "lines__purchase_order_line", "purchase_orders"
    ).get(pk=shipment.pk)
    if shipment.status == InboundShipment.Status.RECEIVED:
        return shipment
    if shipment.status not in {InboundShipment.Status.DEPARTED, InboundShipment.Status.IN_TRANSIT,
                               InboundShipment.Status.CUSTOMS, InboundShipment.Status.ARRIVED,
                               InboundShipment.Status.PARTIALLY_RECEIVED}:
        raise ValidationError("在途批次尚未离港，不能确认收货。")
    if not shipment.target_location_id or shipment.target_location.kind != InventoryLocation.Kind.INTERNAL:
        raise ValidationError("确认收货前必须选择内部目标库位。")

    if shipment.inventory_posting_enabled and not shipment.legacy_direct_posting:
        if not shipment.receiving_bin_id:
            raise ValidationError("确认收货前必须选择目标仓库内的收货暂存库位。")
        if (
            not shipment.receiving_bin.active
            or shipment.receiving_bin.zone.location_id != shipment.target_location_id
            or shipment.receiving_bin.zone.location.kind != InventoryLocation.Kind.INTERNAL
        ):
            raise ValidationError("收货暂存库位已停用或不属于目标仓库。")

    receipt_data = receipt_data or {}
    complete_requested = bool(receipt_data.get("complete", True))
    receipt_on = receipt_data.get("receipt_date") or shipment.actual_arrival or date.today()
    requested_rows = receipt_data.get("lines")
    if requested_rows is None:
        requested = None
    else:
        requested = {}
        for row in requested_rows:
            line_id = int(row["id"])
            if line_id in requested:
                raise ValidationError("同一在途明细不能重复提交。")
            requested[line_id] = row

    transit = _ensure_transit_stock(shipment, user)
    entries = []
    shipment_lines = list(shipment.lines.select_related("product", "purchase_order_line"))
    valid_line_ids = {line.pk for line in shipment_lines}
    if requested is not None and set(requested) - valid_line_ids:
        raise ValidationError("提交内容包含不属于当前在途单的明细。")

    for line in shipment_lines:
        remaining = max(
            line.quantity - line.received_quantity - line.damaged_quantity - line.shortage_quantity,
            Decimal("0"),
        )
        row = requested.get(line.pk, {}) if requested is not None else {
            "received_quantity": remaining, "damaged_quantity": 0, "variance_reason": ""
        }
        good = Decimal(str(row.get("received_quantity", 0) or 0))
        damaged = Decimal(str(row.get("damaged_quantity", 0) or 0))
        reason = str(row.get("variance_reason", "") or "").strip()
        if good < 0 or damaged < 0:
            raise ValidationError(f"{line.product.sku} 的实收和残损数量不能为负数。")
        if good + damaged > remaining:
            raise ValidationError(f"{line.product.sku} 的本次收货数量超过待收数量 {remaining}。")
        shortage = remaining - good - damaged if complete_requested else Decimal("0")
        if (damaged > 0 or shortage > 0) and not reason:
            raise ValidationError(f"{line.product.sku} 存在残损或短少，必须填写差异原因。")
        if good > 0 or damaged > 0 or shortage > 0:
            entries.append((line, good, damaged, shortage, reason))

    if not entries:
        raise ValidationError("本次没有可登记的实收、残损或短少数量。")

    receipt = InboundReceipt.objects.create(
        shipment=shipment,
        receipt_date=receipt_on,
        completed=complete_requested,
        notes=str(receipt_data.get("notes", "") or ""),
        received_by=user,
    )
    quarantine = None
    variance = None
    generated_putaway = 0
    for line, good, damaged, shortage, reason in entries:
        receipt_line = InboundReceiptLine.objects.create(
            receipt=receipt,
            shipment_line=line,
            received_quantity=good,
            damaged_quantity=damaged,
            shortage_quantity=shortage,
            variance_reason=reason,
        )
        if shipment.inventory_posting_enabled:
            if good > 0:
                receipt_destination = (
                    shipment.receiving_bin.zone.location
                    if shipment.receiving_bin_id and not shipment.legacy_direct_posting
                    else shipment.target_location
                )
                create_movement(
                    product=line.product, source_location=transit, destination_location=receipt_destination,
                    destination_bin=shipment.receiving_bin if not shipment.legacy_direct_posting else None,
                    quantity=good, reference=f"INBOUND-RECEIPT-{receipt.pk}-{receipt_line.pk}"[:80],
                    movement_type=StockMovement.MovementType.RECEIPT,
                    user=user, lot_code=line.lot_code, received_date=receipt_on,
                    notes=f"Inbound shipment {shipment.reference} received",
                )
                if not shipment.legacy_direct_posting:
                    generated_putaway += bool(_create_putaway_task(
                        shipment=shipment, receipt=receipt, receipt_line=receipt_line, quantity=good, user=user,
                    ))
            if damaged > 0:
                quarantine = quarantine or _variance_location(
                    "INBOUND-DAMAGED", "Inbound damaged goods", InventoryLocation.Kind.QUARANTINE
                )
                create_movement(
                    product=line.product, source_location=transit, destination_location=quarantine,
                    quantity=damaged, reference=f"INBOUND-DAMAGED-{receipt.pk}-{receipt_line.pk}"[:80],
                    movement_type=StockMovement.MovementType.TRANSFER,
                    user=user, lot_code=line.lot_code, received_date=receipt_on,
                    notes=reason,
                )
            if shortage > 0:
                variance = variance or _variance_location(
                    "INBOUND-VARIANCE", "Inbound receipt variance", InventoryLocation.Kind.ADJUSTMENT
                )
                create_movement(
                    product=line.product, source_location=transit, destination_location=variance,
                    quantity=shortage, reference=f"INBOUND-SHORT-{receipt.pk}-{receipt_line.pk}"[:80],
                    movement_type=StockMovement.MovementType.ADJUSTMENT,
                    user=user, lot_code=line.lot_code, received_date=receipt_on,
                    notes=reason,
                )
        line.received_quantity += good
        line.damaged_quantity += damaged
        line.shortage_quantity += shortage
        if good > 0 and not line.received_date:
            line.received_date = receipt_on
        line.save(update_fields=[
            "received_quantity", "damaged_quantity", "shortage_quantity", "received_date"
        ])
        if line.purchase_order_line_id and good > 0:
            po_line = PurchaseOrderLine.objects.select_for_update().get(pk=line.purchase_order_line_id)
            if po_line.received_quantity + good > po_line.quantity:
                raise ValidationError(f"{line.product.sku} 的累计到货数量超过采购数量。")
            po_line.received_quantity += good
            po_line.save(update_fields=["received_quantity"])
        if good > 0:
            update_base_valuation_layer(line)
        if good > 0:
            line.product.last_purchase_quantity = good
            line.product.last_purchase_date = timezone.now()
            line.product.save(update_fields=["last_purchase_quantity", "last_purchase_date", "updated_at"])

    all_accounted = all(
        line.received_quantity + line.damaged_quantity + line.shortage_quantity >= line.quantity
        for line in shipment_lines
    )
    completed = complete_requested or all_accounted
    if receipt.completed != completed:
        receipt.completed = completed
        receipt.save(update_fields=["completed", "updated_at"])
    shipment.status = InboundShipment.Status.RECEIVED if completed else InboundShipment.Status.PARTIALLY_RECEIVED
    if completed:
        shipment.received_at = timezone.now()
        shipment.received_by = user
    shipment.actual_arrival = shipment.actual_arrival or receipt_on
    if generated_putaway:
        shipment.putaway_generated_at = timezone.now()
    shipment.save(update_fields=[
        "status", "received_at", "received_by", "actual_arrival", "putaway_generated_at", "updated_at",
    ])
    for purchase_order in shipment.purchase_orders.prefetch_related("lines").all():
        lines = list(purchase_order.lines.all())
        if lines and all(line.received_quantity >= line.quantity for line in lines):
            purchase_order.status = PurchaseOrder.Status.RECEIVED
        elif any(line.received_quantity > 0 for line in lines):
            purchase_order.status = PurchaseOrder.Status.PARTIALLY_RECEIVED
        purchase_order.save(update_fields=["status", "updated_at"])
    created_payables = create_receipt_payables(receipt, user)
    AuditEvent.objects.create(
        actor=user, action="purchasing.inbound.received", entity_type="InboundShipment", entity_id=str(shipment.pk),
        after={
            "receipt": receipt.pk,
            "completed": completed,
            "inventory_posted": shipment.inventory_posting_enabled,
            "location": shipment.target_location.code,
            "received": str(sum((entry[1] for entry in entries), Decimal("0"))),
            "damaged": str(sum((entry[2] for entry in entries), Decimal("0"))),
            "shortage": str(sum((entry[3] for entry in entries), Decimal("0"))),
            "putaway_tasks": generated_putaway,
            "legacy_direct_posting": shipment.legacy_direct_posting,
            "supplier_invoices": [item.number for item in created_payables],
        },
    )
    return shipment
