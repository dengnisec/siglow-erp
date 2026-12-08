from datetime import date, datetime, time
from decimal import Decimal
from datetime import timedelta
import re
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import connection, transaction
from django.db.models import DecimalField, Q, Sum, Value
from django.utils import timezone
from django.db.models.functions import Coalesce
from core.models import AuditEvent, OperationalAlert
from catalog.models import Customer, Product
from sales.models import SalesOrder
from .models import (
    InventoryCount,
    InventoryCountLine,
    InventoryLocation,
    InventoryReservation,
    InventoryTransfer,
    InventoryHold,
    InventoryHoldLine,
    InventoryHoldRelease,
    InventoryHoldReleaseLine,
    SalesReturn,
    SalesReturnDisposition,
    StockMovement,
    StorageBin,
    WarehouseSuggestion,
)


def quantity_at(product_id, location_id):
    incoming = StockMovement.objects.filter(product_id=product_id, destination_location_id=location_id).aggregate(
        total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
    )["total"]
    outgoing = StockMovement.objects.filter(product_id=product_id, source_location_id=location_id).aggregate(
        total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
    )["total"]
    return incoming - outgoing


def quantity_at_bin(product_id, storage_bin_id):
    incoming = StockMovement.objects.filter(
        product_id=product_id, destination_bin_id=storage_bin_id,
    ).aggregate(
        total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
    )["total"]
    outgoing = StockMovement.objects.filter(
        product_id=product_id, source_bin_id=storage_bin_id,
    ).aggregate(
        total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
    )["total"]
    return incoming - outgoing


def reserved_quantity(product_id, location_id):
    return InventoryReservation.objects.filter(
        order_line__product_id=product_id,
        location_id=location_id,
        status=InventoryReservation.Status.ACTIVE,
    ).filter(
        Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now()),
    ).aggregate(
        total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
    )["total"]


def available_quantity(product_id, location_id):
    return quantity_at(product_id, location_id) - reserved_quantity(product_id, location_id)


def resolve_product_token(token):
    value = str(token or "").strip()
    if not value:
        raise ValidationError("请输入 SKU、货号或条码。")
    candidates = Product.objects.filter(active=True, no_stock=False).filter(
        Q(sku__iexact=value)
        | Q(source_reference__iexact=value)
        | Q(ean__iexact=value)
        | Q(attach_barcodes__icontains=value)
    )
    matches = []
    value_lower = value.lower()
    for product in candidates:
        exact_values = {product.sku.lower(), product.source_reference.lower(), product.ean.lower()}
        attach_values = {
            part.strip().lower()
            for part in re.split(r"[,;\s|]+", product.attach_barcodes or "")
            if part.strip()
        }
        if value_lower in exact_values or value_lower in attach_values:
            matches.append(product)
    if not matches:
        raise ValidationError("未找到可计库存的启用商品。")
    if len(matches) > 1:
        raise ValidationError("该条码对应多个商品，请使用完整内部 SKU。")
    return matches[0]


def ensure_locations_not_frozen(source_location, destination_location, *, product=None, source_bin=None, destination_bin=None):
    location_ids = [
        location.pk for location in [source_location, destination_location]
        if location and location.kind in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]
    ]
    frozen = InventoryCount.objects.filter(
        location_id__in=location_ids,
        status__in=[InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW],
    ).select_related("location", "zone", "storage_bin", "category")
    needs_python_product_scope = False
    if product is not None:
        frozen = frozen.filter(Q(category__isnull=True) | Q(category_id=product.category_id))
        if connection.features.supports_json_field_contains:
            frozen = frozen.filter(
                Q(target_product_ids=[]) | Q(target_product_ids__contains=[product.id])
            )
        else:
            # SQLite (used by the portable test suite) does not implement JSON
            # ``contains``. Apply the identical product-scope rule in Python
            # after all relational filters instead of weakening freeze checks.
            needs_python_product_scope = True
    bin_ids = [item.pk for item in (source_bin, destination_bin) if item]
    if bin_ids:
        zone_ids = [item.zone_id for item in (source_bin, destination_bin) if item]
        frozen = frozen.filter(
            Q(storage_bin_id__in=bin_ids)
            | Q(storage_bin__isnull=True, zone_id__in=zone_ids)
            | Q(storage_bin__isnull=True, zone__isnull=True)
        )
    if needs_python_product_scope:
        product_id = int(product.id)
        frozen = next((
            row for row in frozen
            if not row.target_product_ids
            or product_id in {int(value) for value in row.target_product_ids}
        ), None)
    else:
        frozen = frozen.first()
    if frozen:
        scope = frozen.storage_bin.code if frozen.storage_bin_id else frozen.zone.code if frozen.zone_id else frozen.location.code
        raise ValidationError(f"盘点范围 {scope} 正在执行盘点单 {frozen.number}，库存已冻结。")


@transaction.atomic
def create_movement(*, product, source_location, destination_location, quantity, reference,
                    movement_type=StockMovement.MovementType.TRANSFER, user=None,
                    lot_code="", received_date=None, expiry_date=None, notes="", allow_negative=False,
                    reversal_of=None, allow_frozen=False, source_bin=None, destination_bin=None):
    quantity = Decimal(str(quantity))
    if quantity <= 0:
        raise ValidationError("库存流水数量必须大于零。")
    if source_location.id == destination_location.id and (
        not source_bin or not destination_bin or source_bin.id == destination_bin.id
    ):
        raise ValidationError("同仓移动必须指定不同的来源仓位和目标仓位。")
    if not allow_frozen:
        ensure_locations_not_frozen(
            source_location, destination_location, product=product,
            source_bin=source_bin, destination_bin=destination_bin,
        )
    if source_location.kind == InventoryLocation.Kind.INTERNAL and not allow_negative:
        InventoryLocation.objects.select_for_update().get(pk=source_location.pk)
        on_hand = quantity_at_bin(product.id, source_bin.id) if source_bin else quantity_at(product.id, source_location.id)
        if on_hand < quantity:
            raise ValidationError(f"库存不足：现有 {on_hand}，需要 {quantity}。")
    movement = StockMovement(
        product=product,
        source_location=source_location,
        destination_location=destination_location,
        quantity=quantity,
        movement_type=movement_type,
        movement_date=timezone.now(),
        reference=reference,
        lot_code=lot_code,
        received_date=received_date,
        expiry_date=expiry_date,
        notes=notes,
        created_by=user,
        reversal_of=reversal_of,
        source_bin=source_bin,
        destination_bin=destination_bin,
    )
    movement.full_clean()
    movement.save()
    AuditEvent.objects.create(
        actor=user, action="inventory.movement.created", entity_type="StockMovement",
        entity_id=str(movement.id), after={
            "reference": reference,
            "quantity": str(quantity),
            "type": movement_type,
            "reversal_of": reversal_of.pk if reversal_of else None,
        },
    )
    return movement


def inventory_count_scope_rows(*, location, zone=None, storage_bin=None, category=None, target_product_ids=None):
    """Return the non-zero product/bin balances that would become count lines."""
    eligible = Q(product__active=True, product__no_stock=False)
    if category:
        eligible &= Q(product__category_id=category.pk)
    target_ids = {int(value) for value in target_product_ids or []} or None
    balances = {}

    if storage_bin:
        incoming = StockMovement.objects.filter(
            eligible, destination_location=location, destination_bin=storage_bin,
        ).values("product_id").annotate(total=Sum("quantity"))
        outgoing = StockMovement.objects.filter(
            eligible, source_location=location, source_bin=storage_bin,
        ).values("product_id").annotate(total=Sum("quantity"))
        for row in incoming:
            balances[(row["product_id"], storage_bin.pk)] = row["total"] or Decimal("0")
        for row in outgoing:
            key = (row["product_id"], storage_bin.pk)
            balances[key] = balances.get(key, Decimal("0")) - (row["total"] or Decimal("0"))
    elif zone:
        incoming = StockMovement.objects.filter(
            eligible, destination_location=location, destination_bin__zone=zone,
        ).exclude(destination_bin__isnull=True).values("product_id", "destination_bin_id").annotate(total=Sum("quantity"))
        outgoing = StockMovement.objects.filter(
            eligible, source_location=location, source_bin__zone=zone,
        ).exclude(source_bin__isnull=True).values("product_id", "source_bin_id").annotate(total=Sum("quantity"))
        for row in incoming:
            balances[(row["product_id"], row["destination_bin_id"])] = row["total"] or Decimal("0")
        for row in outgoing:
            key = (row["product_id"], row["source_bin_id"])
            balances[key] = balances.get(key, Decimal("0")) - (row["total"] or Decimal("0"))
    else:
        incoming = StockMovement.objects.filter(
            eligible, destination_location=location,
        ).values("product_id").annotate(total=Sum("quantity"))
        outgoing = StockMovement.objects.filter(
            eligible, source_location=location,
        ).values("product_id").annotate(total=Sum("quantity"))
        for row in incoming:
            balances[(row["product_id"], None)] = row["total"] or Decimal("0")
        for row in outgoing:
            key = (row["product_id"], None)
            balances[key] = balances.get(key, Decimal("0")) - (row["total"] or Decimal("0"))

    return [
        (product_id, bin_id, expected)
        for (product_id, bin_id), expected in sorted(balances.items(), key=lambda item: (item[0][0], item[0][1] or 0))
        if expected != 0 and (target_ids is None or product_id in target_ids)
    ]


def preview_inventory_count_scope(*, location, zone=None, storage_bin=None, category=None, target_product_ids=None, workload_limit=100):
    rows = inventory_count_scope_rows(
        location=location, zone=zone, storage_bin=storage_bin, category=category,
        target_product_ids=target_product_ids,
    )
    products = Product.objects.in_bulk({row[0] for row in rows[:8]})
    bins = StorageBin.objects.in_bulk({row[1] for row in rows[:8] if row[1]})
    return {
        "line_count": len(rows),
        "within_limit": len(rows) <= int(workload_limit),
        "workload_limit": int(workload_limit),
        "sample": [
            {
                "product_id": product_id,
                "sku": products[product_id].sku,
                "reference": products[product_id].source_reference,
                "name": products[product_id].name_zh or products[product_id].name_it or products[product_id].name_en,
                "bin_code": bins[bin_id].code if bin_id and bin_id in bins else "",
                "expected_quantity": str(expected),
            }
            for product_id, bin_id, expected in rows[:8]
        ],
    }


@transaction.atomic
def start_inventory_count(*, inventory_count, user=None):
    count = InventoryCount.objects.select_for_update(of=("self",)).select_related(
        "location", "zone", "storage_bin__zone", "category"
    ).get(pk=inventory_count.pk)
    if count.status != InventoryCount.Status.DRAFT:
        raise ValidationError("只有草稿盘点单可以开始。")
    if count.location.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
        raise ValidationError("盘点单只能用于内部仓库或冻结隔离库位。")

    def overlaps(other):
        if not count.zone_id and not count.storage_bin_id:
            return True
        if not other.zone_id and not other.storage_bin_id:
            return True
        if count.storage_bin_id and other.storage_bin_id:
            return count.storage_bin_id == other.storage_bin_id
        if count.storage_bin_id:
            return count.storage_bin.zone_id == other.zone_id
        if other.storage_bin_id:
            return other.storage_bin.zone_id == count.zone_id
        return count.zone_id == other.zone_id

    active_counts = InventoryCount.objects.filter(
        location=count.location,
        status__in=[InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW],
    ).exclude(pk=count.pk).select_related("zone", "storage_bin__zone")
    if any(overlaps(other) for other in active_counts):
        raise ValidationError("该仓库的相交盘点范围已有正在执行的盘点单。")

    scope_rows = inventory_count_scope_rows(
        location=count.location, zone=count.zone, storage_bin=count.storage_bin, category=count.category,
        target_product_ids=count.target_product_ids,
    )
    if not scope_rows:
        raise ValidationError("当前盘点范围没有非零库存商品，不能启动空盘点任务。请调整仓区、库位、分类或商品范围。")
    lines = [
        InventoryCountLine(
            inventory_count=count, product_id=product_id, expected_quantity=expected, storage_bin_id=bin_id,
        )
        for product_id, bin_id, expected in scope_rows
    ]
    if len(lines) > count.workload_limit:
        raise ValidationError(
            f"盘点范围包含 {len(lines)} 条明细，超过单任务上限 {count.workload_limit}；请缩小仓区、库位或分类范围。"
        )
    InventoryCountLine.objects.bulk_create(lines)
    now = timezone.now()
    count.status = InventoryCount.Status.COUNTING
    count.snapshot_at = now
    count.started_at = now
    count.save(update_fields=["status", "snapshot_at", "started_at", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.count.started", entity_type="InventoryCount",
        entity_id=str(count.pk), after={
            "number": count.number, "location": count.location.code,
            "zone": count.zone.code if count.zone_id else "",
            "storage_bin": count.storage_bin.code if count.storage_bin_id else "",
            "lines": len(lines),
        },
    )
    return count


@transaction.atomic
def complete_warehouse_suggestion(*, suggestion, user=None):
    item = WarehouseSuggestion.objects.select_for_update(of=("self",)).select_related(
        "product", "source_bin__zone__location", "destination_bin__zone__location"
    ).get(pk=suggestion.pk)
    if item.status != WarehouseSuggestion.Status.ACCEPTED:
        raise ValidationError("只有已接受的仓库建议可以执行。")
    if item.executed_movement_id:
        raise ValidationError("该仓库建议已经执行。")
    if item.quantity <= 0:
        raise ValidationError("执行数量必须大于零。")
    if not item.source_bin_id or not item.destination_bin_id:
        raise ValidationError("执行上架或移库必须指定来源仓位和目标仓位。")
    source_location = item.source_bin.zone.location
    destination_location = item.destination_bin.zone.location
    if source_location_id := getattr(source_location, "pk", None):
        if source_location_id != destination_location.pk:
            raise ValidationError("仓库建议不得替代跨仓调拨审批；来源和目标必须属于同一实体仓库。")
    if not item.source_bin.active or not item.destination_bin.active:
        raise ValidationError("停用库位不能执行仓库任务。")
    if item.destination_bin.category_hint:
        product_category = item.product.category.name_zh if item.product.category_id else item.product.category_name
        if item.destination_bin.category_hint.strip().lower() not in (product_category or "").strip().lower():
            raise ValidationError("目标库位的品类限制与商品不匹配。")
    if item.destination_bin.capacity_quantity is not None:
        destination_balance = quantity_at_bin(item.product_id, item.destination_bin_id)
        if destination_balance + item.quantity > item.destination_bin.capacity_quantity:
            raise ValidationError("目标库位容量不足。")
    movement = create_movement(
        product=item.product,
        source_location=source_location,
        destination_location=destination_location,
        source_bin=item.source_bin,
        destination_bin=item.destination_bin,
        quantity=item.quantity,
        reference=item.source_reference or f"WS-{item.pk}",
        movement_type=StockMovement.MovementType.TRANSFER,
        user=user,
        notes=f"仓库建议执行：{item.get_suggestion_type_display()}；{item.reason}".strip("；"),
    )
    item.status = WarehouseSuggestion.Status.COMPLETED
    item.completed_by = user
    item.completed_at = timezone.now()
    item.executed_movement = movement
    item.save(update_fields=[
        "status", "completed_by", "completed_at", "executed_movement", "updated_at",
    ])
    AuditEvent.objects.create(
        actor=user, action="inventory.warehouse_suggestion.completed",
        entity_type="WarehouseSuggestion", entity_id=str(item.pk),
        after={"movement": movement.pk, "reference": movement.reference},
    )
    return item


@transaction.atomic
def add_inventory_count_product(*, inventory_count, sku, storage_bin=None, user=None):
    count = InventoryCount.objects.select_for_update(of=("self",)).select_related(
        "location", "zone", "storage_bin__zone", "category"
    ).get(pk=inventory_count.pk)
    if count.status != InventoryCount.Status.COUNTING:
        raise ValidationError("只有盘点中的单据可以增加遗漏商品。")
    try:
        product = Product.objects.get(sku__iexact=str(sku or "").strip())
    except Product.DoesNotExist:
        raise ValidationError("未找到该 SKU。")
    if not product.active:
        raise ValidationError("停用商品不能加入盘点。")
    if product.no_stock:
        raise ValidationError("不计库存商品不能加入盘点。")
    if count.category_id and product.category_id != count.category_id:
        raise ValidationError("该商品不属于本盘点单限定分类。")
    target_bin = storage_bin or count.storage_bin
    if target_bin and target_bin.zone.location_id != count.location_id:
        raise ValidationError("所选库位不属于盘点仓库。")
    if count.storage_bin_id and target_bin.pk != count.storage_bin_id:
        raise ValidationError("该盘点单只能增加指定库位的商品。")
    if count.zone_id:
        if not target_bin:
            raise ValidationError("仓区盘点增加遗漏商品时必须指定具体库位。")
        if target_bin.zone_id != count.zone_id:
            raise ValidationError("所选库位不属于盘点仓区。")
    if count.lines.filter(product=product, storage_bin=target_bin).exists():
        raise ValidationError("该商品已经在对应盘点库位清单中。")
    line = InventoryCountLine.objects.create(
        inventory_count=count,
        product=product,
        expected_quantity=(
            quantity_at_bin(product.pk, target_bin.pk)
            if target_bin else quantity_at(product.pk, count.location_id)
        ),
        storage_bin=target_bin,
    )
    AuditEvent.objects.create(
        actor=user, action="inventory.count.line_added", entity_type="InventoryCount",
        entity_id=str(count.pk), after={"sku": product.sku},
    )
    return line


@transaction.atomic
def save_inventory_count_lines(*, inventory_count, updates, user=None):
    count = InventoryCount.objects.select_for_update().get(pk=inventory_count.pk)
    if count.status not in [InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW]:
        raise ValidationError("当前盘点单不能修改明细。")
    line_map = {
        line.pk: line for line in InventoryCountLine.objects.select_for_update().filter(inventory_count=count)
    }
    for item in updates:
        line = line_map.get(item["id"])
        if not line:
            raise ValidationError("盘点明细不存在或不属于当前盘点单。")
        if count.status == InventoryCount.Status.COUNTING:
            if count.recount_required:
                value = item.get("recount_quantity", item.get("counted_quantity"))
                if value is not None:
                    quantity = Decimal(str(value))
                    if quantity < 0:
                        raise ValidationError("复盘数量不能小于零。")
                    line.recount_quantity = quantity
                if "recount_reason" in item:
                    line.recount_reason = str(item["recount_reason"] or "").strip()
            elif "counted_quantity" in item:
                quantity = Decimal(str(item["counted_quantity"]))
                if quantity < 0:
                    raise ValidationError("实盘数量不能小于零。")
                line.counted_quantity = quantity
        if "variance_reason" in item:
            line.variance_reason = str(item["variance_reason"] or "").strip()
        line.save(update_fields=["counted_quantity", "recount_quantity", "recount_reason", "variance_reason"])
    AuditEvent.objects.create(
        actor=user, action="inventory.count.lines_saved", entity_type="InventoryCount",
        entity_id=str(count.pk), after={"updated_lines": len(updates), "status": count.status},
    )
    return count


@transaction.atomic
def submit_inventory_count(*, inventory_count, user=None):
    count = InventoryCount.objects.select_for_update().get(pk=inventory_count.pk)
    if count.status != InventoryCount.Status.COUNTING:
        raise ValidationError("只有盘点中的单据可以提交审核。")
    if not count.lines.exists():
        raise ValidationError("盘点单没有明细。")
    if count.recount_required:
        if count.lines.filter(recount_quantity__isnull=True).exists():
            raise ValidationError("仍有差异商品尚未完成二次复盘。")
    elif count.lines.filter(counted_quantity__isnull=True).exists():
        raise ValidationError("仍有商品尚未录入实盘数量。")
    if count.blind_count and not count.recount_required:
        variances = [line for line in count.lines.all() if line.difference]
        if variances:
            count.recount_required = True
            count.first_count_completed_at = timezone.now()
            count.save(update_fields=["recount_required", "first_count_completed_at", "updated_at"])
            AuditEvent.objects.create(
                actor=user, action="inventory.count.recount_required", entity_type="InventoryCount",
                entity_id=str(count.pk), after={"variance_lines": len(variances)},
            )
            return count
    count.status = InventoryCount.Status.REVIEW
    count.submitted_at = timezone.now()
    count.submitted_by = user
    count.save(update_fields=["status", "submitted_at", "submitted_by", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.count.submitted", entity_type="InventoryCount",
        entity_id=str(count.pk), after={"status": count.status},
    )
    return count


@transaction.atomic
def post_inventory_count(*, inventory_count, user=None):
    count = InventoryCount.objects.select_for_update(of=("self",)).select_related("location").get(pk=inventory_count.pk)
    if count.status != InventoryCount.Status.REVIEW:
        raise ValidationError("只有待审核盘点单可以批准入账。")
    lines = list(count.lines.select_for_update(of=("self",)).select_related("product"))
    missing_reasons = [line.product.sku for line in lines if line.difference and not line.variance_reason.strip()]
    if missing_reasons:
        raise ValidationError("差异商品必须填写原因：" + "、".join(missing_reasons[:10]))
    stale = [
        line.product.sku for line in lines
        if (
            quantity_at_bin(line.product_id, line.storage_bin_id)
            if line.storage_bin_id else quantity_at(line.product_id, count.location_id)
        ) != line.expected_quantity
    ]
    if stale:
        raise ValidationError("盘点期间账面库存发生变化，请取消后重新盘点：" + "、".join(stale[:10]))
    adjustment_location, _ = InventoryLocation.objects.get_or_create(
        code="INVENTORY-ADJUSTMENT",
        defaults={"name": "盘点调整虚拟库位", "kind": InventoryLocation.Kind.ADJUSTMENT},
    )
    posted = 0
    for line in lines:
        difference = line.difference
        if not difference:
            continue
        if count.location.kind == InventoryLocation.Kind.QUARANTINE:
            movements = _post_quarantine_count_variance(
                count=count,
                line=line,
                difference=difference,
                adjustment_location=adjustment_location,
                user=user,
            )
            line.posted_movement = movements[0]
            line.save(update_fields=["posted_movement"])
            posted += len(movements)
            continue
        source = adjustment_location if difference > 0 else count.location
        destination = count.location if difference > 0 else adjustment_location
        movement = create_movement(
            product=line.product,
            source_location=source,
            destination_location=destination,
            source_bin=line.storage_bin if difference < 0 else None,
            destination_bin=line.storage_bin if difference > 0 else None,
            quantity=abs(difference),
            reference=f"COUNT-{count.number}-{line.pk}",
            movement_type=StockMovement.MovementType.ADJUSTMENT,
            user=user,
            notes=f"盘点差异：{line.variance_reason}",
            allow_frozen=True,
        )
        line.posted_movement = movement
        line.save(update_fields=["posted_movement"])
        posted += 1
    count.status = InventoryCount.Status.POSTED
    count.posted_at = timezone.now()
    count.approved_by = user
    count.save(update_fields=["status", "posted_at", "approved_by", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.count.posted", entity_type="InventoryCount",
        entity_id=str(count.pk), after={"status": count.status, "movements": posted},
    )
    return count


def _post_quarantine_count_variance(*, count, line, difference, adjustment_location, user):
    """Post quarantine count variances without leaving hold quantities out of sync."""
    movements = []
    if difference > 0:
        movement = create_movement(
            product=line.product,
            source_location=adjustment_location,
            destination_location=count.location,
            quantity=difference,
            reference=f"COUNT-{count.number}-{line.pk}",
            movement_type=StockMovement.MovementType.ADJUSTMENT,
            user=user,
            notes=f"冻结区盘盈：{line.variance_reason}",
            allow_frozen=True,
        )
        hold = InventoryHold.objects.create(
            number=f"FH-COUNT-{count.pk}-{line.pk}",
            source_location=adjustment_location,
            quarantine_location=count.location,
            status=InventoryHold.Status.ACTIVE,
            reason_code=InventoryHold.ReasonCode.COUNT_VARIANCE,
            reason=line.variance_reason,
            severity=InventoryHold.Severity.HIGH,
            source_type="inventory_count",
            source_reference=count.number,
            notes="冻结区盘盈自动建立异常冻结，需复核后再处置。",
            activated_at=timezone.now(),
            created_by=user,
            activated_by=user,
        )
        InventoryHoldLine.objects.create(
            hold=hold,
            product=line.product,
            quantity=difference,
            freeze_movement=movement,
        )
        AuditEvent.objects.create(
            actor=user,
            action="inventory.count.quarantine_surplus_held",
            entity_type="InventoryCount",
            entity_id=str(count.pk),
            after={"hold": hold.number, "product": line.product.sku, "quantity": str(difference)},
        )
        return [movement]

    shortage = abs(difference)
    hold_lines = list(
        InventoryHoldLine.objects.select_for_update()
        .select_related("hold", "product")
        .filter(
            product=line.product,
            hold__quarantine_location=count.location,
            hold__status__in=[InventoryHold.Status.ACTIVE, InventoryHold.Status.PARTIALLY_RELEASED],
        )
        .order_by("hold__activated_at", "hold_id", "pk")
    )
    remaining = shortage
    for hold_line in hold_lines:
        if remaining <= 0:
            break
        allocated = min(remaining, hold_line.remaining_quantity)
        if allocated <= 0:
            continue
        release_number = f"CR-{count.pk}-{line.pk}-{hold_line.pk}"
        release_inventory_hold(
            inventory_hold=hold_line.hold,
            data={
                "number": release_number,
                "disposition": InventoryHoldRelease.Disposition.OTHER,
                "destination_location": adjustment_location,
                "notes": f"冻结区盘点短少：{line.variance_reason}",
                "lines": [{"hold_line": hold_line.pk, "quantity": allocated}],
            },
            user=user,
            allow_frozen=True,
        )
        release = InventoryHoldRelease.objects.get(number=release_number)
        movements.extend(item.movement for item in release.lines.select_related("movement"))
        remaining -= allocated
    if remaining > 0:
        movements.append(create_movement(
            product=line.product,
            source_location=count.location,
            destination_location=adjustment_location,
            quantity=remaining,
            reference=f"COUNT-{count.number}-{line.pk}-UNLINKED",
            movement_type=StockMovement.MovementType.ADJUSTMENT,
            user=user,
            notes=f"冻结区盘点短少（无对应冻结单）：{line.variance_reason}",
            allow_frozen=True,
        ))
    AuditEvent.objects.create(
        actor=user,
        action="inventory.count.quarantine_shortage_posted",
        entity_type="InventoryCount",
        entity_id=str(count.pk),
        after={"product": line.product.sku, "quantity": str(shortage), "movements": len(movements)},
    )
    return movements


@transaction.atomic
def cancel_inventory_count(*, inventory_count, reason, user=None):
    count = InventoryCount.objects.select_for_update().get(pk=inventory_count.pk)
    if count.status in [InventoryCount.Status.POSTED, InventoryCount.Status.CANCELLED]:
        raise ValidationError("已入账或已取消的盘点单不能取消。")
    reason = str(reason or "").strip()
    if len(reason) < 3:
        raise ValidationError("取消原因至少需要 3 个字符。")
    count.status = InventoryCount.Status.CANCELLED
    count.cancelled_at = timezone.now()
    count.cancelled_by = user
    count.notes = f"{count.notes}\n取消原因：{reason}".strip()
    count.save(update_fields=["status", "cancelled_at", "cancelled_by", "notes", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.count.cancelled", entity_type="InventoryCount",
        entity_id=str(count.pk), after={"status": count.status, "reason": reason},
    )
    return count


@transaction.atomic
def reverse_movement(*, movement, reason, user=None, allow_negative=False):
    reason = str(reason or "").strip()
    if len(reason) < 3:
        raise ValidationError("冲销原因至少需要 3 个字符。")
    original = StockMovement.objects.select_for_update(of=("self",)).select_related(
        "product", "source_location", "destination_location"
    ).get(pk=movement.pk)
    if original.reversal_of_id:
        raise ValidationError("冲销流水不能再次冲销。")
    if StockMovement.objects.filter(reversal_of=original).exists():
        raise ValidationError("该库存流水已经冲销。")
    reference = f"REV-{original.pk}-{timezone.now():%Y%m%d%H%M%S%f}"
    reversal = create_movement(
        product=original.product,
        source_location=original.destination_location,
        destination_location=original.source_location,
        quantity=original.quantity,
        reference=reference,
        movement_type=StockMovement.MovementType.ADJUSTMENT,
        user=user,
        lot_code=original.lot_code,
        received_date=original.received_date,
        notes=f"冲销流水 {original.reference}；原因：{reason}",
        reversal_of=original,
        allow_negative=allow_negative,
    )
    AuditEvent.objects.create(
        actor=user,
        action="inventory.movement.reversed",
        entity_type="StockMovement",
        entity_id=str(original.pk),
        before={"reference": original.reference, "quantity": str(original.quantity)},
        after={"reversal_id": reversal.pk, "reason": reason},
    )
    return reversal


def _validate_physical_transfer_location(location, label):
    if not location.active:
        raise ValidationError(f"{label}库位已停用。")
    if location.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
        raise ValidationError(f"{label}库位必须是内部仓库或隔离库位。")


def _validate_transfer_stock(lines, source_location):
    requested = {}
    products = {}
    for line in lines:
        requested[line.product_id] = requested.get(line.product_id, Decimal("0")) + line.quantity
        products[line.product_id] = line.product
    for product_id, quantity in requested.items():
        stock = (
            available_quantity(product_id, source_location.pk)
            if source_location.kind == InventoryLocation.Kind.INTERNAL
            else quantity_at(product_id, source_location.pk)
        )
        if stock < quantity:
            raise ValidationError(f"商品 {products[product_id].sku} 可调拨库存不足：现有 {stock}，需要 {quantity}。")


@transaction.atomic
def confirm_inventory_transfer(*, inventory_transfer, user=None):
    transfer = InventoryTransfer.objects.select_for_update(of=("self",)).select_related(
        "source_location", "destination_location"
    ).get(pk=inventory_transfer.pk)
    if transfer.status != InventoryTransfer.Status.DRAFT:
        raise ValidationError("只有草稿调拨单可以确认。")
    _validate_physical_transfer_location(transfer.source_location, "来源")
    _validate_physical_transfer_location(transfer.destination_location, "目标")
    if transfer.source_location_id == transfer.destination_location_id:
        raise ValidationError("来源库位与目标库位不能相同。")
    lines = list(transfer.lines.select_for_update(of=("self",)).select_related("product"))
    if not lines:
        raise ValidationError("调拨单没有明细。")
    for line in lines:
        line.full_clean()
        if not line.product.active or line.product.no_stock:
            raise ValidationError(f"商品 {line.product.sku} 已停用或不计库存。")
    _validate_transfer_stock(lines, transfer.source_location)
    transfer.status = InventoryTransfer.Status.CONFIRMED
    transfer.confirmed_at = timezone.now()
    transfer.confirmed_by = user
    transfer.save(update_fields=["status", "confirmed_at", "confirmed_by", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.transfer.confirmed", entity_type="InventoryTransfer",
        entity_id=str(transfer.pk), after={"number": transfer.number, "lines": len(lines)},
    )
    return transfer


@transaction.atomic
def complete_inventory_transfer(*, inventory_transfer, user=None):
    transfer = InventoryTransfer.objects.select_for_update(of=("self",)).select_related(
        "source_location", "destination_location"
    ).get(pk=inventory_transfer.pk)
    if transfer.status == InventoryTransfer.Status.COMPLETED:
        return transfer
    if transfer.status != InventoryTransfer.Status.CONFIRMED:
        raise ValidationError("只有已确认调拨单可以完成。")
    lines = list(transfer.lines.select_for_update(of=("self",)).select_related("product", "movement"))
    _validate_transfer_stock([line for line in lines if not line.movement_id], transfer.source_location)
    for line in lines:
        if line.movement_id:
            continue
        movement = create_movement(
            product=line.product,
            source_location=transfer.source_location,
            destination_location=transfer.destination_location,
            quantity=line.quantity,
            reference=f"TRANSFER-{transfer.number}-{line.pk}",
            movement_type=StockMovement.MovementType.TRANSFER,
            user=user,
            lot_code=line.lot_code,
            notes=transfer.notes,
            allow_negative=True,
        )
        line.movement = movement
        line.save(update_fields=["movement"])
    transfer.status = InventoryTransfer.Status.COMPLETED
    transfer.completed_at = timezone.now()
    transfer.completed_by = user
    transfer.save(update_fields=["status", "completed_at", "completed_by", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.transfer.completed", entity_type="InventoryTransfer",
        entity_id=str(transfer.pk), after={"number": transfer.number, "movements": len(lines)},
    )
    return transfer


@transaction.atomic
def cancel_inventory_transfer(*, inventory_transfer, reason, user=None):
    transfer = InventoryTransfer.objects.select_for_update().get(pk=inventory_transfer.pk)
    if transfer.status in [InventoryTransfer.Status.COMPLETED, InventoryTransfer.Status.CANCELLED]:
        raise ValidationError("已完成或已取消的调拨单不能取消。")
    reason = str(reason or "").strip()
    if len(reason) < 3:
        raise ValidationError("取消原因至少需要 3 个字符。")
    transfer.status = InventoryTransfer.Status.CANCELLED
    transfer.cancelled_at = timezone.now()
    transfer.cancelled_by = user
    transfer.notes = f"{transfer.notes}\n取消原因：{reason}".strip()
    transfer.save(update_fields=["status", "cancelled_at", "cancelled_by", "notes", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.transfer.cancelled", entity_type="InventoryTransfer",
        entity_id=str(transfer.pk), after={"number": transfer.number, "reason": reason},
    )
    return transfer


@transaction.atomic
def activate_inventory_hold(*, inventory_hold, user=None):
    hold = InventoryHold.objects.select_for_update(of=("self",)).select_related("source_location", "quarantine_location").get(pk=inventory_hold.pk)
    if hold.status == InventoryHold.Status.ACTIVE:
        return hold
    if hold.status != InventoryHold.Status.DRAFT:
        raise ValidationError("只有草稿冻结单可以生效。")
    hold.full_clean()
    if not hold.source_location.active or not hold.quarantine_location.active:
        raise ValidationError("冻结来源仓或隔离库位已停用。")
    lines = list(hold.lines.select_for_update(of=("self",)).select_related("product", "freeze_movement"))
    if not lines:
        raise ValidationError("冻结单没有商品明细。")
    requested = {}
    for line in lines:
        line.full_clean()
        if line.freeze_movement_id:
            continue
        requested[line.product_id] = requested.get(line.product_id, Decimal("0")) + line.quantity
    for product_id, quantity in requested.items():
        available = available_quantity(product_id, hold.source_location_id)
        if available < quantity:
            sku = next(line.product.sku for line in lines if line.product_id == product_id)
            raise ValidationError(f"商品 {sku} 可冻结库存不足：可用 {available}，申请 {quantity}。")
    for line in lines:
        if line.freeze_movement_id:
            continue
        line.freeze_movement = create_movement(
            product=line.product, source_location=hold.source_location, destination_location=hold.quarantine_location,
            quantity=line.quantity, reference=f"HOLD-{hold.number}-{line.pk}", movement_type=StockMovement.MovementType.TRANSFER,
            user=user, lot_code=line.lot_code, notes=f"库存冻结：{hold.get_reason_code_display()}；{hold.reason}",
        )
        line.save(update_fields=["freeze_movement"])
    hold.status = InventoryHold.Status.ACTIVE
    hold.activated_at = timezone.now()
    hold.activated_by = user
    hold.save(update_fields=["status", "activated_at", "activated_by", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.hold.activated", entity_type="InventoryHold", entity_id=str(hold.pk), after={"number": hold.number, "lines": len(lines)})
    return hold


@transaction.atomic
def release_inventory_hold(*, inventory_hold, data, user=None, allow_frozen=False):
    hold = InventoryHold.objects.select_for_update(of=("self",)).select_related("quarantine_location").get(pk=inventory_hold.pk)
    if hold.status not in [InventoryHold.Status.ACTIVE, InventoryHold.Status.PARTIALLY_RELEASED]:
        raise ValidationError("只有冻结中或部分解冻的单据可以解冻。")
    destination = data["destination_location"]
    disposition = data["disposition"]
    if disposition == InventoryHoldRelease.Disposition.AVAILABLE and destination.kind != InventoryLocation.Kind.INTERNAL:
        raise ValidationError("恢复可销售库存时目标必须是内部仓库。")
    if disposition in [InventoryHoldRelease.Disposition.REPACKAGE, InventoryHoldRelease.Disposition.REPAIR] and destination.kind != InventoryLocation.Kind.QUARANTINE:
        raise ValidationError("重新包装或维修必须转入隔离处理区。")
    if disposition == InventoryHoldRelease.Disposition.SCRAP and destination.kind != InventoryLocation.Kind.ADJUSTMENT:
        raise ValidationError("报废必须转入调整库位。")
    if disposition == InventoryHoldRelease.Disposition.RETURN_SUPPLIER and destination.kind != InventoryLocation.Kind.SUPPLIER:
        raise ValidationError("退供应商必须转入供应商库位。")
    input_lines = {item["hold_line"]: item["quantity"] for item in data["lines"]}
    lines = list(hold.lines.select_for_update(of=("self",)).select_related("product").filter(pk__in=input_lines))
    if len(lines) != len(input_lines):
        raise ValidationError("解冻明细包含不属于该冻结单的商品。")
    for line in lines:
        if input_lines[line.pk] > line.remaining_quantity:
            raise ValidationError(f"商品 {line.product.sku} 解冻数量超过剩余冻结数量 {line.remaining_quantity}。")
    release = InventoryHoldRelease.objects.create(
        number=data["number"], hold=hold, disposition=disposition, destination_location=destination,
        notes=data.get("notes", ""), completed_at=timezone.now(), completed_by=user,
    )
    for line in lines:
        quantity = input_lines[line.pk]
        movement = create_movement(
            product=line.product, source_location=hold.quarantine_location, destination_location=destination,
            quantity=quantity, reference=f"RELEASE-{release.number}-{line.pk}", movement_type=StockMovement.MovementType.TRANSFER,
            user=user, lot_code=line.lot_code, notes=f"库存解冻：{release.get_disposition_display()}；{release.notes}",
            allow_frozen=allow_frozen,
        )
        InventoryHoldReleaseLine.objects.create(release=release, hold_line=line, quantity=quantity, movement=movement)
        line.released_quantity += quantity
        line.save(update_fields=["released_quantity"])
    remaining = hold.lines.aggregate(total=Sum("quantity") - Sum("released_quantity"))["total"] or Decimal("0")
    if remaining <= 0:
        hold.status = InventoryHold.Status.CLOSED
        hold.closed_at = timezone.now()
        hold.closed_by = user
        hold.save(update_fields=["status", "closed_at", "closed_by", "updated_at"])
    else:
        hold.status = InventoryHold.Status.PARTIALLY_RELEASED
        hold.save(update_fields=["status", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.hold.released", entity_type="InventoryHold", entity_id=str(hold.pk), after={"release": release.number, "disposition": disposition, "remaining": str(remaining)})
    return hold


@transaction.atomic
def cancel_inventory_hold(*, inventory_hold, reason, user=None):
    hold = InventoryHold.objects.select_for_update().get(pk=inventory_hold.pk)
    if hold.status != InventoryHold.Status.DRAFT:
        raise ValidationError("只有草稿冻结单可以取消。")
    reason = str(reason or "").strip()
    if len(reason) < 3:
        raise ValidationError("取消原因至少需要 3 个字符。")
    hold.status = InventoryHold.Status.CANCELLED
    hold.cancelled_at = timezone.now()
    hold.cancelled_by = user
    hold.notes = f"{hold.notes}\n取消原因：{reason}".strip()
    hold.save(update_fields=["status", "cancelled_at", "cancelled_by", "notes", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.hold.cancelled", entity_type="InventoryHold", entity_id=str(hold.pk), after={"number": hold.number, "reason": reason})
    return hold


@transaction.atomic
def approve_sales_return(*, sales_return, user=None):
    item = SalesReturn.objects.select_for_update(of=("self",)).select_related("customer", "sales_order", "destination_location").get(
        pk=sales_return.pk
    )
    if item.status != SalesReturn.Status.DRAFT:
        raise ValidationError("只有草稿退货单可以批准。")
    item.full_clean()
    if item.return_mode == SalesReturn.ReturnMode.RETURN_AND_REFUND and not item.destination_location.active:
        raise ValidationError("退货目标仓库已停用。")
    lines = list(item.lines.select_for_update(of=("self",)).select_related("product"))
    if not lines:
        raise ValidationError("退货单没有明细。")
    for line in lines:
        line.full_clean()
        if item.return_mode == SalesReturn.ReturnMode.RETURN_AND_REFUND and (not line.product.active or line.product.no_stock):
            raise ValidationError(f"商品 {line.product.sku} 已停用或不计库存。")
    item.status = (
        SalesReturn.Status.INSPECTED
        if item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY
        else SalesReturn.Status.APPROVED
    )
    item.approved_at = timezone.now()
    item.approved_by = user
    update_fields = ["status", "approved_at", "approved_by", "updated_at"]
    if item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY:
        item.inspected_at = item.approved_at
        item.inspected_by = user
        update_fields.extend(["inspected_at", "inspected_by"])
    item.save(update_fields=update_fields)
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.approved", entity_type="SalesReturn",
        entity_id=str(item.pk), after={
            "number": item.number, "lines": len(lines), "return_mode": item.return_mode,
            "inventory_skipped": item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY,
        },
    )
    return item


@transaction.atomic
def dispatch_sales_return(*, sales_return, user=None):
    item = SalesReturn.objects.select_for_update().get(pk=sales_return.pk)
    if item.status == SalesReturn.Status.IN_TRANSIT:
        return item
    if item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY:
        raise ValidationError("退款不退货不需要退货在途流程。")
    if item.status != SalesReturn.Status.APPROVED:
        raise ValidationError("只有已批准退货单可以标记退货在途。")
    if not item.return_carrier.strip() or not item.return_tracking_number.strip():
        raise ValidationError("退货在途前必须填写退货物流公司和物流单号。")
    item.status = SalesReturn.Status.IN_TRANSIT
    item.save(update_fields=["status", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.sales_return.in_transit", entity_type="SalesReturn", entity_id=str(item.pk), after={"number": item.number})
    return item


@transaction.atomic
def receive_sales_return(*, sales_return, user=None):
    item = SalesReturn.objects.select_for_update(of=("self",)).select_related("destination_location").get(pk=sales_return.pk)
    if item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY:
        raise ValidationError("退款不退货不得收货或产生库存流水。")
    if item.status in [SalesReturn.Status.RECEIVED, SalesReturn.Status.INSPECTED, SalesReturn.Status.COMPLETED]:
        return item
    if item.status not in [SalesReturn.Status.APPROVED, SalesReturn.Status.IN_TRANSIT]:
        raise ValidationError("只有已批准或退货在途的单据可以收货。")
    lines = list(item.lines.select_for_update(of=("self",)).select_related("product", "received_movement"))
    customer_location, _ = InventoryLocation.objects.get_or_create(
        code="CUSTOMER-RETURNS",
        defaults={"name": "客户退货虚拟库位", "kind": InventoryLocation.Kind.CUSTOMER},
    )
    inspection_location, _ = InventoryLocation.objects.get_or_create(
        code="RETURN-INSPECTION",
        defaults={"name": "销售退货待检隔离区", "kind": InventoryLocation.Kind.QUARANTINE},
    )
    movement_count = 0
    for line in lines:
        if not line.received_movement_id:
            line.received_movement = create_movement(
                product=line.product, source_location=customer_location, destination_location=inspection_location,
                quantity=line.quantity, reference=f"RETURN-{item.number}-{line.pk}-RECEIVED",
                movement_type=StockMovement.MovementType.RETURN, user=user,
                lot_code=line.lot_code, notes=f"销售退货待检：{item.reason}",
            )
            movement_count += 1
        line.save(update_fields=["received_movement"])
    item.status = SalesReturn.Status.RECEIVED
    item.received_at = timezone.now()
    item.received_by = user
    item.save(update_fields=["status", "received_at", "received_by", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.received", entity_type="SalesReturn",
        entity_id=str(item.pk), after={"number": item.number, "movements": movement_count},
    )
    return item


@transaction.atomic
def create_automatic_inventory_hold(*, product, source_location, quarantine_location, quantity, reason_code, reason, source_type, source_reference, user=None, lot_code=""):
    if reason_code not in {InventoryHold.ReasonCode.QUALITY, InventoryHold.ReasonCode.COMPLIANCE, InventoryHold.ReasonCode.BATCH_RECALL, InventoryHold.ReasonCode.WAREHOUSE_RISK}:
        raise ValidationError("自动冻结仅支持质量、合规、批次召回或仓储风险。")
    existing = InventoryHold.objects.filter(source_type=source_type, source_reference=source_reference).first()
    if existing:
        return existing
    hold = InventoryHold.objects.create(number=f"FH-AUTO-{timezone.now():%Y%m%d%H%M%S}-{product.pk}", source_location=source_location, quarantine_location=quarantine_location, reason_code=reason_code, reason=reason, severity=InventoryHold.Severity.CRITICAL if reason_code == InventoryHold.ReasonCode.BATCH_RECALL else InventoryHold.Severity.HIGH, source_type=source_type, source_reference=source_reference, review_due_date=timezone.localdate() + timedelta(days=2), created_by=user)
    InventoryHoldLine.objects.create(hold=hold, product=product, quantity=quantity, lot_code=lot_code)
    hold = activate_inventory_hold(inventory_hold=hold, user=user)
    OperationalAlert.objects.update_or_create(category="inventory_auto_hold", source_type="InventoryHold", source_id=str(hold.pk), defaults={"severity": OperationalAlert.Severity.CRITICAL if hold.severity == InventoryHold.Severity.CRITICAL else OperationalAlert.Severity.WARNING, "title": f"库存已自动冻结：{product.sku}", "detail": f"{hold.get_reason_code_display()} · {quantity} · {reason}", "due_date": hold.review_due_date, "status": OperationalAlert.Status.OPEN})
    return hold


@transaction.atomic
def inspect_sales_return(*, sales_return, lines_data, user=None):
    item = SalesReturn.objects.select_for_update(of=("self",)).select_related("destination_location").get(pk=sales_return.pk)
    if item.return_mode == SalesReturn.ReturnMode.REFUND_ONLY:
        raise ValidationError("退款不退货不执行实物质检。")
    if item.status == SalesReturn.Status.INSPECTED:
        return item
    if item.status != SalesReturn.Status.RECEIVED:
        raise ValidationError("只有待质检退货单可以提交质检。")
    lines = {line.pk: line for line in item.lines.select_for_update(of=("self",)).select_related("product")}
    incoming = {int(row["id"]): row for row in lines_data}
    if set(incoming) != set(lines):
        raise ValidationError("必须提交全部退货明细的质检结果。")
    inspection = InventoryLocation.objects.get(code="RETURN-INSPECTION")
    destinations = {
        "damaged_quantity": InventoryLocation.objects.get_or_create(code="RETURN-DAMAGED", defaults={"name": "销售退货残损隔离区", "kind": InventoryLocation.Kind.QUARANTINE})[0],
        "repackage_quantity": InventoryLocation.objects.get_or_create(code="RETURN-REPACKAGE", defaults={"name": "退货重新包装区", "kind": InventoryLocation.Kind.QUARANTINE})[0],
        "repair_quantity": InventoryLocation.objects.get_or_create(code="RETURN-REPAIR", defaults={"name": "退货维修区", "kind": InventoryLocation.Kind.QUARANTINE})[0],
        "scrap_quantity": InventoryLocation.objects.get_or_create(code="RETURN-SCRAP-PENDING", defaults={"name": "退货待审批报废隔离区", "kind": InventoryLocation.Kind.QUARANTINE})[0],
        "supplier_return_quantity": InventoryLocation.objects.get_or_create(code="RETURN-SUPPLIER-PENDING", defaults={"name": "退供应商待审批隔离区", "kind": InventoryLocation.Kind.QUARANTINE})[0],
    }
    fields = ["good_quantity", *destinations.keys()]
    for line_id, line in lines.items():
        row = incoming[line_id]
        values = {field: Decimal(str(row.get(field, 0) or 0)) for field in fields}
        if any(value < 0 for value in values.values()) or sum(values.values()) != line.quantity:
            raise ValidationError(f"商品 {line.product.sku} 的质检分类数量之和必须等于退货数量 {line.quantity}。")
        line.good_quantity = values["good_quantity"]
        line.damaged_quantity = values["damaged_quantity"]
        line.repackage_quantity = values["repackage_quantity"]
        line.repair_quantity = values["repair_quantity"]
        line.scrap_quantity = values["scrap_quantity"]
        line.supplier_return_quantity = values["supplier_return_quantity"]
        line.inspection_notes = str(row.get("inspection_notes", "")).strip()
        if line.good_quantity and not line.good_movement_id:
            line.good_movement = create_movement(product=line.product, source_location=inspection, destination_location=item.destination_location, quantity=line.good_quantity, reference=f"RETURN-{item.number}-{line.pk}-SELLABLE", movement_type=StockMovement.MovementType.RETURN, user=user, lot_code=line.lot_code, notes="退货质检：可销售")
        if line.damaged_quantity and not line.damaged_movement_id:
            line.damaged_movement = create_movement(product=line.product, source_location=inspection, destination_location=destinations["damaged_quantity"], quantity=line.damaged_quantity, reference=f"RETURN-{item.number}-{line.pk}-DAMAGED", movement_type=StockMovement.MovementType.RETURN, user=user, lot_code=line.lot_code, notes="退货质检：残损")
        risk_movements = {"damaged": line.damaged_movement}
        for field in ["repackage_quantity", "repair_quantity", "scrap_quantity", "supplier_return_quantity"]:
            quantity = values[field]
            if quantity:
                risk_movements[field.removesuffix("_quantity")] = create_movement(product=line.product, source_location=inspection, destination_location=destinations[field], quantity=quantity, reference=f"RETURN-{item.number}-{line.pk}-{field.upper()}", movement_type=StockMovement.MovementType.RETURN, user=user, lot_code=line.lot_code, notes=f"退货质检：{field}")
        disposition_sources = {
            "damaged": (values["damaged_quantity"], destinations["damaged_quantity"]),
            "repackage": (values["repackage_quantity"], destinations["repackage_quantity"]),
            "repair": (values["repair_quantity"], destinations["repair_quantity"]),
            "scrap": (values["scrap_quantity"], destinations["scrap_quantity"]),
            "return_supplier": (values["supplier_return_quantity"], destinations["supplier_return_quantity"]),
        }
        default_decisions = {
            "repackage": SalesReturnDisposition.Decision.REPACKAGE,
            "repair": SalesReturnDisposition.Decision.REPAIR,
            "scrap": SalesReturnDisposition.Decision.SCRAP,
            "return_supplier": SalesReturnDisposition.Decision.RETURN_SUPPLIER,
        }
        for classification, (quantity, source_location) in disposition_sources.items():
            if quantity:
                SalesReturnDisposition.objects.get_or_create(
                    return_line=line,
                    classification=classification,
                    defaults={
                        "sales_return": item,
                        "decision": default_decisions.get(classification, ""),
                        "quantity": quantity,
                        "source_location": source_location,
                        "requested_by": user,
                    },
                )
                hold_ref = f"{item.number}:{line.pk}:{classification}"
                hold, _ = InventoryHold.objects.get_or_create(
                    source_type="sales_return", source_reference=hold_ref,
                    defaults={"number": f"FH-RET-{item.pk}-{line.pk}-{classification[:8]}", "source_location": item.destination_location, "quarantine_location": source_location, "status": InventoryHold.Status.ACTIVE, "reason_code": InventoryHold.ReasonCode.CUSTOMER_RETURN, "reason": f"退货质检自动冻结：{classification}", "severity": InventoryHold.Severity.HIGH, "review_due_date": timezone.localdate() + timedelta(days=2), "activated_at": timezone.now(), "created_by": user, "activated_by": user},
                )
                InventoryHoldLine.objects.get_or_create(hold=hold, product=line.product, lot_code=line.lot_code, defaults={"quantity": quantity, "freeze_movement": risk_movements.get(classification)})
                OperationalAlert.objects.update_or_create(category="inventory_auto_hold", source_type="InventoryHold", source_id=str(hold.pk), defaults={"severity": OperationalAlert.Severity.WARNING, "title": f"退货风险库存待处置：{line.product.sku}", "detail": f"{item.number} · {classification} · {quantity}", "due_date": hold.review_due_date, "status": OperationalAlert.Status.OPEN})
        line.save()
    item.status = SalesReturn.Status.INSPECTED
    item.inspected_at = timezone.now()
    item.inspected_by = user
    item.save(update_fields=["status", "inspected_at", "inspected_by", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.sales_return.inspected", entity_type="SalesReturn", entity_id=str(item.pk), after={"number": item.number, "lines": len(lines)})
    return item


@transaction.atomic
def complete_sales_return(*, sales_return, user=None):
    item = SalesReturn.objects.select_for_update(of=("self",)).select_related("credit_note").get(pk=sales_return.pk)
    if item.status == SalesReturn.Status.COMPLETED:
        return item
    if item.status != SalesReturn.Status.INSPECTED:
        raise ValidationError("只有质检完成的退货单可以关闭。")
    open_dispositions = item.dispositions.exclude(status=SalesReturnDisposition.Status.EXECUTED)
    if open_dispositions.exists():
        raise ValidationError("退货仍有未审批或未执行的库存处置，不能关闭。")
    if item.source_type == SalesReturn.SourceType.ERP_INVOICE:
        credit_note = getattr(item, "credit_note", None)
        if credit_note is None:
            raise ValidationError("ERP发票退货必须先生成贷项通知单。")
        if credit_note.status != "settled":
            raise ValidationError("贷项通知单必须完成开具、应收抵扣及剩余余额处理后才能关闭退货。")
    if item.source_type != SalesReturn.SourceType.ERP_INVOICE and item.refund_status == SalesReturn.RefundStatus.PENDING:
        raise ValidationError("零售平台退款仍为待处理，不能关闭退货单。")
    item.status = SalesReturn.Status.COMPLETED
    item.completed_at = timezone.now()
    item.completed_by = user
    item.save(update_fields=["status", "completed_at", "completed_by", "updated_at"])
    AuditEvent.objects.create(actor=user, action="inventory.sales_return.completed", entity_type="SalesReturn", entity_id=str(item.pk), after={"number": item.number, "refund_status": item.refund_status})
    return item


@transaction.atomic
def approve_sales_return_disposition(*, disposition, decision, destination_location, notes="", user=None):
    item = SalesReturnDisposition.objects.select_for_update(of=("self",)).select_related(
        "sales_return", "return_line__product", "requested_by"
    ).get(pk=disposition.pk)
    if item.status != SalesReturnDisposition.Status.PENDING:
        raise ValidationError("只有待审批退货处置可以批准。")
    if item.requested_by_id and user and item.requested_by_id == user.id and not user.is_superuser:
        raise ValidationError("质检提交人不能审批自己的退货处置。")
    decision = str(decision or item.decision or "").strip()
    if decision not in SalesReturnDisposition.Decision.values:
        raise ValidationError("请选择有效的最终处置方式。")
    if not destination_location:
        raise ValidationError("必须选择最终目标仓库。")
    if decision in [SalesReturnDisposition.Decision.AVAILABLE, SalesReturnDisposition.Decision.REPACKAGE, SalesReturnDisposition.Decision.REPAIR]:
        if destination_location.kind != InventoryLocation.Kind.INTERNAL:
            raise ValidationError("恢复可销售、重新包装或维修完成后的目标必须是内部仓库。")
    elif decision == SalesReturnDisposition.Decision.SCRAP:
        if destination_location.kind != InventoryLocation.Kind.ADJUSTMENT:
            raise ValidationError("报废目标必须是库存调整库位。")
    elif decision == SalesReturnDisposition.Decision.RETURN_SUPPLIER:
        if destination_location.kind != InventoryLocation.Kind.SUPPLIER:
            raise ValidationError("退供应商目标必须是供应商虚拟库位。")
    item.decision = decision
    item.destination_location = destination_location
    item.notes = str(notes or "").strip()
    item.status = SalesReturnDisposition.Status.APPROVED
    item.approved_by = user
    item.approved_at = timezone.now()
    item.save(update_fields=[
        "decision", "destination_location", "notes", "status", "approved_by", "approved_at", "updated_at"
    ])
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.disposition_approved",
        entity_type="SalesReturnDisposition", entity_id=str(item.pk),
        after={"return": item.sales_return.number, "decision": item.decision, "quantity": str(item.quantity)},
    )
    return item


@transaction.atomic
def execute_sales_return_disposition(*, disposition, user=None):
    item = SalesReturnDisposition.objects.select_for_update(of=("self",)).select_related(
        "sales_return", "return_line__product", "source_location", "destination_location", "approved_by"
    ).get(pk=disposition.pk)
    if item.status == SalesReturnDisposition.Status.EXECUTED:
        return item
    if item.status != SalesReturnDisposition.Status.APPROVED:
        raise ValidationError("只有已批准的退货处置可以执行。")
    if item.approved_by_id and user and item.approved_by_id == user.id and not user.is_superuser:
        raise ValidationError("退货处置审批人不能执行自己批准的处置。")
    if not item.destination_location_id:
        raise ValidationError("退货处置缺少目标仓库。")
    item.movement = create_movement(
        product=item.return_line.product,
        source_location=item.source_location,
        destination_location=item.destination_location,
        quantity=item.quantity,
        reference=f"RETURN-DISPOSITION-{item.sales_return.number}-{item.pk}",
        movement_type=StockMovement.MovementType.ADJUSTMENT if item.decision == SalesReturnDisposition.Decision.SCRAP else StockMovement.MovementType.TRANSFER,
        user=user,
        lot_code=item.return_line.lot_code,
        notes=f"销售退货处置：{item.get_decision_display()}；{item.notes}",
    )
    if item.decision == SalesReturnDisposition.Decision.SCRAP:
        from finance.accounting import post_inventory_scrap
        try:
            post_inventory_scrap(item, user)
        except ValueError as exc:
            raise ValidationError(str(exc))
    item.status = SalesReturnDisposition.Status.EXECUTED
    item.executed_by = user
    item.executed_at = timezone.now()
    item.save(update_fields=["movement", "status", "executed_by", "executed_at", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.disposition_executed",
        entity_type="SalesReturnDisposition", entity_id=str(item.pk),
        after={"return": item.sales_return.number, "decision": item.decision, "movement": item.movement_id},
    )
    return item


@transaction.atomic
def record_sales_return_refund(*, sales_return, data, user=None):
    item = SalesReturn.objects.select_for_update().get(pk=sales_return.pk)
    Customer.objects.select_for_update().get(pk=item.customer_id)
    if item.source_type == SalesReturn.SourceType.ERP_INVOICE:
        raise ValidationError("ERP发票退货应通过贷项通知单冲减应收，不能登记平台退款。")
    if item.status in [SalesReturn.Status.DRAFT, SalesReturn.Status.CANCELLED, SalesReturn.Status.COMPLETED]:
        raise ValidationError("退货单批准后、完成前且未取消时才可以登记平台退款。")
    before = {
        "refund_status": item.refund_status,
        "platform_refund_number": item.platform_refund_number,
        "refund_amount": str(item.refund_amount),
    }
    item.refund_status = data["refund_status"]
    item.platform_refund_number = data.get("platform_refund_number", "")
    item.refund_amount = data.get("refund_amount", item.refund_amount)
    if item.refund_status == SalesReturn.RefundStatus.REFUNDED and not item.platform_refund_number:
        raise ValidationError("平台已退款时必须填写退款单号。")
    if item.refund_status == SalesReturn.RefundStatus.REFUNDED and item.refund_amount <= 0:
        raise ValidationError("平台已退款时退款金额必须大于零。")
    if item.platform_refund_number and SalesReturn.objects.exclude(pk=item.pk).filter(
        platform_refund_number=item.platform_refund_number
    ).exists():
        raise ValidationError("该平台退款单号已经登记，不能重复使用。")
    item.save(update_fields=["refund_status", "platform_refund_number", "refund_amount", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.refund_recorded", entity_type="SalesReturn",
        entity_id=str(item.pk), before=before,
        after={
            "refund_status": item.refund_status,
            "platform_refund_number": item.platform_refund_number,
            "refund_amount": str(item.refund_amount),
        },
    )
    return item


@transaction.atomic
def cancel_sales_return(*, sales_return, reason, user=None):
    item = SalesReturn.objects.select_for_update().get(pk=sales_return.pk)
    if item.status in [SalesReturn.Status.RECEIVED, SalesReturn.Status.INSPECTED, SalesReturn.Status.COMPLETED, SalesReturn.Status.CANCELLED]:
        raise ValidationError("已收货、已质检、已完成或已取消的退货单不能取消。")
    reason = str(reason or "").strip()
    if len(reason) < 3:
        raise ValidationError("取消原因至少需要 3 个字符。")
    item.status = SalesReturn.Status.CANCELLED
    item.cancelled_at = timezone.now()
    item.cancelled_by = user
    item.notes = f"{item.notes}\n取消原因：{reason}".strip()
    item.save(update_fields=["status", "cancelled_at", "cancelled_by", "notes", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="inventory.sales_return.cancelled", entity_type="SalesReturn",
        entity_id=str(item.pk), after={"number": item.number, "reason": reason},
    )
    return item


@transaction.atomic


def preferred_storage_bin(product_id, location_id, required_quantity):
    reserved_by_bin = {
        row["storage_bin_id"]: row["total"]
        for row in InventoryReservation.objects.filter(
            order_line__product_id=product_id, location_id=location_id,
            storage_bin__isnull=False, status=InventoryReservation.Status.ACTIVE,
        ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now()))
        .values("storage_bin_id").annotate(total=Sum("quantity"))
    }
    for item in StorageBin.objects.filter(
        zone__location_id=location_id, active=True
    ).select_related("zone").order_by("pick_sequence", "code"):
        free = quantity_at_bin(product_id, item.pk) - reserved_by_bin.get(item.pk, Decimal("0"))
        if free >= required_quantity:
            return item
    return None


@transaction.atomic
def reserve_order_partial(order, location, user=None, expires_at=None):
    order = SalesOrder.objects.select_for_update().prefetch_related("lines__product").get(pk=order.pk)
    location = InventoryLocation.objects.select_for_update().get(pk=location.pk)
    if order.status not in [SalesOrder.Status.CONFIRMED, SalesOrder.Status.ALLOCATED, SalesOrder.Status.PICKING]:
        raise ValidationError("只有已确认、已分配或配货中的订单可以补充分配库存。")
    if expires_at is None:
        expires_at = timezone.now() + timedelta(hours=settings.ERP_RESERVATION_EXPIRY_HOURS)
    reservations = []
    for line in order.lines.all():
        already_reserved = InventoryReservation.objects.filter(
            order_line=line, status=InventoryReservation.Status.ACTIVE,
        ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).aggregate(
            total=Coalesce(Sum("quantity"), Value(Decimal("0")), output_field=DecimalField())
        )["total"]
        remaining = max(line.quantity - already_reserved, Decimal("0"))
        allocatable = max(available_quantity(line.product_id, location.id), Decimal("0"))
        quantity = min(remaining, allocatable)
        if quantity <= 0:
            continue
        storage_bin = preferred_storage_bin(line.product_id, location.id, quantity)
        reservation, created = InventoryReservation.objects.get_or_create(
            order_line=line, location=location,
            defaults={
                "quantity": quantity, "status": InventoryReservation.Status.ACTIVE,
                "expires_at": expires_at, "storage_bin": storage_bin,
            },
        )
        if not created:
            if reservation.status != InventoryReservation.Status.ACTIVE:
                reservation.quantity = quantity
            else:
                reservation.quantity += quantity
            reservation.status = InventoryReservation.Status.ACTIVE
            reservation.expires_at = expires_at
            if storage_bin and (not reservation.storage_bin_id or reservation.storage_bin_id == storage_bin.id):
                reservation.storage_bin = storage_bin
            reservation.save(update_fields=["quantity", "status", "expires_at", "storage_bin", "updated_at"])
        reservations.append(reservation)
    if not reservations:
        raise ValidationError("该仓没有可用于本订单剩余需求的库存。")
    before = order.status
    if order.status == SalesOrder.Status.CONFIRMED:
        order.status = SalesOrder.Status.ALLOCATED
        order.save(update_fields=["status", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="sales.order.partially_allocated", entity_type="SalesOrder",
        entity_id=str(order.pk), before={"status": before},
        after={
            "status": order.status, "location": location.code,
            "reservations": [{"id": item.pk, "quantity": str(item.quantity)} for item in reservations],
        },
    )
    return reservations

def reserve_order(order, location, user=None, expires_at=None):
    order = SalesOrder.objects.select_for_update().prefetch_related("lines__product").get(pk=order.pk)
    location = InventoryLocation.objects.select_for_update().get(pk=location.pk)
    if order.status != SalesOrder.Status.CONFIRMED:
        raise ValidationError("只有已确认订单可以预留库存。")
    lines = list(order.lines.all())
    demand_by_product = {}
    product_by_id = {}
    for line in lines:
        demand_by_product[line.product_id] = demand_by_product.get(line.product_id, Decimal("0")) + line.quantity
        product_by_id[line.product_id] = line.product
    shortages = []
    for product_id, required in demand_by_product.items():
        available = available_quantity(product_id, location.id)
        if available < required:
            shortages.append(f"{product_by_id[product_id].sku}: 可用 {available}，需要 {required}")
    if shortages:
        raise ValidationError("库存不足：" + "; ".join(shortages))
    reservations = []
    if expires_at is None:
        expires_at = timezone.now() + timedelta(hours=settings.ERP_RESERVATION_EXPIRY_HOURS)
    for line in lines:
        reservation, _ = InventoryReservation.objects.update_or_create(
            order_line=line,
            location=location,
            defaults={
                "quantity": line.quantity,
                "status": InventoryReservation.Status.ACTIVE,
                "expires_at": expires_at,
                "storage_bin": preferred_storage_bin(line.product_id, location.id, line.quantity),
            },
        )
        reservations.append(reservation)
    before = order.status
    order.status = SalesOrder.Status.ALLOCATED
    order.save(update_fields=["status", "updated_at"])
    AuditEvent.objects.create(
        actor=user, action="sales.order.allocated", entity_type="SalesOrder", entity_id=str(order.id),
        before={"status": before}, after={"status": order.status, "location": location.code},
    )
    return reservations


@transaction.atomic
def release_expired_reservations(*, now=None, user=None):
    now = now or timezone.now()
    reservations = list(
        InventoryReservation.objects.select_for_update()
        .select_related("order_line__order")
        .filter(status=InventoryReservation.Status.ACTIVE, expires_at__isnull=False, expires_at__lte=now)
        .exclude(order_line__picking_lines__picking_list__status__in=[
            "draft", "in_progress", "completed",
        ])
    )
    order_ids = set()
    for reservation in reservations:
        reservation.status = InventoryReservation.Status.RELEASED
        reservation.quantity = Decimal("0")
        reservation.save(update_fields=["status", "quantity", "updated_at"])
        order_ids.add(reservation.order_line.order_id)
        AuditEvent.objects.create(
            actor=user,
            action="inventory.reservation.expired",
            entity_type="InventoryReservation",
            entity_id=str(reservation.pk),
            after={"order": reservation.order_line.order.number, "expired_at": now.isoformat()},
        )
    for order in SalesOrder.objects.select_for_update().filter(pk__in=order_ids):
        if not order.lines.filter(reservations__status=InventoryReservation.Status.ACTIVE).exists():
            order.status = SalesOrder.Status.CONFIRMED
            order.save(update_fields=["status", "updated_at"])
    return len(reservations)


@transaction.atomic
def release_order_reservations(order, user=None):
    updated = InventoryReservation.objects.filter(
        order_line__order=order, status=InventoryReservation.Status.ACTIVE
    ).update(status=InventoryReservation.Status.RELEASED, quantity=0)
    AuditEvent.objects.create(
        actor=user, action="sales.order.reservations.released", entity_type="SalesOrder",
        entity_id=str(order.id), after={"released": updated},
    )
    return updated


def inventory_aging_report(
    *, as_of=None, location_id=None, product_id=None, category_id=None, supplier_id=None,
    age_bucket=None, expiry_status=None, offset=0, limit=500,
):
    requested_age_bucket = age_bucket
    as_of = as_of or date.today()
    report_location_ids = None
    if not location_id:
        report_location_ids = set(
            InventoryLocation.objects.filter(kind=InventoryLocation.Kind.INTERNAL).values_list("pk", flat=True)
        )
    cutoff = timezone.make_aware(datetime.combine(as_of, time.max))
    movements = StockMovement.objects.select_related(
        "product", "product__category", "product__supplier", "source_location", "destination_location",
        "source_bin", "destination_bin",
    ).filter(
        movement_date__lte=cutoff, product__active=True,
        reversal_of__isnull=True, reversal__isnull=True,
    )
    if location_id:
        movements = movements.filter(Q(source_location_id=location_id) | Q(destination_location_id=location_id))
    if product_id:
        movements = movements.filter(product_id=product_id)
    if category_id:
        movements = movements.filter(product__category_id=category_id)
    if supplier_id:
        movements = movements.filter(product__supplier_id=supplier_id)
    movements = movements.order_by("movement_date", "pk")

    layers = {}

    def key(product_id_value, location_id_value):
        return product_id_value, location_id_value

    def consume(product, location, quantity, lot_code, source_bin_id=None):
        product_id_value, location_id_value = product.pk, location.pk
        bucket = layers.setdefault(key(product_id_value, location_id_value), [])
        remaining = Decimal(quantity)
        ordered = sorted(
            bucket,
            key=lambda layer: (
                0 if lot_code and layer["lot_code"] == lot_code else 1,
                0 if source_bin_id and layer["storage_bin_id"] == source_bin_id else 1,
                layer["expiry_date"] is None,
                layer["expiry_date"] or date.max,
                layer["received_date"] is None,
                layer["received_date"] or date.max,
                layer["sequence"],
            ),
        )
        for layer in ordered:
            if remaining <= 0:
                break
            if layer["quantity"] <= 0:
                continue
            used = min(layer["quantity"], remaining)
            layer["quantity"] -= used
            remaining -= used
        if remaining > 0:
            bucket.append({
                "quantity": -remaining, "received_date": None, "lot_code": lot_code,
                "sequence": 10**12 + len(bucket), "unexplained_negative": True,
                "product": product, "location": location,
                "storage_bin_id": source_bin_id,
                "expiry_date": None,
                "source_reference": "unexplained-negative",
            })

    for sequence, movement in enumerate(movements):
        received_date = movement.received_date
        if received_date is None and movement.movement_type == StockMovement.MovementType.RECEIPT:
            received_date = movement.movement_date.date()
        destination_key = key(movement.product_id, movement.destination_location_id)
        layers.setdefault(destination_key, []).append({
            "quantity": movement.quantity,
            "received_date": received_date,
            "lot_code": movement.lot_code,
            "sequence": sequence,
            "unexplained_negative": False,
            "product": movement.product,
            "location": movement.destination_location,
            "storage_bin_id": movement.destination_bin_id,
            "expiry_date": movement.expiry_date,
            "source_reference": movement.reference,
        })
        consume(
            movement.product, movement.source_location, movement.quantity, movement.lot_code,
            movement.source_bin_id,
        )

    rows = []
    totals = {"0_90": Decimal("0"), "91_180": Decimal("0"), "181_365": Decimal("0"),
              "over_365": Decimal("0"), "unknown": Decimal("0"), "negative": Decimal("0")}
    value_totals = {key: Decimal("0") for key in totals}
    for (product_key, location_key), bucket in layers.items():
        if location_id and location_key != int(location_id):
            continue
        if report_location_ids is not None and location_key not in report_location_ids:
            continue
        for layer in bucket:
            quantity = layer["quantity"]
            if quantity == 0:
                continue
            product = layer.get("product")
            location = layer.get("location")
            if product is None or location is None:
                sample = next((item for item in bucket if item.get("product") is not None), None)
                if sample:
                    product, location = sample["product"], sample["location"]
            if product is None or location is None:
                continue
            received = layer["received_date"]
            age_days = (as_of - received).days if received else None
            if quantity < 0:
                bucket_code = "negative"
            elif age_days is None:
                bucket_code = "unknown"
            elif age_days <= 90:
                bucket_code = "0_90"
            elif age_days <= 180:
                bucket_code = "91_180"
            elif age_days <= 365:
                bucket_code = "181_365"
            else:
                bucket_code = "over_365"
            totals[bucket_code] += quantity
            unit_cost = Decimal(product.average_purchase_price or product.purchase_price or 0)
            inventory_value = quantity * unit_cost
            value_totals[bucket_code] += inventory_value
            expiry_date = layer.get("expiry_date")
            days_to_expiry = (expiry_date - as_of).days if expiry_date else None
            if days_to_expiry is None:
                item_expiry_status = "unknown"
            elif days_to_expiry < 0:
                item_expiry_status = "expired"
            elif days_to_expiry <= 90:
                item_expiry_status = "expiring"
            else:
                item_expiry_status = "valid"
            rows.append({
                "product_id": product_key, "sku": product.sku, "product_name": product.name_zh,
                "location_id": location_key, "location_code": location.code,
                "storage_bin_id": layer.get("storage_bin_id"),
                "lot_code": layer["lot_code"], "received_date": received.isoformat() if received else None,
                "expiry_date": expiry_date.isoformat() if expiry_date else None,
                "days_to_expiry": days_to_expiry, "expiry_status": item_expiry_status,
                "age_days": age_days, "age_bucket": bucket_code, "quantity": str(quantity),
                "unit_cost_eur": str(unit_cost.quantize(Decimal("0.0001"))),
                "inventory_value_eur": str(inventory_value.quantize(Decimal("0.0001"))),
                "source_reference": layer.get("source_reference", ""),
            })
    if requested_age_bucket:
        rows = [row for row in rows if row["age_bucket"] == requested_age_bucket]
    if expiry_status:
        rows = [row for row in rows if row["expiry_status"] == expiry_status]
    rows.sort(key=lambda row: (
        row["expiry_date"] or "9999-12-31", row["sku"], row["location_code"],
        row["received_date"] or "9999-12-31",
    ))
    total_rows = len(rows)
    offset = max(int(offset or 0), 0)
    limit = min(max(int(limit or 500), 1), 2000)
    paged_rows = rows[offset:offset + limit]
    return {
        "as_of": as_of.isoformat(), "rows": paged_rows, "total_rows": total_rows,
        "offset": offset, "limit": limit,
        "totals": {key: str(value) for key, value in totals.items()},
        "value_totals_eur": {
            key: str(value.quantize(Decimal("0.0001"))) for key, value in value_totals.items()
        },
    }
