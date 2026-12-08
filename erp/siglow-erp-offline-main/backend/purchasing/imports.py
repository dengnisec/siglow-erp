from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Sum
from openpyxl import load_workbook

from catalog.models import Product, Supplier

from .models import (
    InboundImportBatch, InboundImportRow, InboundShipment, InboundShipmentLine,
    PurchaseOrder, PurchaseOrderLine,
)


ALIASES = {
    "reference": {"reference", "shipment reference", "shipment_reference", "批次号", "在途批次", "参考号"},
    "container_number": {"container", "container no", "container number", "container_number", "柜号"},
    "supplier_code": {"supplier", "supplier code", "supplier_code", "供应商", "供应商编码"},
    "purchase_order_number": {"purchase order", "purchase order number", "po", "po number", "采购单", "采购单号"},
    "sku": {"sku", "art no", "art no.", "article", "item code", "货号", "商品编码"},
    "ean": {"ean", "barcode", "bar code", "条码"},
    "quantity": {"quantity", "qty", "数量"},
    "carton_count": {"carton", "cartons", "carton count", "箱数"},
    "gross_weight_kg": {"gross weight", "gross weight kg", "gr.wt", "毛重", "毛重kg"},
    "net_weight_kg": {"net weight", "net weight kg", "net.wt", "净重", "净重kg"},
    "volume_cbm": {"cbm", "volume", "volume cbm", "体积", "体积cbm"},
    "etd": {"etd", "预计离港"},
    "eta": {"eta", "预计到港"},
    "lot_code": {"lot", "lot code", "batch", "批次", "批号"},
    "received_date": {"received date", "production date", "收货日期", "入库日期"},
}


def _text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _decimal(value, default=None):
    text = _text(value).replace(",", "")
    if not text:
        return default
    try:
        return Decimal(text)
    except InvalidOperation:
        return default


def _date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = _text(value)
    for pattern in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            pass
    return None


def _canonical_header(value):
    normalized = _text(value).lower().replace("_", " ").strip()
    for key, aliases in ALIASES.items():
        if normalized in aliases:
            return key
    return ""


def _find_header(sheet):
    for row_number, values in enumerate(sheet.iter_rows(min_row=1, max_row=30, values_only=True), start=1):
        headers = [_canonical_header(value) for value in values]
        if "quantity" in headers and ("sku" in headers or "ean" in headers):
            return row_number, headers
    raise ValueError("找不到箱单表头；至少需要 SKU/条码和数量列。")



def _open_purchase_lines(*, product, supplier=None, purchase_order_number=""):
    active_statuses = [
        PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.SENT,
        PurchaseOrder.Status.SUPPLIER_CONFIRMED, PurchaseOrder.Status.PARTIALLY_RECEIVED,
    ]
    queryset = PurchaseOrderLine.objects.select_related("order").filter(
        product=product, order__status__in=active_statuses,
    )
    if purchase_order_number:
        queryset = queryset.filter(order__number__iexact=purchase_order_number)
    elif supplier:
        queryset = queryset.filter(order__supplier=supplier)
    allocated = {
        row["purchase_order_line_id"]: row["total"] or Decimal("0")
        for row in InboundShipmentLine.objects.exclude(
            shipment__status=InboundShipment.Status.RECEIVED,
        ).filter(purchase_order_line__in=queryset).values(
            "purchase_order_line_id"
        ).annotate(total=Sum("quantity"))
    }
    result = []
    for line in queryset.order_by("order__order_date", "order_id", "id"):
        remaining = max(line.quantity - line.received_quantity - allocated.get(line.pk, Decimal("0")), Decimal("0"))
        if remaining > 0:
            result.append((line, remaining))
    return result

def _product(sku, ean):
    matches = Product.objects.none()
    if ean:
        matches = Product.objects.filter(ean=ean)
    if not matches.exists() and sku:
        matches = Product.objects.filter(sku=sku)
    return matches.first() if matches.count() == 1 else None


@transaction.atomic
def validate_inbound_workbook(batch):
    batch.rows.all().delete()
    errors_count = valid_count = total = 0
    try:
        workbook = load_workbook(batch.file.path, read_only=True, data_only=True)
        sheet = workbook.active
        header_row, headers = _find_header(sheet)
        rows = []
        batch_allocated = defaultdict(lambda: Decimal("0"))
        for row_number, values in enumerate(sheet.iter_rows(min_row=header_row + 1, values_only=True), start=header_row + 1):
            mapped = {headers[index]: value for index, value in enumerate(values) if index < len(headers) and headers[index]}
            sku, ean = _text(mapped.get("sku")), _text(mapped.get("ean"))
            quantity = _decimal(mapped.get("quantity"))
            if not sku and not ean and quantity is None:
                continue
            total += 1
            row_errors = []
            product = _product(sku, ean)
            if not product:
                row_errors.append("商品无法按 SKU/条码唯一匹配")
            if quantity is None or quantity <= 0:
                row_errors.append("数量必须大于零")
            reference = _text(mapped.get("reference")) or _text(mapped.get("container_number"))
            if not reference:
                row_errors.append("缺少在途批次号或柜号")
            supplier_code = _text(mapped.get("supplier_code"))
            supplier = Supplier.objects.filter(code=supplier_code).first() if supplier_code else None
            if supplier_code and not supplier:
                row_errors.append("供应商编码不存在")
            purchase_order_number = _text(mapped.get("purchase_order_number"))
            purchase_allocations = []
            if batch.inventory_posting_enabled and product and quantity and quantity > 0 and not (supplier_code and not supplier):
                candidates = _open_purchase_lines(
                    product=product, supplier=supplier, purchase_order_number=purchase_order_number,
                )
                order_numbers = {line.order.number for line, _remaining in candidates}
                if not purchase_order_number and len(order_numbers) > 1:
                    row_errors.append("存在多个候选采购单，请在箱单填写采购单号后重新校验")
                elif not candidates:
                    row_errors.append("没有可匹配且有未到数量的采购单明细")
                else:
                    need = quantity
                    for line, remaining in candidates:
                        available = max(remaining - batch_allocated[line.pk], Decimal("0"))
                        if available <= 0:
                            continue
                        assigned = min(need, available)
                        purchase_allocations.append({
                            "purchase_order_line_id": line.pk,
                            "purchase_order_number": line.order.number,
                            "quantity": str(assigned),
                        })
                        batch_allocated[line.pk] += assigned
                        need -= assigned
                        if need <= 0:
                            break
                    if need > 0:
                        for allocation in purchase_allocations:
                            batch_allocated[allocation["purchase_order_line_id"]] -= Decimal(allocation["quantity"])
                        purchase_allocations = []
                        row_errors.append(f"采购单未到数量不足，仍缺 {need}")
            normalized = {
                "reference": reference,
                "container_number": _text(mapped.get("container_number")),
                "supplier_id": supplier.pk if supplier else None,
                "purchase_order_number": purchase_order_number,
                "purchase_order_allocations": purchase_allocations,
                "product_id": product.pk if product else None,
                "sku": sku,
                "ean": ean,
                "quantity": str(quantity) if quantity is not None else "",
                "carton_count": int(_decimal(mapped.get("carton_count"), Decimal("0")) or 0),
                "gross_weight_kg": str(_decimal(mapped.get("gross_weight_kg"), "") or ""),
                "net_weight_kg": str(_decimal(mapped.get("net_weight_kg"), "") or ""),
                "volume_cbm": str(_decimal(mapped.get("volume_cbm"), "") or ""),
                "etd": _date(mapped.get("etd")).isoformat() if _date(mapped.get("etd")) else "",
                "eta": _date(mapped.get("eta")).isoformat() if _date(mapped.get("eta")) else "",
                "lot_code": _text(mapped.get("lot_code")),
                "received_date": _date(mapped.get("received_date")).isoformat() if _date(mapped.get("received_date")) else "",
            }
            rows.append(InboundImportRow(
                batch=batch, row_number=row_number,
                raw_data={str(k): _text(v) for k, v in mapped.items()},
                normalized_data=normalized, errors=row_errors, is_valid=not row_errors,
            ))
            if row_errors:
                errors_count += 1
            else:
                valid_count += 1
        workbook.close()
        InboundImportRow.objects.bulk_create(rows)
        batch.total_rows, batch.valid_rows, batch.error_rows = total, valid_count, errors_count
        batch.status = InboundImportBatch.Status.READY if total and not errors_count else InboundImportBatch.Status.FAILED
    except Exception:
        batch.status = InboundImportBatch.Status.FAILED
        batch.save(update_fields=["status", "updated_at"])
        raise
    batch.save(update_fields=["total_rows", "valid_rows", "error_rows", "status", "updated_at"])
    return batch


@transaction.atomic
def convert_inbound_batch(batch):
    batch = InboundImportBatch.objects.select_for_update().prefetch_related("rows").get(pk=batch.pk)
    if batch.status == InboundImportBatch.Status.IMPORTED:
        return list(InboundShipment.objects.filter(source_system="inbound_excel", source_key__startswith=f"batch:{batch.pk}:"))
    if batch.status != InboundImportBatch.Status.READY or batch.rows.filter(is_valid=False).exists():
        raise ValueError("箱单批次尚未全部通过校验。")
    groups = defaultdict(list)
    for row in batch.rows.order_by("row_number"):
        groups[row.normalized_data["reference"]].append(row)
    shipments = []
    for reference, rows in groups.items():
        first = rows[0].normalized_data
        source_key = f"batch:{batch.pk}:{reference}"
        shipment, created = InboundShipment.objects.get_or_create(
            source_system="inbound_excel", source_key=source_key,
            defaults={
                "reference": reference[:80], "container_number": first.get("container_number", "")[:40],
                "etd": first.get("etd") or None, "eta": first.get("eta") or None,
                "inventory_posting_enabled": batch.inventory_posting_enabled,
                "legacy_direct_posting": not batch.inventory_posting_enabled,
            },
        )
        if created:
            purchase_order_ids = set()
            for row in rows:
                data = row.normalized_data
                allocations = data.get("purchase_order_allocations") or []
                line_rows = allocations or [{"purchase_order_line_id": None, "quantity": data["quantity"]}]
                for index, allocation in enumerate(line_rows, start=1):
                    po_line_id = allocation.get("purchase_order_line_id")
                    po_line = PurchaseOrderLine.objects.select_related("order").get(pk=po_line_id) if po_line_id else None
                    if po_line:
                        purchase_order_ids.add(po_line.order_id)
                    InboundShipmentLine.objects.create(
                        shipment=shipment, product_id=data["product_id"], purchase_order_line=po_line,
                        quantity=Decimal(allocation["quantity"]),
                        carton_count=data.get("carton_count", 0) if index == 1 else 0,
                        gross_weight_kg=data.get("gross_weight_kg") or None,
                        net_weight_kg=data.get("net_weight_kg") or None,
                        volume_cbm=data.get("volume_cbm") or None,
                        lot_code=data.get("lot_code", ""), received_date=data.get("received_date") or None,
                        source_key=f"row:{row.pk}:part:{index}",
                    )
            if purchase_order_ids:
                shipment.purchase_orders.add(*purchase_order_ids)
        shipments.append(shipment)
    batch.status = InboundImportBatch.Status.IMPORTED
    batch.save(update_fields=["status", "updated_at"])
    return shipments
