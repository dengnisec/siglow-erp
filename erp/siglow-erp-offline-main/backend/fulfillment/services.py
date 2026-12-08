from decimal import Decimal
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone
from core.models import AuditEvent
from inventory.models import InventoryLocation, InventoryReservation, PickingBackorder, StockMovement
from inventory.services import create_movement
from sales.models import SalesOrder
from .models import DeliveryNote, PackingList


@transaction.atomic
def ship_delivery_note(delivery_note, user=None):
    note = DeliveryNote.objects.select_for_update(of=("self",)).select_related("order", "source_location").prefetch_related(
        "lines__order_line", "lines__product"
    ).get(pk=delivery_note.pk)
    if note.status != DeliveryNote.Status.DRAFT:
        raise ValidationError("只有草稿 DDT 可以发货。")
    if note.legacy_exception:
        raise ValidationError("该 DDT 属于历史异常单，完成地址和单据校正前不能发货。")
    if not note.shipping_address.strip():
        raise ValidationError("DDT 缺少收货地址快照，不能发货。")
    if not note.carrier_account_id or not note.carrier_account.active or not note.tracking_number.strip():
        raise ValidationError("发货前必须选择已启用的物流公司并填写物流单号。")
    packing_lists = list(note.packing_lists.exclude(status=PackingList.Status.CANCELLED))
    if any(packing.legacy_exception for packing in packing_lists):
        raise ValidationError("该 DDT 存在历史异常装箱单，请先完成数据校正。")
    if len(packing_lists) != 1 or packing_lists[0].status != PackingList.Status.FINALIZED:
        raise ValidationError("发货前必须存在且仅存在一张已确认装箱单。")
    lines = list(note.lines.all())
    if not lines:
        raise ValidationError("DDT 至少需要一条发货明细。")
    destination, _ = InventoryLocation.objects.get_or_create(
        code="CUSTOMERS", defaults={"name": "客户虚拟库位", "kind": InventoryLocation.Kind.CUSTOMER}
    )
    for line in lines:
        line.full_clean()
        already_shipped = line.order_line.delivery_lines.filter(
            delivery_note__status=DeliveryNote.Status.SHIPPED
        ).exclude(delivery_note=note).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
        if already_shipped + line.quantity > line.order_line.quantity:
            raise ValidationError(f"{line.product.sku} 累计发货数量超过订单数量。")
        reservation = InventoryReservation.objects.select_for_update().filter(
            order_line=line.order_line,
            location=note.source_location,
            status=InventoryReservation.Status.ACTIVE,
        ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).first()
        if not reservation or reservation.quantity < line.quantity:
            available = reservation.quantity if reservation else Decimal("0")
            raise ValidationError(f"{line.product.sku} 预留不足：剩余 {available}，需要 {line.quantity}。")

    for line in lines:
        reservation = InventoryReservation.objects.select_for_update().get(
            Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now()),
            order_line=line.order_line, location=note.source_location, status=InventoryReservation.Status.ACTIVE,
        )
        create_movement(
            product=line.product,
            source_location=note.source_location,
            destination_location=destination,
            quantity=line.quantity,
            reference=note.number,
            movement_type=StockMovement.MovementType.SHIPMENT,
            user=user,
            lot_code=line.lot_code,
        )
        reservation.quantity -= line.quantity
        if reservation.quantity == 0:
            reservation.status = InventoryReservation.Status.CONSUMED
        reservation.save(update_fields=["quantity", "status", "updated_at"])

    note.status = DeliveryNote.Status.SHIPPED
    note.tracking_status = "in_transit"
    note.shipped_at = timezone.now()
    note.shipped_by = user
    note.last_tracking_at = note.shipped_at
    note.save(update_fields=[
        "status", "tracking_status", "shipped_at", "shipped_by", "last_tracking_at", "updated_at"
    ])
    order = note.order
    fully_shipped = all(
        (line.delivery_lines.filter(delivery_note__status=DeliveryNote.Status.SHIPPED).aggregate(total=Sum("quantity"))["total"] or Decimal("0")) >= line.quantity
        for line in order.lines.all()
    )
    order.status = SalesOrder.Status.SHIPPED if fully_shipped else SalesOrder.Status.PARTIALLY_SHIPPED
    order.save(update_fields=["status", "updated_at"])
    if note.picking_list_id:
        completed_at = timezone.now()
        completed_backorders = list(PickingBackorder.objects.select_for_update().filter(
            release_picking_id=note.picking_list_id,
            status=PickingBackorder.Status.RELEASED,
        ))
        for backorder in completed_backorders:
            backorder.status = PickingBackorder.Status.COMPLETED
            backorder.completed_at = completed_at
            backorder.resolved_at = completed_at
            backorder.resolved_by = user
            backorder.save(update_fields=[
                "status", "completed_at", "resolved_at", "resolved_by", "updated_at"
            ])
            AuditEvent.objects.create(
                actor=user, action="inventory.backorder.completed", entity_type="PickingBackorder",
                entity_id=str(backorder.pk), after={"delivery_note": note.number},
            )
    AuditEvent.objects.create(
        actor=user, action="delivery_note.shipped", entity_type="DeliveryNote", entity_id=str(note.id),
        before={"status": DeliveryNote.Status.DRAFT}, after={"status": note.status, "order_status": order.status},
    )
    return note
