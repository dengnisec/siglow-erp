from decimal import Decimal

from django.db import transaction
from rest_framework import serializers
from catalog.quantity import product_allows_fractional_quantity, validate_product_quantity
from inventory.models import InventoryLocation
from .models import (
    InboundImportBatch,
    InboundImportRow,
    InboundReceipt,
    InboundReceiptLine,
    InboundShipment,
    InboundShipmentLine,
    PurchaseOrder,
    PurchaseOrderLine,
    SupplierProformaInvoice,
    SupplierProformaInvoiceLine,
    ReplenishmentPurchaseAllocation,
    ReplenishmentLine,
    ReplenishmentRun,
    LandedCost,
    LandedCostComponent,
    LandedCostAllocation,
    FactoryInventoryDocument,
    FactoryInventoryDocumentLine,
    FactoryInventorySnapshot,
    FactoryInventoryVerification,
    SupplierFactorySite, FactoryProductionTask, FactoryProductionUpdate, FactoryInventoryMovement,
)
from .services import replenishment_run_is_stale


class LandedCostComponentSerializer(serializers.ModelSerializer):
    class Meta:
        model = LandedCostComponent
        fields = "__all__"
        read_only_fields = ["landed_cost"]


class LandedCostAllocationSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="shipment_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="shipment_line.product.name_zh", read_only=True)
    received_quantity = serializers.DecimalField(
        source="shipment_line.received_quantity", max_digits=14, decimal_places=3, read_only=True
    )

    class Meta:
        model = LandedCostAllocation
        fields = "__all__"
        read_only_fields = ["landed_cost"]


class LandedCostSerializer(serializers.ModelSerializer):
    components = LandedCostComponentSerializer(many=True)
    allocations = LandedCostAllocationSerializer(many=True, read_only=True)
    total_cost = serializers.SerializerMethodField()
    total_cost_eur = serializers.SerializerMethodField()
    shipment_reference = serializers.CharField(source="shipment.reference", read_only=True, default="")
    shipment_references = serializers.SerializerMethodField()
    received_line_count = serializers.SerializerMethodField()
    valuation_layer_count = serializers.SerializerMethodField()

    class Meta:
        model = LandedCost
        fields = "__all__"
        read_only_fields = ["status", "posted_at", "created_by"]

    def _shipments(self, obj):
        records = list(obj.shipments.all())
        if not records and obj.shipment_id:
            records = [obj.shipment]
        return records

    def get_total_cost(self, obj):
        return sum((item.amount for item in obj.components.all()), 0)

    def get_total_cost_eur(self, obj):
        return sum(
            (item.amount * item.exchange_rate_to_eur for item in obj.components.all()),
            Decimal("0"),
        )

    def get_shipment_references(self, obj):
        return [shipment.reference for shipment in self._shipments(obj)]

    def get_received_line_count(self, obj):
        return InboundShipmentLine.objects.filter(
            shipment__in=self._shipments(obj), received_quantity__gt=0
        ).count()

    def get_valuation_layer_count(self, obj):
        return obj.valuation_layers.count()

    def validate(self, attrs):
        components = attrs.get("components", [])
        for item in components:
            if item["amount"] <= 0:
                raise serializers.ValidationError({"components": "费用金额必须大于零。"})
            if item.get("exchange_rate_to_eur", 1) <= 0:
                raise serializers.ValidationError({"components": "费用折 EUR 汇率必须大于零。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        components = validated_data.pop("components", [])
        shipments = validated_data.pop("shipments", [])
        record = LandedCost.objects.create(**validated_data)
        record.shipments.set(shipments or ([record.shipment] if record.shipment_id else []))
        LandedCostComponent.objects.bulk_create([
            LandedCostComponent(landed_cost=record, **row) for row in components
        ])
        return record

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != LandedCost.Status.DRAFT:
            raise serializers.ValidationError("只有草稿成本单可以修改。")
        components = validated_data.pop("components", None)
        shipments = validated_data.pop("shipments", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if shipments is not None:
            instance.shipments.set(shipments)
        if components is not None:
            instance.components.all().delete()
            LandedCostComponent.objects.bulk_create([
                LandedCostComponent(landed_cost=instance, **row) for row in components
            ])
        return instance


class SupplierProformaInvoiceLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="purchase_order_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="purchase_order_line.product.name_zh", read_only=True)

    class Meta:
        model = SupplierProformaInvoiceLine
        fields = "__all__"
        read_only_fields = ["supplier_pi"]


class SupplierProformaInvoiceSerializer(serializers.ModelSerializer):
    lines = SupplierProformaInvoiceLineSerializer(many=True)
    purchase_order_number = serializers.CharField(source="purchase_order.number", read_only=True, default="")
    purchase_order_numbers = serializers.SerializerMethodField()
    supplier_name = serializers.SerializerMethodField()
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = SupplierProformaInvoice
        fields = "__all__"
        read_only_fields = ["created_by", "confirmed_at"]

    def get_purchase_order_numbers(self, obj):
        return list(obj.purchase_orders.values_list("number", flat=True)) or ([obj.purchase_order.number] if obj.purchase_order_id else [])

    def get_supplier_name(self, obj):
        order = obj.purchase_orders.select_related("supplier").first() or obj.purchase_order
        return order.supplier.name if order else ""

    def validate(self, attrs):
        orders = list(attrs.get("purchase_orders") or [])
        legacy_order = attrs.get("purchase_order", getattr(self.instance, "purchase_order", None))
        if legacy_order and legacy_order not in orders:
            orders.append(legacy_order)
        if not orders and self.instance:
            orders = list(self.instance.purchase_orders.all())
        lines = attrs.get("lines", [])
        order_ids = {order.pk for order in orders}
        if not order_ids:
            raise serializers.ValidationError({"purchase_orders": "供应商 PI 至少关联一个采购订单。"})
        if len({order.supplier_id for order in orders}) != 1:
            raise serializers.ValidationError({"purchase_orders": "一张供应商 PI 只能关联同一供应商的采购订单。"})
        if any(row["purchase_order_line"].order_id not in order_ids for row in lines):
            raise serializers.ValidationError({"lines": "供应商 PI 明细必须属于所选采购订单集合。"})
        if any(row["quantity"] <= 0 or row["unit_price"] < 0 for row in lines):
            raise serializers.ValidationError({"lines": "PI 数量必须大于零，单价不能为负数。"})
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "PI 币种仅支持 EUR、USD 或 CNY。"})
        attrs["currency"] = currency
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        orders = validated_data.pop("purchase_orders", [])
        record = SupplierProformaInvoice.objects.create(
            created_by=self.context["request"].user, **validated_data
        )
        record.purchase_orders.set(orders or ([record.purchase_order] if record.purchase_order_id else []))
        SupplierProformaInvoiceLine.objects.bulk_create([
            SupplierProformaInvoiceLine(supplier_pi=record, **line) for line in lines
        ])
        return record

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != SupplierProformaInvoice.Status.DRAFT:
            raise serializers.ValidationError("只有草稿供应商 PI 可以修改。")
        lines = validated_data.pop("lines", None)
        orders = validated_data.pop("purchase_orders", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if orders is not None:
            instance.purchase_orders.set(orders)
        if lines is not None:
            instance.lines.all().delete()
            SupplierProformaInvoiceLine.objects.bulk_create([
                SupplierProformaInvoiceLine(supplier_pi=instance, **line) for line in lines
            ])
        return instance


class PurchaseOrderLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    outstanding_quantity = serializers.SerializerMethodField()
    scheduled_quantity = serializers.SerializerMethodField()
    price_variance_percent = serializers.SerializerMethodField()
    price_outside_tolerance = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseOrderLine
        fields = "__all__"
        read_only_fields = ["order", "received_quantity"]

    def validate(self, attrs):
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", 0))
        unit_price = attrs.get("unit_price", getattr(self.instance, "unit_price", 0))
        if quantity <= 0:
            raise serializers.ValidationError({"quantity": "采购数量必须大于 0。"})
        if unit_price < 0:
            raise serializers.ValidationError({"unit_price": "采购单价不能小于 0。"})
        product = attrs.get("product", getattr(self.instance, "product", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs

    def get_outstanding_quantity(self, obj):
        return max(obj.quantity - obj.received_quantity, 0)

    def get_scheduled_quantity(self, obj):
        return sum(
            (
                max(line.quantity - line.received_quantity - line.damaged_quantity - line.shortage_quantity, 0)
                for line in obj.inbound_lines.exclude(shipment__status=InboundShipment.Status.RECEIVED)
            ),
            0,
        )

    def get_price_variance_percent(self, obj):
        if obj.target_unit_price is None or obj.target_unit_price <= 0:
            return None
        return ((obj.unit_price - obj.target_unit_price) / obj.target_unit_price * 100).quantize(Decimal("0.01"))

    def get_price_outside_tolerance(self, obj):
        variance = self.get_price_variance_percent(obj)
        return variance is not None and abs(variance) > obj.price_tolerance_percent


class PurchaseOrderSerializer(serializers.ModelSerializer):
    lines = PurchaseOrderLineSerializer(many=True)
    supplier_code = serializers.CharField(source="supplier.code", read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    total_value = serializers.SerializerMethodField()
    outstanding_value = serializers.SerializerMethodField()
    supplier_email = serializers.CharField(source="supplier.email", read_only=True)
    price_exception_count = serializers.SerializerMethodField()
    shipment_count = serializers.SerializerMethodField()
    supplier_proformas = SupplierProformaInvoiceSerializer(many=True, read_only=True)

    class Meta:
        model = PurchaseOrder
        fields = "__all__"
        read_only_fields = [
            "status", "confirmed_at", "sent_at", "supplier_confirmed_at", "created_at", "updated_at"
        ]

    def get_total_value(self, obj):
        return sum((line.quantity * line.unit_price for line in obj.lines.all()), 0)

    def get_outstanding_value(self, obj):
        return sum(((line.quantity - line.received_quantity) * line.unit_price for line in obj.lines.all()), 0)

    def get_price_exception_count(self, obj):
        serializer = PurchaseOrderLineSerializer()
        return sum(serializer.get_price_outside_tolerance(line) for line in obj.lines.all())

    def get_shipment_count(self, obj):
        return obj.shipments.count()

    def validate(self, attrs):
        currency = attrs.get("currency", getattr(self.instance, "currency", "EUR")).upper()
        rate = attrs.get("exchange_rate_to_eur", getattr(self.instance, "exchange_rate_to_eur", 1))
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "采购币种仅支持 EUR、USD 或 CNY。"})
        if rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "折 EUR 汇率必须大于 0。"})
        attrs["currency"] = currency
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        order = PurchaseOrder.objects.create(**validated_data)
        PurchaseOrderLine.objects.bulk_create([PurchaseOrderLine(order=order, **line) for line in lines])
        return order

    @transaction.atomic
    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        if instance.status != PurchaseOrder.Status.DRAFT and (validated_data or lines is not None):
            raise serializers.ValidationError("只有草稿采购单可以修改。")
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            existing = {line.pk: line for line in instance.lines.all()}
            if {row.get("id") for row in lines} != set(existing):
                raise serializers.ValidationError("采购单明细必须保持完整，不能通过编辑接口增删。")
            for row in lines:
                line = existing[row.pop("id")]
                quantity = row.get("quantity", line.quantity)
                if quantity < line.received_quantity:
                    raise serializers.ValidationError(f"{line.product.sku} 的采购数量不能小于已到货数量。")
                line.quantity = quantity
                line.unit_price = row.get("unit_price", line.unit_price)
                line.target_unit_price = row.get("target_unit_price", line.target_unit_price)
                line.price_tolerance_percent = row.get("price_tolerance_percent", line.price_tolerance_percent)
                line.supplier_sku = row.get("supplier_sku", line.supplier_sku)
                line.previous_sku = row.get("previous_sku", line.previous_sku)
                line.save(update_fields=[
                    "quantity", "unit_price", "target_unit_price", "price_tolerance_percent",
                    "supplier_sku", "previous_sku",
                ])
        return instance


class InboundShipmentLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    product_sku = serializers.CharField(write_only=True, required=False)
    purchase_order_number = serializers.CharField(source="purchase_order_line.order.number", read_only=True)
    class Meta:
        model = InboundShipmentLine
        fields = "__all__"
        read_only_fields = ["shipment", "received_quantity", "damaged_quantity", "shortage_quantity", "received_date"]
        extra_kwargs = {"product": {"required": False}}

    def validate(self, attrs):
        sku = attrs.pop("product_sku", "")
        if not attrs.get("product") and sku:
            from catalog.models import Product
            try:
                attrs["product"] = Product.objects.get(sku=sku)
            except Product.DoesNotExist as exc:
                raise serializers.ValidationError({"product_sku": "SKU 不存在。"}) from exc
        if not attrs.get("product"):
            raise serializers.ValidationError({"product": "商品不能为空。"})
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(attrs["product"], quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class InboundReceiptLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="shipment_line.product.sku", read_only=True)

    class Meta:
        model = InboundReceiptLine
        fields = "__all__"


class InboundReceiptSerializer(serializers.ModelSerializer):
    lines = InboundReceiptLineSerializer(many=True, read_only=True)
    received_by_name = serializers.CharField(source="received_by.username", read_only=True, allow_null=True)
    number = serializers.SerializerMethodField()
    shipment_reference = serializers.CharField(source="shipment.reference", read_only=True)

    def get_number(self, obj):
        return f"RCV-{obj.receipt_date:%Y%m%d}-{obj.pk}"

    class Meta:
        model = InboundReceipt
        fields = "__all__"


class InboundReceiptLineInputSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    received_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0)
    damaged_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0, default=0)
    variance_reason = serializers.CharField(max_length=255, allow_blank=True, required=False, default="")


class InboundReceiptRequestSerializer(serializers.Serializer):
    lines = InboundReceiptLineInputSerializer(many=True)
    complete = serializers.BooleanField(default=False)
    receipt_date = serializers.DateField(required=False, allow_null=True)
    notes = serializers.CharField(allow_blank=True, required=False, default="")

    def validate_lines(self, value):
        from .models import InboundShipmentLine

        line_ids = [item["id"] for item in value]
        shipment_lines = {
            line.pk: line
            for line in InboundShipmentLine.objects.filter(pk__in=line_ids).select_related("product")
        }
        for item in value:
            line = shipment_lines.get(item["id"])
            if not line:
                continue
            for field in ("received_quantity", "damaged_quantity"):
                error = validate_product_quantity(line.product, item[field], field_name=field)
                if error:
                    raise serializers.ValidationError({item["id"]: error})
        return value


class InboundShipmentSerializer(serializers.ModelSerializer):
    lines = InboundShipmentLineSerializer(many=True)
    receipts = InboundReceiptSerializer(many=True, read_only=True)
    target_location_code = serializers.CharField(source="target_location.code", read_only=True, allow_null=True)
    receiving_bin_code = serializers.CharField(source="receiving_bin.code", read_only=True, allow_null=True)

    class Meta:
        model = InboundShipment
        fields = "__all__"
        read_only_fields = ["legacy_direct_posting", "putaway_generated_at"]

    def validate(self, attrs):
        target = attrs.get("target_location", getattr(self.instance, "target_location", None))
        receiving_bin = attrs.get("receiving_bin", getattr(self.instance, "receiving_bin", None))
        if receiving_bin:
            if not receiving_bin.active or not receiving_bin.zone.location.active:
                raise serializers.ValidationError({"receiving_bin": "收货暂存库位已停用。"})
            if receiving_bin.zone.location.kind != InventoryLocation.Kind.INTERNAL:
                raise serializers.ValidationError({"receiving_bin": "收货暂存库位必须属于内部仓库。"})
            if target and receiving_bin.zone.location_id != target.pk:
                raise serializers.ValidationError({"receiving_bin": "收货暂存库位必须属于目标仓库。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        purchase_orders = validated_data.pop("purchase_orders", [])
        validated_data["legacy_direct_posting"] = False
        shipment = InboundShipment.objects.create(**validated_data)
        shipment.purchase_orders.set(purchase_orders)
        InboundShipmentLine.objects.bulk_create([InboundShipmentLine(shipment=shipment, **line) for line in lines])
        return shipment

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status == InboundShipment.Status.RECEIVED:
            raise serializers.ValidationError("已入库的在途批次不可修改。")
        lines = validated_data.pop("lines", None)
        purchase_orders = validated_data.pop("purchase_orders", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if purchase_orders is not None:
            instance.purchase_orders.set(purchase_orders)
        if lines is not None:
            instance.lines.all().delete()
            InboundShipmentLine.objects.bulk_create([InboundShipmentLine(shipment=instance, **line) for line in lines])
        return instance


class ReplenishmentPurchaseAllocationSerializer(serializers.ModelSerializer):
    purchase_order_number = serializers.CharField(
        source="purchase_order_line.order.number", read_only=True
    )
    supplier_name = serializers.CharField(
        source="purchase_order_line.order.supplier.name", read_only=True
    )

    class Meta:
        model = ReplenishmentPurchaseAllocation
        fields = "__all__"
        read_only_fields = ["replenishment_line"]


class ReplenishmentLineSerializer(serializers.ModelSerializer):
    purchase_allocations = ReplenishmentPurchaseAllocationSerializer(many=True, read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    base_sku = serializers.SerializerMethodField()
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    category_name = serializers.CharField(source="product.category_name", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    supplier_code = serializers.CharField(source="supplier.code", read_only=True, allow_null=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, allow_null=True)
    purchase_price = serializers.DecimalField(
        source="product.purchase_price", max_digits=14, decimal_places=4, read_only=True
    )
    effective_quantity = serializers.SerializerMethodField()
    case_count = serializers.SerializerMethodField()
    purchase_value = serializers.SerializerMethodField()
    is_ready = serializers.SerializerMethodField()
    blocking_reasons = serializers.SerializerMethodField()
    purchase_order_number = serializers.CharField(source="purchase_order_line.order.number", read_only=True, allow_null=True)

    class Meta:
        model = ReplenishmentLine
        fields = "__all__"
        read_only_fields = [field.name for field in ReplenishmentLine._meta.fields]

    def get_base_sku(self, obj):
        return obj.product.source_reference or obj.product.sku

    def get_effective_quantity(self, obj):
        return obj.adjusted_quantity if obj.adjusted_quantity is not None else obj.recommended_quantity

    def get_case_count(self, obj):
        quantity = self.get_effective_quantity(obj)
        return quantity / obj.pack_quantity if obj.pack_quantity else None

    def get_purchase_value(self, obj):
        return self.get_effective_quantity(obj) * obj.product.purchase_price

    def get_blocking_reasons(self, obj):
        reasons = []
        if obj.status != ReplenishmentLine.Status.SUGGESTED:
            reasons.append(obj.reason or "当前状态不可采购")
        if not obj.supplier_id:
            reasons.append("缺少供应商")
        if obj.product.purchase_price <= 0:
            reasons.append("缺少有效采购价")
        if obj.pack_quantity <= 0:
            reasons.append("整箱数量无效")
        quantity = self.get_effective_quantity(obj)
        if obj.pack_quantity > 0 and (quantity <= 0 or quantity % obj.pack_quantity != 0):
            reasons.append("采购数量不是整箱整数倍")
        return reasons

    def get_is_ready(self, obj):
        return not self.get_blocking_reasons(obj)


class ReplenishmentRunSerializer(serializers.ModelSerializer):
    lines = ReplenishmentLineSerializer(many=True, read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    is_current = serializers.SerializerMethodField()
    is_stale = serializers.SerializerMethodField()
    summary = serializers.SerializerMethodField()

    class Meta:
        model = ReplenishmentRun
        fields = "__all__"
        read_only_fields = [field.name for field in ReplenishmentRun._meta.fields]

    def get_is_current(self, obj):
        return not ReplenishmentRun.objects.filter(created_at__gt=obj.created_at).exists()

    def get_is_stale(self, obj):
        return self.get_is_current(obj) and replenishment_run_is_stale(obj)

    def get_summary(self, obj):
        lines = list(obj.lines.all())
        selected = [
            line for line in lines
            if line.status == ReplenishmentLine.Status.SUGGESTED and line.selected_for_purchase
        ]
        selected_units = sum(
            (line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity)
            for line in selected
        )
        selected_cases = sum(
            (
                (line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity)
                / line.pack_quantity
            )
            for line in selected if line.pack_quantity
        )
        selected_value = sum(
            (
                (line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity)
                * line.product.purchase_price
            )
            for line in selected
        )
        return {
            "suggested_count": sum(line.status == ReplenishmentLine.Status.SUGGESTED for line in lines),
            "exception_count": sum(line.status == ReplenishmentLine.Status.EXCEPTION for line in lines),
            "excluded_count": sum(line.status == ReplenishmentLine.Status.EXCLUDED for line in lines),
            "selected_count": len(selected),
            "recommended_units": sum(
                line.recommended_quantity
                for line in lines if line.status == ReplenishmentLine.Status.SUGGESTED
            ),
            "selected_units": selected_units,
            "selected_cases": selected_cases,
            "selected_value": selected_value,
            "supplier_count": len({line.supplier_id for line in selected if line.supplier_id}),
        }


class ReplenishmentRunListSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    line_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = ReplenishmentRun
        fields = [
            "id", "status", "status_label", "line_count", "notes",
            "created_at", "updated_at", "created_by", "approved_by", "approved_at",
        ]
        read_only_fields = fields


class InboundImportRowSerializer(serializers.ModelSerializer):
    class Meta:
        model = InboundImportRow
        fields = "__all__"
        read_only_fields = ["batch"]


class InboundImportBatchSerializer(serializers.ModelSerializer):
    rows = InboundImportRowSerializer(many=True, read_only=True)

    class Meta:
        model = InboundImportBatch
        fields = "__all__"
        read_only_fields = ["status", "total_rows", "valid_rows", "error_rows", "uploaded_by"]


class InboundImportBatchListSerializer(serializers.ModelSerializer):
    class Meta:
        model = InboundImportBatch
        fields = [
            "id", "original_filename", "status", "total_rows", "valid_rows", "error_rows",
            "inventory_posting_enabled", "created_at", "updated_at", "uploaded_by",
        ]
        read_only_fields = fields


def validate_product_quantity_precision(product, quantity):
    error = validate_product_quantity(product, quantity)
    if error:
        raise serializers.ValidationError(error)

class FactoryInventorySnapshotSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, default="")

    class Meta:
        model = FactoryInventorySnapshot
        fields = "__all__"


class FactoryInventoryVerificationSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="source_snapshot.product.sku", read_only=True)
    product_name = serializers.CharField(source="source_snapshot.product.name_zh", read_only=True)
    supplier_name = serializers.CharField(source="source_snapshot.supplier.name", read_only=True, default="")
    verified_by_name = serializers.CharField(source="verified_by.username", read_only=True, default="")

    class Meta:
        model = FactoryInventoryVerification
        fields = "__all__"
        read_only_fields = ["source_snapshot", "original_quantity", "quantity_difference", "verified_by", "adjustment_movement"]


class FactoryInventoryVerificationRequestSerializer(serializers.Serializer):
    verified_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0"))
    verification_date = serializers.DateField()
    evidence_reference = serializers.CharField(min_length=3, max_length=160, trim_whitespace=True)
    notes = serializers.CharField(min_length=3, max_length=2000, trim_whitespace=True)

    def validate_verified_quantity(self, value):
        snapshot = self.context["snapshot"]
        validate_product_quantity_precision(snapshot.product, value)
        return value


class FactoryInventoryDocumentLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)

    class Meta:
        model = FactoryInventoryDocumentLine
        fields = "__all__"
        read_only_fields = ["document"]

    def validate_quantity_delta(self, value):
        if value == 0:
            raise serializers.ValidationError("工厂库存变动数量不能为零。")
        return value


class FactoryInventoryDocumentSerializer(serializers.ModelSerializer):
    lines = FactoryInventoryDocumentLineSerializer(many=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    purchase_order_number = serializers.CharField(source="purchase_order.number", read_only=True)
    inbound_shipment_reference = serializers.CharField(source="inbound_shipment.reference", read_only=True)
    container_number = serializers.CharField(source="inbound_shipment.container_number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    document_type_label = serializers.CharField(source="get_document_type_display", read_only=True)

    class Meta:
        model = FactoryInventoryDocument
        fields = "__all__"
        read_only_fields = ["status", "created_by", "posted_by", "posted_at", "cancelled_by", "cancelled_at"]

    def validate(self, attrs):
        document_type = attrs.get("document_type", getattr(self.instance, "document_type", None))
        supplier = attrs.get("supplier", getattr(self.instance, "supplier", None))
        purchase_order = attrs.get("purchase_order", getattr(self.instance, "purchase_order", None))
        inbound_shipment = attrs.get("inbound_shipment", getattr(self.instance, "inbound_shipment", None))
        lines = attrs.get("lines")
        if lines is None and self.instance:
            lines = [{
                "product": line.product,
                "purchase_order_line": line.purchase_order_line,
                "inventory_type": line.inventory_type,
                "quantity_delta": line.quantity_delta,
                "expected_completion_date": line.expected_completion_date,
                "notes": line.notes,
            } for line in self.instance.lines.select_related("product", "purchase_order_line")]
        if not lines:
            raise serializers.ValidationError({"lines": "工厂库存单至少需要一条明细。"})
        purchase_orders = attrs.get("purchase_orders")
        if purchase_orders is None:
            purchase_orders = list(self.instance.purchase_orders.all()) if self.instance else []
        if purchase_order and purchase_order not in purchase_orders:
            purchase_orders = [*purchase_orders, purchase_order]
        if document_type == FactoryInventoryDocument.DocumentType.RECEIPT and not purchase_orders:
            raise serializers.ValidationError({"purchase_orders": "国内入库单至少关联一个采购订单。"})
        if any(order.supplier_id != supplier.pk for order in purchase_orders):
            raise serializers.ValidationError({"purchase_orders": "国内入库单只能合并同一供应商的采购订单。"})
        selected_order_ids = {order.pk for order in purchase_orders}
        if document_type == FactoryInventoryDocument.DocumentType.RECEIPT:
            ownership = attrs.get("ownership_status", getattr(self.instance, "ownership_status", None))
            transfer_date = attrs.get("title_transfer_date", getattr(self.instance, "title_transfer_date", None))
            evidence = attrs.get("title_evidence_reference", getattr(self.instance, "title_evidence_reference", ""))
            if ownership != FactoryProductionTask.OwnershipStatus.COMPANY_OWNED:
                raise serializers.ValidationError({"ownership_status": "只有已转移为公司所有的货物才能计入国内库存。"})
            if not transfer_date or not str(evidence).strip():
                raise serializers.ValidationError({"title_evidence_reference": "公司所有库存必须填写权属转移日期和凭证编号。"})
        if document_type == FactoryInventoryDocument.DocumentType.DISPATCH and not inbound_shipment:
            raise serializers.ValidationError({"inbound_shipment": "国内发出单必须关联在途批次或柜号。"})
        if inbound_shipment and inbound_shipment.status in {
            InboundShipment.Status.ARRIVED,
            InboundShipment.Status.PARTIALLY_RECEIVED,
            InboundShipment.Status.RECEIVED,
        }:
            raise serializers.ValidationError({"inbound_shipment": "已到港或已收货的在途批次不能再关联国内发出单。"})
        if inbound_shipment and supplier and inbound_shipment.purchase_orders.exists() and not inbound_shipment.purchase_orders.filter(
            supplier=supplier
        ).exists():
            raise serializers.ValidationError({"inbound_shipment": "在途批次中的采购订单不包含所选供应商。"})
        if purchase_order and supplier and purchase_order.supplier_id != supplier.pk:
            raise serializers.ValidationError({"purchase_order": "采购订单与所选供应商不一致。"})
        seen = set()
        completion_totals = {}
        for row in lines:
            po_line = row.get("purchase_order_line")
            key = (
                row["product"].pk, row["inventory_type"],
                po_line.pk if document_type == FactoryInventoryDocument.DocumentType.RECEIPT and po_line else None,
            )
            if key in seen:
                raise serializers.ValidationError({"lines": "同一采购行和库存类型在单据中只能出现一次。"})
            seen.add(key)
            if po_line and po_line.order_id not in selected_order_ids:
                raise serializers.ValidationError({"lines": "明细采购行不属于所选采购订单集合。"})
            if po_line and po_line.product_id != row["product"].pk:
                raise serializers.ValidationError({"lines": "明细商品与采购订单行商品不一致。"})
            task = row.get("production_task")
            if task and (task.purchase_order_line_id != getattr(po_line, "pk", None) or task.purchase_order_line.product_id != row["product"].pk):
                raise serializers.ValidationError({"lines": "生产任务、采购行与商品不一致。"})
            shipment_line = row.get("inbound_shipment_line")
            if document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                if not shipment_line:
                    raise serializers.ValidationError({"lines": "国内发出必须逐行关联在途货物明细。"})
                if not inbound_shipment or shipment_line.shipment_id != inbound_shipment.pk or shipment_line.product_id != row["product"].pk:
                    raise serializers.ValidationError({"lines": "发运明细与所选在途批次或商品不一致。"})
            quantity = row["quantity_delta"]
            validate_product_quantity_precision(row["product"], abs(quantity))
            if document_type == FactoryInventoryDocument.DocumentType.RECEIPT and quantity <= 0:
                raise serializers.ValidationError({"lines": "国内入库数量必须大于零。"})
            if document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                if row["inventory_type"] != FactoryInventorySnapshot.InventoryType.FINISHED or quantity >= 0:
                    raise serializers.ValidationError({"lines": "国内发出只能减少国内成品库存。"})
            if document_type == FactoryInventoryDocument.DocumentType.COMPLETION:
                totals = completion_totals.setdefault(row["product"].pk, {"wip": Decimal("0"), "finished": Decimal("0")})
                totals[row["inventory_type"]] += quantity
        if document_type == FactoryInventoryDocument.DocumentType.COMPLETION:
            for totals in completion_totals.values():
                if totals["wip"] >= 0 or totals["finished"] <= 0 or totals["wip"] + totals["finished"] != 0:
                    raise serializers.ValidationError({"lines": "在制转成品必须按同一商品等量减少在制品并增加成品。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        purchase_orders = validated_data.pop("purchase_orders", [])
        document = FactoryInventoryDocument.objects.create(
            created_by=self.context["request"].user, **validated_data
        )
        document.purchase_orders.set(purchase_orders or ([document.purchase_order] if document.purchase_order_id else []))
        FactoryInventoryDocumentLine.objects.bulk_create([
            FactoryInventoryDocumentLine(document=document, **line) for line in lines
        ])
        return document

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != FactoryInventoryDocument.Status.DRAFT:
            raise serializers.ValidationError("只有草稿工厂库存单可以修改。")
        lines = validated_data.pop("lines", None)
        purchase_orders = validated_data.pop("purchase_orders", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if purchase_orders is not None:
            instance.purchase_orders.set(purchase_orders)
        if lines is not None:
            instance.lines.all().delete()
            FactoryInventoryDocumentLine.objects.bulk_create([
                FactoryInventoryDocumentLine(document=instance, **line) for line in lines
            ])
        return instance


class SupplierFactorySiteSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)

    class Meta:
        model = SupplierFactorySite
        fields = "__all__"


class FactoryProductionUpdateSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, allow_null=True)
    factory_site_name = serializers.CharField(source="factory_site.name", read_only=True, allow_null=True)
    class Meta:
        model = FactoryProductionUpdate
        fields = "__all__"
        read_only_fields = ["task", "created_by", "created_at", "updated_at"]

class FactoryProductionTaskSerializer(serializers.ModelSerializer):
    purchase_order = serializers.CharField(source="purchase_order_line.order.number", read_only=True)
    purchase_order_status = serializers.CharField(source="purchase_order_line.order.status", read_only=True)
    supplier = serializers.IntegerField(source="purchase_order_line.order.supplier_id", read_only=True)
    supplier_name = serializers.CharField(source="purchase_order_line.order.supplier.name", read_only=True)
    product = serializers.IntegerField(source="purchase_order_line.product_id", read_only=True)
    sku = serializers.CharField(source="purchase_order_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="purchase_order_line.product.name_zh", read_only=True)
    base_uom = serializers.CharField(source="purchase_order_line.product.base_uom", read_only=True)
    sales_uom_name = serializers.CharField(source="purchase_order_line.product.sales_uom.name_zh", read_only=True, allow_null=True)
    sales_uom_kind = serializers.CharField(source="purchase_order_line.product.sales_uom.kind", read_only=True, allow_null=True)
    factory_site_name = serializers.CharField(source="factory_site.name", read_only=True, allow_null=True)
    unstarted_quantity = serializers.SerializerMethodField()
    unit_allows_decimals = serializers.SerializerMethodField()
    updates = FactoryProductionUpdateSerializer(many=True, read_only=True)
    class Meta:
        model = FactoryProductionTask
        fields = "__all__"
        read_only_fields = ["purchase_order_line", "planned_quantity", "created_by", "updated_by", "created_at", "updated_at"]
    def get_unstarted_quantity(self,obj):
        allocated=sum((obj.in_production_quantity,obj.completed_quantity,obj.rejected_quantity,obj.staged_quantity,obj.dispatched_quantity),Decimal("0"))
        return max(Decimal("0"),obj.planned_quantity-allocated)
    def get_unit_allows_decimals(self,obj):
        return product_allows_fractional_quantity(obj.purchase_order_line.product)
    def validate(self,attrs):
        instance=self.instance;planned=instance.planned_quantity if instance else Decimal("0");values={}
        for field in ("in_production_quantity","completed_quantity","rejected_quantity","staged_quantity","dispatched_quantity"):
            value=attrs.get(field,getattr(instance,field,Decimal("0")))
            if value<0: raise serializers.ValidationError({field:"数量不能小于零。"})
            values[field]=value
        if sum(values.values(),Decimal("0"))>planned: raise serializers.ValidationError("生产各状态数量合计不能超过采购计划数量。")
        return attrs

class FactoryProductionProgressSerializer(serializers.Serializer):
    STAGE_CHOICES=(("unstarted","未开工"),("in_production","生产中"),("completed","已完工"),("staged","验收待发"),("rejected","不合格"))
    ALLOWED_TRANSITIONS={("unstarted","in_production"),("in_production","completed"),("in_production","rejected"),("completed","staged"),("completed","rejected")}
    report_date=serializers.DateField()
    source_stage=serializers.ChoiceField(choices=STAGE_CHOICES)
    target_stage=serializers.ChoiceField(choices=STAGE_CHOICES)
    quantity=serializers.DecimalField(max_digits=14,decimal_places=3,min_value=Decimal("0.001"))
    factory_site=serializers.PrimaryKeyRelatedField(queryset=SupplierFactorySite.objects.filter(active=True))
    notes=serializers.CharField(required=False,allow_blank=True)
    def validate(self,attrs):
        if (attrs["source_stage"],attrs["target_stage"]) not in self.ALLOWED_TRANSITIONS:
            raise serializers.ValidationError("不允许该生产阶段流转，请按未开工→生产中→已完工→验收待发顺序操作。")
        task=self.context["task"]
        validate_product_quantity_precision(task.purchase_order_line.product,attrs["quantity"])
        if attrs["factory_site"].supplier_id!=task.purchase_order_line.order.supplier_id:
            raise serializers.ValidationError({"factory_site":"生产地点不属于该采购订单供应商。"})
        return attrs

class FactoryOwnershipTransferSerializer(serializers.Serializer):
    ownership_status=serializers.ChoiceField(choices=FactoryProductionTask.OwnershipStatus.choices)
    title_transfer_date=serializers.DateField(required=False,allow_null=True)
    title_evidence_reference=serializers.CharField(required=False,allow_blank=True,max_length=160)
    notes=serializers.CharField(required=False,allow_blank=True)
    def validate(self,attrs):
        if attrs["ownership_status"]==FactoryProductionTask.OwnershipStatus.COMPANY_OWNED and (not attrs.get("title_transfer_date") or not str(attrs.get("title_evidence_reference","")).strip()):
            raise serializers.ValidationError("转为公司所有必须填写权属转移日期和凭证编号。")
        return attrs

class FactoryInventoryMovementSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, allow_null=True)

    class Meta:
        model = FactoryInventoryMovement
        fields = "__all__"
