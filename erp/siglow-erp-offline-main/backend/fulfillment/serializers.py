from decimal import Decimal
from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers
from catalog.product_images import has_registered_product_image
from catalog.quantity import validate_product_quantity
from core.models import AuditEvent
from .models import (
    Carrier, DeliveryNote, DeliveryNoteLine, DeliveryProof, DeliveryTrackingEvent,
    LogisticsCharge, PackingCarton, PackingCartonItem, PackingList, PackingListLine,
)


class CarrierSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, default="")

    class Meta:
        model = Carrier
        fields = "__all__"

    def validate_default_currency(self, value):
        value = value.upper()
        if value not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError("承运商默认币种仅支持 EUR、USD 或 CNY。")
        return value


class DeliveryTrackingEventSerializer(serializers.ModelSerializer):
    recorded_by_name = serializers.CharField(source="recorded_by.username", read_only=True, default="")

    class Meta:
        model = DeliveryTrackingEvent
        fields = "__all__"
        read_only_fields = ["delivery_note", "recorded_by"]


class DeliveryProofSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(source="uploaded_by.username", read_only=True, default="")

    class Meta:
        model = DeliveryProof
        fields = "__all__"
        read_only_fields = [
            "delivery_note", "document", "original_filename", "checksum_sha256", "captured_at", "uploaded_by",
        ]


class LogisticsChargeSerializer(serializers.ModelSerializer):
    delivery_note_number = serializers.CharField(source="delivery_note.number", read_only=True)
    order_number = serializers.CharField(source="delivery_note.order.number", read_only=True)
    carrier_name = serializers.CharField(source="carrier.name", read_only=True)
    supplier_invoice_id = serializers.SerializerMethodField()
    supplier_invoice_number = serializers.SerializerMethodField()

    def _invoice(self, obj):
        return obj.supplier_invoices.order_by("-invoice_date", "-id").first() or obj.legacy_supplier_invoices.order_by("-invoice_date", "-id").first()

    def get_supplier_invoice_id(self, obj):
        invoice = self._invoice(obj)
        return invoice.pk if invoice else None

    def get_supplier_invoice_number(self, obj):
        invoice = self._invoice(obj)
        return invoice.number if invoice else ""

    class Meta:
        model = LogisticsCharge
        fields = "__all__"
        read_only_fields = ["status", "created_by", "confirmed_by", "confirmed_at"]

    def validate(self, attrs):
        instance = self.instance
        note = attrs.get("delivery_note", instance.delivery_note if instance else None)
        carrier = attrs.get("carrier", instance.carrier if instance else None)
        amount = attrs.get("amount", instance.amount if instance else Decimal("0"))
        rate = attrs.get("exchange_rate_to_eur", instance.exchange_rate_to_eur if instance else Decimal("1"))
        if amount <= 0:
            raise serializers.ValidationError({"amount": "物流费用必须大于零。"})
        if rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "汇率必须大于零。"})
        if note and note.status != DeliveryNote.Status.SHIPPED:
            raise serializers.ValidationError({"delivery_note": "只有已发货 DDT 可以登记物流费用。"})
        if note and carrier and note.carrier_account_id != carrier.id:
            raise serializers.ValidationError({"carrier": "承运商必须与 DDT 承运商一致。"})
        currency = str(attrs.get("currency", instance.currency if instance else "EUR")).upper()
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "币种仅支持 EUR、USD 或 CNY。"})
        if currency != "EUR":
            source = attrs.get("exchange_rate_source", getattr(instance, "exchange_rate_source", ""))
            rate_date = attrs.get("exchange_rate_date", getattr(instance, "exchange_rate_date", None))
            if not source or not rate_date:
                raise serializers.ValidationError({"exchange_rate_to_eur": "非 EUR 费用必须记录汇率来源和日期。"})
        attrs["currency"] = currency
        return attrs


class DeliveryNoteLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    base_uom = serializers.CharField(source="product.base_uom", read_only=True)
    units_per_case = serializers.IntegerField(source="product.units_per_case", read_only=True)
    product_image = serializers.SerializerMethodField()
    invoiced_quantity = serializers.SerializerMethodField()
    remaining_to_invoice = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryNoteLine
        fields = ["id", "order_line", "product", "sku", "source_reference", "ean", "product_name", "base_uom", "units_per_case", "product_image", "quantity", "lot_code", "invoiced_quantity", "remaining_to_invoice"]

    def get_product_image(self, obj):
        product = obj.product
        if not product.uploaded_image and (product.source_system != "panda" or not product.source_id):
            return ""
        version = int(product.updated_at.timestamp()) if product.updated_at else 0
        return f"/api/v1/products/{product.pk}/image/?v={version}"

    def get_invoiced_quantity(self, obj):
        return sum((line.quantity for line in obj.invoice_lines.all() if line.invoice.status in ["issued", "partially_paid", "paid"]), 0)

    def get_remaining_to_invoice(self, obj):
        return max(obj.quantity - self.get_invoiced_quantity(obj), 0)

    def validate(self, attrs):
        order_line = attrs.get("order_line")
        product = attrs.get("product")
        if order_line and product and order_line.product_id != product.id:
            raise serializers.ValidationError("商品必须与订单行一致。")
        return attrs


class DeliveryNoteSerializer(serializers.ModelSerializer):
    lines = DeliveryNoteLineSerializer(many=True, required=False)
    order_number = serializers.CharField(source="order.number", read_only=True)
    customer_name = serializers.CharField(source="order.customer.name", read_only=True)
    customer_code = serializers.CharField(source="order.customer.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    source_location_code = serializers.CharField(source="source_location.code", read_only=True)
    carrier_name = serializers.CharField(source="carrier_account.name", read_only=True, default="")
    shipped_by_name = serializers.CharField(source="shipped_by.username", read_only=True, default="")
    tracking_events = DeliveryTrackingEventSerializer(many=True, read_only=True)
    proofs = DeliveryProofSerializer(many=True, read_only=True)
    logistics_charges = LogisticsChargeSerializer(many=True, read_only=True)
    packing_list_number = serializers.SerializerMethodField()

    def get_packing_list_number(self, obj):
        packing = obj.packing_lists.exclude(status=PackingList.Status.CANCELLED).order_by("id").first()
        return packing.number if packing else ""

    class Meta:
        model = DeliveryNote
        fields = "__all__"
        read_only_fields = ["created_by", "status"]

    def validate_lines(self, lines):
        if not lines:
            raise serializers.ValidationError("至少需要一条发货明细。")
        seen = set()
        for line in lines:
            order_line = line["order_line"]
            if order_line.pk in seen:
                raise serializers.ValidationError("同一订单行不能在一张 DDT 中重复。")
            seen.add(order_line.pk)
        return lines

    def validate(self, attrs):
        instance = self.instance
        order = attrs.get("order") or (instance.order if instance else None)
        lines = attrs.get("lines")
        if instance is None and not lines:
            raise serializers.ValidationError({"lines": "至少需要一条发货明细。"})
        if order and order.status in [order.Status.DRAFT, order.Status.CANCELLED]:
            raise serializers.ValidationError({"order": "草稿或已取消订单不能建立 DDT。"})
        address = attrs.get("shipping_address", instance.shipping_address if instance else "")
        if not str(address or "").strip():
            raise serializers.ValidationError({"shipping_address": "DDT 必须保留本次发货地址快照。"})
        if lines is not None and order:
            for line in lines:
                order_line = line["order_line"]
                if order_line.order_id != order.id:
                    raise serializers.ValidationError({"lines": "发货明细必须属于所选销售订单。"})
                already = order_line.delivery_lines.filter(
                    delivery_note__status__in=[DeliveryNote.Status.DRAFT, DeliveryNote.Status.SHIPPED]
                )
                if instance:
                    already = already.exclude(delivery_note=instance)
                already_qty = already.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
                if already_qty + line["quantity"] > order_line.quantity:
                    raise serializers.ValidationError({
                        "lines": f"{order_line.product.sku} 累计 DDT 数量超过订单数量。"
                    })
        carrier_account = attrs.get("carrier_account", instance.carrier_account if instance else None)
        if carrier_account and not carrier_account.active:
            raise serializers.ValidationError({"carrier_account": "所选承运商已停用。"})
        tracking_number = attrs.get("tracking_number", instance.tracking_number if instance else "")
        if tracking_number and DeliveryNote.objects.exclude(pk=instance.pk if instance else None).filter(
            carrier_account=carrier_account, tracking_number=tracking_number
        ).exists():
            raise serializers.ValidationError({"tracking_number": "该承运商下物流单号已存在。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        carrier = validated_data.get("carrier_account")
        if carrier:
            validated_data["carrier"] = carrier.name
        note = DeliveryNote.objects.create(created_by=self.context["request"].user, **validated_data)
        for line in lines:
            detail = DeliveryNoteLine(delivery_note=note, **line)
            detail.full_clean()
            detail.save()
        return note

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != DeliveryNote.Status.DRAFT:
            if instance.status == DeliveryNote.Status.CANCELLED:
                raise serializers.ValidationError("已取消 DDT 不可修改。")
            allowed = {"logistics_fee", "logistics_invoice_number", "logistics_currency"}
            if set(validated_data) - allowed:
                raise serializers.ValidationError("已发货 DDT 只能补录物流费用、币种和物流发票号。")
        lines = validated_data.pop("lines", None)
        carrier = validated_data.get("carrier_account")
        if carrier:
            validated_data["carrier"] = carrier.name
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            for line in lines:
                detail = DeliveryNoteLine(delivery_note=instance, **line)
                detail.full_clean()
                detail.save()
        return instance


class PackingListLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField()
    product_image = serializers.SerializerMethodField()

    class Meta:
        model = PackingListLine
        fields = "__all__"
        read_only_fields = ["packing_list", "product", "sku_snapshot", "description", "quantity", "units_per_carton"]

    def get_product_image(self, obj):
        product = obj.product
        if not product.uploaded_image:
            if product.source_system != "panda" or not has_registered_product_image(product.source_id):
                return ""
        version = int(product.updated_at.timestamp()) if product.updated_at else 0
        return f"/api/v1/products/{product.pk}/image/?v={version}"




class PackingCartonItemSerializer(serializers.ModelSerializer):
    packing_line = serializers.PrimaryKeyRelatedField(queryset=PackingListLine.objects.all())

    class Meta:
        model = PackingCartonItem
        fields = ["id", "packing_line", "product", "quantity"]
        read_only_fields = ["id", "product"]

    def validate(self, attrs):
        packing_line = attrs.get("packing_line", getattr(self.instance, "packing_line", None))
        product = packing_line.product if packing_line else None
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class PackingCartonSerializer(serializers.ModelSerializer):
    items = PackingCartonItemSerializer(many=True)

    class Meta:
        model = PackingCarton
        fields = [
            "id", "carton_number", "sscc", "pallet_number", "net_weight_kg",
            "gross_weight_kg", "length_cm", "width_cm", "height_cm", "volume_cbm",
            "label_printed", "items",
        ]
        read_only_fields = ["id", "volume_cbm"]

class PackingListSerializer(serializers.ModelSerializer):
    lines = PackingListLineSerializer(many=True)
    cartons = PackingCartonSerializer(many=True, required=False)
    quotation_number = serializers.CharField(source="quotation.document_number", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    delivery_note_number = serializers.CharField(source="delivery_note.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    total_cartons = serializers.IntegerField(read_only=True)
    total_net_weight = serializers.DecimalField(max_digits=16, decimal_places=3, read_only=True)
    total_gross_weight = serializers.DecimalField(max_digits=16, decimal_places=3, read_only=True)
    total_volume = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)

    class Meta:
        model = PackingList
        fields = "__all__"
        read_only_fields = [
            "quotation", "order", "delivery_note", "customer_name_snapshot", "shipping_address_snapshot", "status", "created_by"
        ]

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != PackingList.Status.DRAFT:
            raise serializers.ValidationError("只有装箱单草稿可以修改。")
        before = {
            "issue_date": str(instance.issue_date), "notes": instance.notes,
            "lines": [
                {"id": line.id, "carton_count": line.carton_count,
                 "net_weight_kg": str(line.net_weight_kg) if line.net_weight_kg is not None else None,
                 "gross_weight_kg": str(line.gross_weight_kg) if line.gross_weight_kg is not None else None,
                 "volume_cbm": str(line.volume_cbm) if line.volume_cbm is not None else None,
                 "dimensions_cm": line.dimensions_cm}
                for line in instance.lines.all()
            ],
        }
        lines = validated_data.pop("lines", None)
        cartons = validated_data.pop("cartons", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            line_map = {line.id: line for line in instance.lines.all()}
            for values in lines:
                line_id = values.get("id")
                line = line_map.get(line_id)
                if not line:
                    raise serializers.ValidationError("装箱明细不存在。")
                for field in ("carton_count", "net_weight_kg", "gross_weight_kg", "volume_cbm", "dimensions_cm"):
                    if field in values:
                        setattr(line, field, values[field])
                line.full_clean()
                line.save()
        if cartons is not None:
            instance.cartons.all().delete()
            line_map = {line.id: line for line in instance.lines.all()}
            for carton_values in cartons:
                item_values = carton_values.pop("items", [])
                carton = PackingCarton(packing_list=instance, **carton_values)
                carton.full_clean()
                carton.save()
                for item_values_one in item_values:
                    packing_line = item_values_one["packing_line"]
                    if packing_line.id not in line_map:
                        raise serializers.ValidationError("逐箱商品行不属于当前装箱单。")
                    item = PackingCartonItem(
                        carton=carton, packing_line=packing_line,
                        product=packing_line.product, quantity=item_values_one["quantity"],
                    )
                    item.full_clean()
                    item.save()
        instance.refresh_from_db()
        AuditEvent.objects.create(
            actor=self.context["request"].user,
            action="fulfillment.packing_list.updated",
            entity_type="PackingList", entity_id=str(instance.id), before=before,
            after={
                "issue_date": str(instance.issue_date), "notes": instance.notes,
                "carton_count": instance.cartons.count(),
                "lines": [
                    {"id": line.id, "carton_count": line.carton_count,
                     "net_weight_kg": str(line.net_weight_kg) if line.net_weight_kg is not None else None,
                     "gross_weight_kg": str(line.gross_weight_kg) if line.gross_weight_kg is not None else None,
                     "volume_cbm": str(line.volume_cbm) if line.volume_cbm is not None else None,
                     "dimensions_cm": line.dimensions_cm}
                    for line in instance.lines.all()
                ],
            },
        )
        return instance
