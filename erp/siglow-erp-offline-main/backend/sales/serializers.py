from datetime import timedelta
from decimal import Decimal
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework import serializers
from catalog.quantity import validate_product_quantity
from .models import (
    CommercialInvoice, CommercialInvoiceLine, CreditNote, CreditNoteAllocation, CreditNoteLine,
    CommissionPolicy, PaymentAllocation, PaymentReceipt, PaymentRefund, ProformaInvoice,
    Promotion, PromotionItem, Quotation, QuotationFollowUp, QuotationLine,
    SalesCommissionAssignment, SalesContract, SalesContractOrder, SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine,
)
from .pricing import resolve_sales_price


def apply_pricing_snapshot(line, *, customer, on_date):
    """Persist pricing/commission provenance without overwriting a negotiated price."""
    resolved = resolve_sales_price(
        product=line["product"], customer=customer, quantity=line.get("quantity", 1), on_date=on_date
    )
    entered_price = Decimal(line.get("unit_price", resolved.unit_price))
    if entered_price == resolved.unit_price:
        line.setdefault("price_source", resolved.price_source)
        if "applied_promotion" not in line:
            line["applied_promotion_id"] = resolved.promotion_id
        line.setdefault("commission_rate", resolved.commission_rate)
        line.setdefault("pricing_trace", resolved.trace)
    else:
        line["price_source"] = "manual"
        line.pop("applied_promotion", None)
        line.pop("applied_promotion_id", None)
        line["commission_rate"] = line["product"].commission_rate
        line["pricing_trace"] = {
            **resolved.trace,
            "selected_source": "manual",
            "selected_price": str(entered_price),
            "recommended_price": str(resolved.unit_price),
        }
    return line


class PromotionItemSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)

    class Meta:
        model = PromotionItem
        fields = "__all__"
        extra_kwargs = {"promotion": {"required": False}}


class CommissionPolicySerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True, default="")
    category_name = serializers.CharField(source="category.name_zh", read_only=True, default="")
    product_sku = serializers.CharField(source="product.sku", read_only=True, default="")

    class Meta:
        model = CommissionPolicy
        fields = "__all__"
        read_only_fields = ["created_by"]

    def validate(self, attrs):
        start = attrs.get("effective_from", getattr(self.instance, "effective_from", None))
        end = attrs.get("effective_until", getattr(self.instance, "effective_until", None))
        if start and end and end < start:
            raise serializers.ValidationError({"effective_until": "失效日期不能早于生效日期。"})
        return attrs


class PromotionSerializer(serializers.ModelSerializer):
    items = PromotionItemSerializer(many=True, required=False)
    category_name = serializers.CharField(source="category.name_zh", read_only=True, default="")
    commission_policy_label = serializers.SerializerMethodField()

    def get_commission_policy_label(self, obj):
        policy = obj.commission_policy
        return f"{policy.code} · V{policy.version} · {policy.commission_rate}%" if policy else "按销售定价策略匹配"

    class Meta:
        model = Promotion
        fields = "__all__"
        extra_kwargs = {"code": {"required": False, "allow_blank": True}}
        read_only_fields = [
            "created_by", "reviewed_by", "reviewed_at", "posted_by", "posted_at",
            "reversed_by", "reversed_at",
        ]

    def validate(self, attrs):
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start and end and end < start:
            raise serializers.ValidationError({"end_date": "结束日期不能早于开始日期。"})
        attrs["commission_rate"] = Decimal("0")
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        items = validated_data.pop("items", [])
        if not str(validated_data.get("code") or "").strip():
            prefix = f"PROMO-{timezone.localdate():%Y%m%d}"
            serial = Promotion.objects.filter(code__startswith=prefix).count() + 1
            code = f"{prefix}-{serial:03d}"
            while Promotion.objects.filter(code=code).exists():
                serial += 1
                code = f"{prefix}-{serial:03d}"
            validated_data["code"] = code
        promotion = Promotion.objects.create(created_by=self.context["request"].user, **validated_data)
        PromotionItem.objects.bulk_create([PromotionItem(promotion=promotion, **item) for item in items])
        return promotion

    @transaction.atomic
    def update(self, instance, validated_data):
        items = validated_data.pop("items", None)
        instance = super().update(instance, validated_data)
        if items is not None:
            instance.items.all().delete()
            PromotionItem.objects.bulk_create([PromotionItem(promotion=instance, **item) for item in items])
        return instance


class SalesOrderLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    product_image = serializers.SerializerMethodField()
    base_uom = serializers.CharField(source="product.base_uom", read_only=True)
    units_per_case = serializers.IntegerField(source="product.units_per_case", read_only=True)
    line_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    reserved_quantity = serializers.SerializerMethodField()
    picked_quantity = serializers.SerializerMethodField()
    shipped_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    invoiced_quantity = serializers.SerializerMethodField()
    remaining_to_ship = serializers.SerializerMethodField()
    remaining_to_invoice = serializers.SerializerMethodField()
    remaining_to_pick = serializers.SerializerMethodField()

    class Meta:
        model = SalesOrderLine
        fields = [
            "id", "product", "sku", "ean", "product_name", "product_image", "base_uom", "units_per_case",
            "description", "quantity", "unit_price", "discount_percent", "vat_rate", "line_total", "vat_amount",
            "reserved_quantity", "picked_quantity", "shipped_quantity", "invoiced_quantity",
            "remaining_to_pick", "remaining_to_ship", "remaining_to_invoice",
        ]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs

    def get_product_image(self, obj):
        if not obj.product.uploaded_image and (obj.product.source_system != "panda" or not obj.product.source_id):
            return ""
        version = int(obj.product.updated_at.timestamp()) if obj.product.updated_at else 0
        return f"/api/v1/products/{obj.product_id}/image/?v={version}"

    def get_reserved_quantity(self, obj):
        now = timezone.now()
        return sum((
            item.quantity for item in obj.reservations.all()
            if item.status == "active" and (item.expires_at is None or item.expires_at > now)
        ), Decimal("0"))

    def get_picked_quantity(self, obj):
        return sum(
            (item.picked_quantity for item in obj.picking_lines.all() if item.picking_list.status != "cancelled"),
            Decimal("0"),
        )

    def get_remaining_to_pick(self, obj):
        requested = sum(
            (item.requested_quantity for item in obj.picking_lines.all() if item.picking_list.status != "cancelled"),
            Decimal("0"),
        )
        return max(obj.quantity - requested, Decimal("0"))

    def get_invoiced_quantity(self, obj):
        return sum(
            (
                line.quantity for line in obj.invoice_lines.all()
                if line.invoice.status in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID]
            ),
            Decimal("0"),
        )

    def get_remaining_to_ship(self, obj):
        return max(obj.quantity - obj.shipped_quantity, Decimal("0"))

    def get_remaining_to_invoice(self, obj):
        return max(obj.shipped_quantity - self.get_invoiced_quantity(obj), Decimal("0"))


class SalesOrderCompactSerializer(serializers.ModelSerializer):
    """Read-only order workspace row without the full nested serializer cost."""

    customer_name = serializers.CharField(source="customer.name", read_only=True)
    customer_code = serializers.CharField(source="customer.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    owner_name = serializers.SerializerMethodField()
    total = serializers.SerializerMethodField()
    vat_total = serializers.SerializerMethodField()
    gross_total = serializers.SerializerMethodField()
    fulfillment = serializers.SerializerMethodField()
    documents = serializers.SerializerMethodField()

    class Meta:
        model = SalesOrder
        fields = [
            "id", "number", "customer", "customer_name", "customer_code", "customer_po",
            "external_order_id", "source", "order_date", "requested_delivery_date", "currency",
            "exchange_rate_to_eur", "status", "status_label", "shipping_address", "payment_terms",
            "delivery_terms", "notes", "sales_owner", "owner_name", "created_by", "confirmed_at",
            "confirmed_by", "approval_status", "hold_reason", "created_at", "updated_at", "total",
            "vat_total", "gross_total", "fulfillment", "documents",
        ]

    @staticmethod
    def _lines(obj):
        return list(obj.lines.all())

    def get_owner_name(self, obj):
        if not obj.sales_owner:
            return ""
        return obj.sales_owner.get_full_name() or obj.sales_owner.username

    @staticmethod
    def _line_total(line):
        return line.quantity * line.unit_price * (
            Decimal("1") - line.discount_percent / Decimal("100")
        )

    def get_total(self, obj):
        return sum((self._line_total(line) for line in self._lines(obj)), Decimal("0"))

    def get_vat_total(self, obj):
        return sum((
            self._line_total(line) * (line.vat_rate or Decimal("0")) / Decimal("100")
            for line in self._lines(obj)
        ), Decimal("0"))

    def get_gross_total(self, obj):
        return self.get_total(obj) + self.get_vat_total(obj)

    def get_fulfillment(self, obj):
        lines = self._lines(obj)
        ordered = sum((line.quantity for line in lines), Decimal("0"))
        now = timezone.now()
        reserved = sum((
            item.quantity
            for line in lines
            for item in line.reservations.all()
            if item.status == "active" and (item.expires_at is None or item.expires_at > now)
        ), Decimal("0"))
        picked = sum((
            item.picked_quantity
            for line in lines
            for item in line.picking_lines.all()
            if item.picking_list.status != "cancelled"
        ), Decimal("0"))
        shipped = sum((
            item.quantity
            for line in lines
            for item in line.delivery_lines.all()
            if item.delivery_note.status == "shipped"
        ), Decimal("0"))
        invoiced = sum((
            item.quantity
            for line in lines
            for item in line.invoice_lines.all()
            if item.invoice.status in [
                SalesInvoice.Status.ISSUED,
                SalesInvoice.Status.PARTIALLY_PAID,
                SalesInvoice.Status.PAID,
            ]
        ), Decimal("0"))
        if obj.status in [SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED]:
            stock_state = "complete"
        elif reserved >= ordered and ordered > 0:
            stock_state = "covered"
        elif reserved > 0:
            stock_state = "partial"
        elif obj.status == SalesOrder.Status.DRAFT:
            stock_state = "unchecked"
        else:
            stock_state = "unallocated"
        return {
            "ordered": ordered,
            "reserved": reserved,
            "picked": picked,
            "shipped": shipped,
            "invoiced": invoiced,
            "remaining": max(ordered - shipped, Decimal("0")),
            "stock_state": stock_state,
            "remaining_to_invoice": max(shipped - invoiced, Decimal("0")),
            "picking_count": len(obj.picking_lists.all()),
        }

    def get_documents(self, obj):
        proformas = list(obj.proformas.all())
        gross_total = self.get_gross_total(obj)
        return {
            "proforma": proformas[0].number if proformas else "",
            "proformas": [
                {
                    "id": item.id,
                    "number": item.number,
                    "status": item.status,
                    "stage_sequence": item.stage_sequence,
                    "version": item.version,
                    "stage_code": item.stage_code,
                    "payment_stage": item.payment_stage,
                    "effective_amount_due": str(
                        item.amount_due if item.amount_due is not None else gross_total
                    ),
                }
                for item in proformas
            ],
            "picking_lists": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.picking_lists.all()
            ],
            "delivery_notes": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.delivery_notes.all()
            ],
            "packing_lists": [
                {
                    "id": item.id,
                    "number": item.number,
                    "status": item.status,
                    "delivery_note_id": item.delivery_note_id,
                }
                for item in obj.packing_lists.all()
            ],
            "contracts": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.contracts.all()
            ],
            "invoices": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.invoices.all()
            ],
        }


class SalesOrderSerializer(serializers.ModelSerializer):
    lines = SalesOrderLineSerializer(many=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    customer_code = serializers.CharField(source="customer.code", read_only=True)
    customer_market = serializers.CharField(source="customer.market", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    owner_name = serializers.SerializerMethodField()
    total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    gross_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    fulfillment = serializers.SerializerMethodField()
    documents = serializers.SerializerMethodField()

    class Meta:
        model = SalesOrder
        fields = "__all__"
        read_only_fields = ["created_by", "status", "confirmed_at", "confirmed_by"]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        if request and request.query_params.get("compact") in {"1", "true", "yes"}:
            self.fields.pop("lines", None)

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("销售订单至少需要一条商品明细。")
        return value

    def get_owner_name(self, obj):
        if not obj.sales_owner:
            return ""
        return obj.sales_owner.get_full_name() or obj.sales_owner.username

    def validate(self, attrs):
        attrs = super().validate(attrs)
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        rate = Decimal(str(attrs.get(
            "exchange_rate_to_eur", getattr(self.instance, "exchange_rate_to_eur", Decimal("1"))
        )))
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "订单币种仅支持 EUR、USD 或 CNY。"})
        if rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "兑 EUR 汇率必须大于 0。"})
        if currency == "EUR" and rate != Decimal("1"):
            raise serializers.ValidationError({"exchange_rate_to_eur": "EUR 订单的兑 EUR 汇率必须为 1。"})
        attrs["currency"] = currency
        return attrs

    def get_fulfillment(self, obj):
        ordered = sum((line.quantity for line in obj.lines.all()), Decimal("0"))
        now = timezone.now()
        reserved = sum(
            (
                item.quantity for line in obj.lines.all() for item in line.reservations.all()
                if item.status == "active" and (item.expires_at is None or item.expires_at > now)
            ),
            Decimal("0"),
        )
        picked = sum(
            (
                item.picked_quantity for line in obj.lines.all() for item in line.picking_lines.all()
                if item.picking_list.status != "cancelled"
            ),
            Decimal("0"),
        )
        shipped = sum((line.shipped_quantity for line in obj.lines.all()), Decimal("0"))
        line_serializer = SalesOrderLineSerializer()
        invoiced = sum((line_serializer.get_invoiced_quantity(line) for line in obj.lines.all()), Decimal("0"))
        if obj.status in [SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED]:
            stock_state = "complete"
        elif reserved >= ordered and ordered > 0:
            stock_state = "covered"
        elif reserved > 0:
            stock_state = "partial"
        elif obj.status == SalesOrder.Status.DRAFT:
            stock_state = "unchecked"
        else:
            stock_state = "unallocated"
        return {
            "ordered": ordered, "reserved": reserved, "picked": picked, "shipped": shipped, "invoiced": invoiced,
            "remaining": max(ordered - shipped, Decimal("0")), "stock_state": stock_state,
            "remaining_to_invoice": max(shipped - invoiced, Decimal("0")),
            "picking_count": obj.picking_lists.count(),
        }

    def get_documents(self, obj):
        return {
            "proforma": obj.proformas.first().number if obj.proformas.exists() else "",
            "proformas": [
                {
                    "id": item.id,
                    "number": item.number,
                    "status": item.status,
                    "stage_sequence": item.stage_sequence,
                    "version": item.version,
                    "stage_code": item.stage_code,
                    "payment_stage": item.payment_stage,
                    "effective_amount_due": str(
                        item.amount_due if item.amount_due is not None else item.order.gross_total
                    ),
                }
                for item in obj.proformas.all()
            ],
            "picking_lists": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.picking_lists.all()
            ],
            "delivery_notes": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.delivery_notes.all()
            ],
            "packing_lists": [
                {"id": item.id, "number": item.number, "status": item.status, "delivery_note_id": item.delivery_note_id}
                for item in obj.packing_lists.all()
            ],
            "contracts": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.contracts.all()
            ],
            "invoices": [
                {"id": item.id, "number": item.number, "status": item.status}
                for item in obj.invoices.all()
            ],
        }

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        user = self.context["request"].user
        validated_data.pop("status", None)
        if not validated_data.get("shipping_address") and validated_data.get("customer"):
            validated_data["shipping_address"] = validated_data["customer"].shipping_address
        validated_data.setdefault("sales_owner", user)
        order = SalesOrder.objects.create(created_by=user, status=SalesOrder.Status.DRAFT, **validated_data)
        created_lines = []
        for line in lines:
            apply_pricing_snapshot(line, customer=order.customer, on_date=order.order_date)
            if line.get("vat_rate") is None:
                line["vat_rate"] = line["product"].vat_rate
            created_lines.append(SalesOrderLine(order=order, **line))
        SalesOrderLine.objects.bulk_create(created_lines)
        return order

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != SalesOrder.Status.DRAFT:
            raise serializers.ValidationError("订单确认后不能直接修改业务内容，请通过履约动作继续处理。")
        lines = validated_data.pop("lines", None)
        validated_data.pop("status", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            created_lines = []
            for line in lines:
                apply_pricing_snapshot(line, customer=instance.customer, on_date=instance.order_date)
                if line.get("vat_rate") is None:
                    line["vat_rate"] = line["product"].vat_rate
                created_lines.append(SalesOrderLine(order=instance, **line))
            SalesOrderLine.objects.bulk_create(created_lines)
        return instance


class ProformaInvoiceSerializer(serializers.ModelSerializer):
    order_number = serializers.CharField(source="order.number", read_only=True)
    customer_name = serializers.CharField(source="order.customer.name", read_only=True)
    currency = serializers.CharField(source="order.currency", read_only=True)
    total = serializers.DecimalField(source="order.total", max_digits=16, decimal_places=4, read_only=True)
    gross_total = serializers.DecimalField(source="order.gross_total", max_digits=16, decimal_places=4, read_only=True)
    paid_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    outstanding_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    effective_amount_due = serializers.SerializerMethodField()
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    can_issue = serializers.BooleanField(read_only=True)
    issue_block_reason = serializers.CharField(read_only=True)

    class Meta:
        model = ProformaInvoice
        fields = "__all__"
        read_only_fields = ["status", "issued_at", "cancelled_at", "revised_from", "version"]

    def get_effective_amount_due(self, obj):
        return obj.amount_due if obj.amount_due is not None else obj.order.gross_total

    def validate(self, attrs):
        instance = self.instance
        if instance and instance.status != ProformaInvoice.Status.DRAFT:
            raise serializers.ValidationError("只有草稿 PI 可以编辑；已签发 PI 必须通过修订生成新版本。")
        order = attrs.get("order", instance.order if instance else None)
        amount_due = attrs.get("amount_due", instance.amount_due if instance else None)
        if order and amount_due is None:
            amount_due = order.gross_total
            attrs["amount_due"] = amount_due
        if amount_due is not None and amount_due <= 0:
            raise serializers.ValidationError({"amount_due": "本阶段应收金额必须大于零。"})
        return attrs


def sync_proforma_payment_status(proforma):
    if not proforma or proforma.status in [ProformaInvoice.Status.DRAFT, ProformaInvoice.Status.CANCELLED]:
        return
    due = proforma.amount_due if proforma.amount_due is not None else proforma.order.gross_total
    paid = proforma.paid_amount
    new_status = (
        ProformaInvoice.Status.PAID if paid >= due
        else ProformaInvoice.Status.PARTIALLY_PAID if paid > 0
        else ProformaInvoice.Status.ISSUED
    )
    if proforma.status != new_status:
        proforma.status = new_status
        proforma.save(update_fields=["status", "updated_at"])


class QuotationLineSerializer(serializers.ModelSerializer):
    sku = serializers.SerializerMethodField()
    ean = serializers.SerializerMethodField()
    product_name = serializers.SerializerMethodField()
    product_image = serializers.SerializerMethodField()
    uom = serializers.SerializerMethodField()
    net_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)

    class Meta:
        model = QuotationLine
        fields = "__all__"
        read_only_fields = [
            "quotation", "sku_snapshot", "ean_snapshot", "product_name_snapshot", "uom_snapshot"
        ]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs

    def get_sku(self, obj):
        return obj.sku_snapshot or obj.product.sku

    def get_ean(self, obj):
        return obj.ean_snapshot or obj.product.ean

    def get_product_name(self, obj):
        return obj.product_name_snapshot or obj.description or obj.product.name_zh

    def get_uom(self, obj):
        return obj.uom_snapshot or obj.product.base_uom

    def get_product_image(self, obj):
        if not obj.product.uploaded_image and (obj.product.source_system != "panda" or not obj.product.source_id):
            return ""
        version = int(obj.product.updated_at.timestamp()) if obj.product.updated_at else 0
        return f"/api/v1/products/{obj.product_id}/image/?v={version}"


class QuotationSerializer(serializers.ModelSerializer):
    lines = QuotationLineSerializer(many=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    language_label = serializers.CharField(source="get_language_display", read_only=True)
    document_number = serializers.CharField(read_only=True)
    approved_by_name = serializers.SerializerMethodField()
    sales_owner_name = serializers.SerializerMethodField()
    subtotal = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    follow_up_count = serializers.IntegerField(source="follow_ups.count", read_only=True)
    latest_follow_up = serializers.SerializerMethodField()
    generated_documents = serializers.SerializerMethodField()

    class Meta:
        model = Quotation
        fields = "__all__"
        read_only_fields = [
            "created_by", "converted_order", "status", "version", "revised_from", "approved_by", "approved_at", "sent_at",
            "customer_name_snapshot", "customer_vat_snapshot", "billing_address_snapshot", "shipping_address_snapshot",
        ]

    def get_approved_by_name(self, obj):
        if not obj.approved_by:
            return ""
        return obj.approved_by.get_full_name() or obj.approved_by.username

    def get_sales_owner_name(self, obj):
        if not obj.sales_owner:
            return ""
        return obj.sales_owner.get_full_name() or obj.sales_owner.username

    def get_latest_follow_up(self, obj):
        follow_up = obj.follow_ups.first()
        return QuotationFollowUpSerializer(follow_up).data if follow_up else None

    def get_generated_documents(self, obj):
        contract = obj.contracts.order_by("id").first()
        packing = obj.packing_lists.order_by("id").first()
        return {
            "contract": {"id": contract.id, "number": contract.number} if contract else None,
            "commercial_invoice": {"id": obj.commercial_invoice.id, "number": obj.commercial_invoice.number} if hasattr(obj, "commercial_invoice") else None,
            "packing_list": {"id": packing.id, "number": packing.number} if packing else None,
            "order": {"id": obj.converted_order.id, "number": obj.converted_order.number} if obj.converted_order_id else None,
        }

    def validate(self, attrs):
        if self.instance and self.instance.status != Quotation.Status.DRAFT:
            raise serializers.ValidationError("只有草稿报价单可以修改；正式报价需要创建新版本。")
        issue_date = attrs.get("issue_date", getattr(self.instance, "issue_date", None))
        valid_until = attrs.get("valid_until", getattr(self.instance, "valid_until", None))
        if issue_date and valid_until and valid_until < issue_date:
            raise serializers.ValidationError({"valid_until": "有效期不能早于报价日期。"})
        return attrs

    @staticmethod
    def _line_with_snapshot(line):
        product = line["product"]
        return {
            **line,
            "sku_snapshot": product.sku,
            "ean_snapshot": product.ean,
            "product_name_snapshot": line.get("description") or product.name_zh,
            "uom_snapshot": product.base_uom,
        }

    @staticmethod
    def _customer_snapshots(customer):
        return {
            "customer_name_snapshot": customer.name,
            "customer_vat_snapshot": customer.vat_number,
            "billing_address_snapshot": customer.billing_address,
            "shipping_address_snapshot": customer.shipping_address,
        }

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        customer = validated_data["customer"]
        issue_date = validated_data["issue_date"]
        validated_data.setdefault("sales_owner", self.context["request"].user)
        quotation = Quotation.objects.create(
            created_by=self.context["request"].user,
            **self._customer_snapshots(customer),
            **validated_data,
        )
        QuotationLine.objects.bulk_create([
            QuotationLine(
                quotation=quotation,
                **self._line_with_snapshot(apply_pricing_snapshot(line, customer=customer, on_date=issue_date)),
            ) for line in lines
        ])
        return quotation

    @transaction.atomic
    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            QuotationLine.objects.bulk_create([
                QuotationLine(
                    quotation=instance,
                    **self._line_with_snapshot(
                        apply_pricing_snapshot(line, customer=instance.customer, on_date=instance.issue_date)
                    ),
                ) for line in lines
            ])
        return instance


class QuotationFollowUpSerializer(serializers.ModelSerializer):
    stage_label = serializers.CharField(source="get_stage_display", read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = QuotationFollowUp
        fields = "__all__"
        read_only_fields = ["quotation", "created_by", "created_at", "updated_at"]

    def get_created_by_name(self, obj):
        return obj.created_by.get_full_name() or obj.created_by.username if obj.created_by else "系统"


class CommercialInvoiceLineSerializer(serializers.ModelSerializer):
    net_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)

    class Meta:
        model = CommercialInvoiceLine
        fields = "__all__"
        read_only_fields = ["invoice"]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class CommercialInvoiceSerializer(serializers.ModelSerializer):
    lines = CommercialInvoiceLineSerializer(many=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    quotation_number = serializers.CharField(source="quotation.document_number", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    subtotal = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)

    class Meta:
        model = CommercialInvoice
        fields = "__all__"
        read_only_fields = [
            "quotation", "order", "customer", "customer_name_snapshot", "billing_address_snapshot",
            "shipping_address_snapshot", "customer_vat_snapshot", "currency", "incoterm", "payment_terms",
            "status", "created_by",
        ]

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != CommercialInvoice.Status.DRAFT:
            raise serializers.ValidationError("只有商业发票草稿可以修改。")
        lines = validated_data.pop("lines", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            CommercialInvoiceLine.objects.bulk_create([
                CommercialInvoiceLine(invoice=instance, **line) for line in lines
            ])
        return instance


class SalesContractSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    quotation_number = serializers.CharField(source="quotation.number", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    linked_orders = serializers.SerializerMethodField()
    fulfillment = serializers.SerializerMethodField()
    blockers = serializers.SerializerMethodField()
    next_action = serializers.SerializerMethodField()

    class Meta:
        model = SalesContract
        fields = "__all__"
        read_only_fields = [
            "created_by", "status", "signed_at", "activated_at", "completed_at",
            "terminated_at", "termination_reason",
        ]

    def _orders(self, obj):
        orders = [link.order for link in obj.order_links.all()]
        if obj.order_id and all(order.id != obj.order_id for order in orders):
            orders.append(obj.order)
        return orders

    def get_linked_orders(self, obj):
        return [
            {"id": order.id, "number": order.number, "status": order.status,
             "gross_total": order.gross_total}
            for order in self._orders(obj)
        ]

    def get_fulfillment(self, obj):
        orders = self._orders(obj)
        ordered = sum((line.quantity for order in orders for line in order.lines.all()), Decimal("0"))
        shipped = sum((line.shipped_quantity for order in orders for line in order.lines.all()), Decimal("0"))
        invoices = [invoice for order in orders for invoice in order.invoices.all() if invoice.status != SalesInvoice.Status.CANCELLED]
        invoiced = sum((invoice.total for invoice in invoices), Decimal("0"))
        paid = sum((invoice.paid_amount for invoice in invoices), Decimal("0"))
        return {
            "orders": len(orders), "ordered_quantity": ordered, "shipped_quantity": shipped,
            "contract_value": obj.contract_value, "invoiced_amount": invoiced,
            "paid_amount": paid, "outstanding_amount": max(invoiced - paid, Decimal("0")),
        }

    def get_blockers(self, obj):
        blockers = []
        orders = self._orders(obj)
        if obj.status == SalesContract.Status.DRAFT:
            if not obj.payment_terms.strip(): blockers.append("缺少付款条件")
            if not obj.delivery_terms.strip(): blockers.append("缺少交付条款")
            if obj.contract_value <= 0: blockers.append("合同金额必须大于零")
        if obj.status == SalesContract.Status.ACTIVE:
            if not orders: blockers.append("尚未关联销售订单")
            for order in orders:
                if order.status not in [SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED, SalesOrder.Status.CANCELLED]:
                    blockers.append(f"订单 {order.number} 尚未完成交付")
                open_invoices = order.invoices.exclude(status=SalesInvoice.Status.CANCELLED)
                if order.status != SalesOrder.Status.CANCELLED and not open_invoices.exists():
                    blockers.append(f"订单 {order.number} 尚未开票")
                elif open_invoices.exclude(status=SalesInvoice.Status.PAID).exists():
                    blockers.append(f"订单 {order.number} 尚未结清")
        return blockers

    def get_next_action(self, obj):
        if obj.status == SalesContract.Status.DRAFT: return "提交签署"
        if obj.status == SalesContract.Status.PENDING_SIGNATURE: return "确认签署并生效"
        if obj.status == SalesContract.Status.ACTIVE:
            return self.get_blockers(obj)[0] if self.get_blockers(obj) else "完成合同"
        return "查看归档"

    def validate(self, attrs):
        start_date = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end_date = attrs.get("end_date", getattr(self.instance, "end_date", None))
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        quotation = attrs.get("quotation", getattr(self.instance, "quotation", None))
        order = attrs.get("order", getattr(self.instance, "order", None))
        if start_date and end_date and end_date < start_date:
            raise serializers.ValidationError({"end_date": "结束日期不能早于开始日期。"})
        if quotation and customer and quotation.customer_id != customer.id:
            raise serializers.ValidationError({"quotation": "报价单客户与合同客户不一致。"})
        if order and customer and order.customer_id != customer.id:
            raise serializers.ValidationError({"order": "订单客户与合同客户不一致。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        order = validated_data.get("order")
        contract = SalesContract.objects.create(created_by=self.context["request"].user, **validated_data)
        if order:
            SalesContractOrder.objects.get_or_create(
                contract=contract, order=order, defaults={"linked_by": self.context["request"].user}
            )
        return contract

    def update(self, instance, validated_data):
        if instance.status != SalesContract.Status.DRAFT:
            raise serializers.ValidationError("只有草稿合同可以修改；生效后的变更应通过补充协议处理。")
        return super().update(instance, validated_data)


class SalesInvoiceLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    net_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    returned_quantity = serializers.SerializerMethodField()
    returnable_quantity = serializers.SerializerMethodField()

    class Meta:
        model = SalesInvoiceLine
        fields = "__all__"
        read_only_fields = ["invoice"]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs

    def get_returned_quantity(self, obj):
        from inventory.models import SalesReturn
        total = obj.return_lines.exclude(
            sales_return__status=SalesReturn.Status.CANCELLED
        ).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
        return str(total)

    def get_returnable_quantity(self, obj):
        return str(max(obj.quantity - Decimal(self.get_returned_quantity(obj)), Decimal("0")))


class SalesInvoiceSerializer(serializers.ModelSerializer):
    lines = SalesInvoiceLineSerializer(many=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    delivery_note_number = serializers.CharField(source="delivery_note.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    sdi_status_label = serializers.CharField(source="get_sdi_status_display", read_only=True)
    subtotal = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    paid_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    credited_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    settled_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    outstanding_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    sdi_submission_deadline = serializers.DateField(read_only=True)

    class Meta:
        model = SalesInvoice
        fields = "__all__"
        read_only_fields = [
            "created_by", "status", "sdi_status", "sdi_external_id", "sdi_last_error",
            "sdi_submitted_at", "sdi_receipt_at", "reviewed_by", "reviewed_at",
            "review_note", "issued_by", "issued_at", "sdi_prepared_by",
        ]

    def validate(self, attrs):
        invoice_date = attrs.get("invoice_date", getattr(self.instance, "invoice_date", None))
        due_date = attrs.get("due_date", getattr(self.instance, "due_date", None))
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        order = attrs.get("order", getattr(self.instance, "order", None))
        delivery_note = attrs.get("delivery_note", getattr(self.instance, "delivery_note", None))
        currency = attrs.get("currency", getattr(self.instance, "currency", "EUR"))
        exchange_rate = attrs.get(
            "exchange_rate_to_eur",
            getattr(self.instance, "exchange_rate_to_eur", Decimal("1")),
        )
        if exchange_rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "兑 EUR 汇率必须大于 0。"})
        if currency == "EUR" and exchange_rate != Decimal("1"):
            raise serializers.ValidationError({"exchange_rate_to_eur": "EUR 单据的兑 EUR 汇率必须为 1。"})
        sdi_document_type = attrs.get(
            "sdi_document_type",
            getattr(self.instance, "sdi_document_type", SalesInvoice.SdiDocumentType.IMMEDIATE),
        )
        if not self.instance and "sdi_document_type" not in self.initial_data and delivery_note:
            sdi_document_type = SalesInvoice.SdiDocumentType.DEFERRED
            attrs["sdi_document_type"] = sdi_document_type
        if sdi_document_type == SalesInvoice.SdiDocumentType.DEFERRED and not delivery_note:
            raise serializers.ValidationError({"delivery_note": "TD24 延迟发票必须关联 DDT。"})
        if not attrs.get("operation_date"):
            attrs["operation_date"] = delivery_note.issue_date if delivery_note else invoice_date
        if invoice_date and due_date and due_date < invoice_date:
            raise serializers.ValidationError({"due_date": "到期日不能早于发票日期。"})
        if order and customer and order.customer_id != customer.id:
            raise serializers.ValidationError({"order": "订单客户与发票客户不一致。"})
        if delivery_note and customer and delivery_note.order.customer_id != customer.id:
            raise serializers.ValidationError({"delivery_note": "DDT 客户与发票客户不一致。"})
        if delivery_note and order and delivery_note.order_id != order.id:
            raise serializers.ValidationError({"delivery_note": "DDT 不属于所选销售订单。"})
        lines = attrs.get("lines", [])
        for line in lines:
            order_line = line.get("order_line")
            delivery_line = line.get("delivery_note_line")
            product = line.get("product")
            if order_line and order and order_line.order_id != order.id:
                raise serializers.ValidationError({"lines": "发票订单行不属于所选销售订单。"})
            if delivery_line and delivery_note and delivery_line.delivery_note_id != delivery_note.id:
                raise serializers.ValidationError({"lines": "发票DDT行不属于所选DDT。"})
            if order_line and product and order_line.product_id != product.id:
                raise serializers.ValidationError({"lines": "发票商品与订单行不一致。"})
            if delivery_line and product and delivery_line.product_id != product.id:
                raise serializers.ValidationError({"lines": "发票商品与DDT行不一致。"})
            if delivery_note and not delivery_line:
                raise serializers.ValidationError({"lines": "关联DDT的发票明细必须选择对应DDT行。"})
            if order and not order_line:
                raise serializers.ValidationError({"lines": "关联订单的发票明细必须选择对应订单行。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        if not validated_data.get("due_date"):
            customer = validated_data["customer"]
            validated_data["due_date"] = validated_data["invoice_date"] + timedelta(days=customer.payment_terms_days)
        invoice = SalesInvoice.objects.create(created_by=self.context["request"].user, **validated_data)
        SalesInvoiceLine.objects.bulk_create([SalesInvoiceLine(invoice=invoice, **line) for line in lines])
        return invoice

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != SalesInvoice.Status.DRAFT:
            raise serializers.ValidationError("只有草稿发票可以修改。")
        lines = validated_data.pop("lines", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            SalesInvoiceLine.objects.bulk_create([SalesInvoiceLine(invoice=instance, **line) for line in lines])
        return instance


def sync_invoice_payment_status(invoice):
    if invoice.status in [SalesInvoice.Status.DRAFT, SalesInvoice.Status.CANCELLED]:
        return
    settled = invoice.settled_amount
    if settled <= 0:
        status = SalesInvoice.Status.ISSUED
    elif settled >= invoice.total:
        status = SalesInvoice.Status.PAID
    else:
        status = SalesInvoice.Status.PARTIALLY_PAID
    if invoice.status != status:
        invoice.status = status
        invoice.save(update_fields=["status", "updated_at"])


class PaymentAllocationSerializer(serializers.ModelSerializer):
    invoice_number = serializers.CharField(source="invoice.number", read_only=True)

    class Meta:
        model = PaymentAllocation
        fields = ["id", "invoice", "invoice_number", "amount"]


class PaymentReceiptSerializer(serializers.ModelSerializer):
    allocations = PaymentAllocationSerializer(many=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    method_label = serializers.CharField(source="get_method_display", read_only=True)
    allocated_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    refunded_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    available_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    unallocated_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)

    class Meta:
        model = PaymentReceipt
        fields = "__all__"
        read_only_fields = ["created_by"]

    def validate(self, attrs):
        allocations = attrs.get("allocations", [])
        amount = attrs.get("amount")
        customer = attrs.get("customer")
        currency = attrs.get("currency", "EUR")
        contract = attrs.get("contract")
        order = attrs.get("order")
        proforma = attrs.get("proforma")
        request = self.context.get("request")
        normal_user_create = self.instance is None and request and not request.user.is_superuser
        receipt_status = (
            PaymentReceipt.Status.DRAFT if normal_user_create
            else attrs.get("status", getattr(self.instance, "status", PaymentReceipt.Status.POSTED))
        )
        if allocations and receipt_status != PaymentReceipt.Status.POSTED:
            raise serializers.ValidationError({"allocations": "草稿或待复核回款不能核销发票。"})
        if contract and contract.customer_id != customer.id:
            raise serializers.ValidationError({"contract": "合同不属于该客户。"})
        if order and order.customer_id != customer.id:
            raise serializers.ValidationError({"order": "销售订单不属于该客户。"})
        if proforma and proforma.order.customer_id != customer.id:
            raise serializers.ValidationError({"proforma": "PI 不属于该客户。"})
        if proforma and proforma.status not in [ProformaInvoice.Status.ISSUED, ProformaInvoice.Status.PARTIALLY_PAID]:
            raise serializers.ValidationError({"proforma": "只有已签发且未结清的 PI 可以登记回款。"})
        if proforma and proforma.order.currency != currency:
            raise serializers.ValidationError({"currency": "回款币种与 PI 币种不一致。"})
        if proforma and amount > proforma.outstanding_amount:
            raise serializers.ValidationError({"amount": "回款金额不能超过 PI 本阶段未收余额。"})
        if proforma and order and proforma.order_id != order.id:
            raise serializers.ValidationError({"order": "关联订单与 PI 所属订单不一致。"})
        if contract and contract.currency != currency:
            raise serializers.ValidationError({"currency": "回款币种与合同币种不一致。"})
        if order and order.currency != currency:
            raise serializers.ValidationError({"currency": "回款币种与订单币种不一致。"})
        invoice_ids = [item["invoice"].id for item in allocations]
        if len(invoice_ids) != len(set(invoice_ids)):
            raise serializers.ValidationError({"allocations": "同一张发票不能重复分配。"})
        if sum((item["amount"] for item in allocations), Decimal("0")) > amount:
            raise serializers.ValidationError({"allocations": "分配金额不能超过本次回款金额。"})
        for item in allocations:
            invoice = item["invoice"]
            if invoice.customer_id != customer.id:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 不属于该客户。"})
            if invoice.currency != currency:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 币种与回款币种不一致。"})
            if invoice.status not in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 当前状态不能收款。"})
            if item["amount"] > invoice.outstanding_amount:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 分配金额超过未收金额。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        allocations = validated_data.pop("allocations", [])
        if not self.context["request"].user.is_superuser:
            validated_data["status"] = PaymentReceipt.Status.DRAFT
        receipt = PaymentReceipt.objects.create(created_by=self.context["request"].user, **validated_data)
        PaymentAllocation.objects.bulk_create([PaymentAllocation(receipt=receipt, **item) for item in allocations])
        for invoice in {item["invoice"] for item in allocations}:
            sync_invoice_payment_status(invoice)
        sync_proforma_payment_status(receipt.proforma)
        if receipt.status == PaymentReceipt.Status.POSTED:
            from django.apps import apps
            CashbookEntry = apps.get_model("finance", "CashbookEntry")
            CashbookEntry.objects.get_or_create(
                number=f"CB-{receipt.number}",
                defaults={
                    "entry_date": receipt.payment_date, "entry_type": "receipt",
                    "account_name": receipt.method, "counterparty": receipt.customer.name,
                    "amount": receipt.amount, "currency": receipt.currency,
                    "reference_type": "PaymentReceipt", "reference_id": str(receipt.pk),
                    "description": receipt.reference, "posted": True,
                    "created_by": self.context["request"].user,
                },
            )
            from finance.accounting import post_payment_receipt
            try:
                post_payment_receipt(receipt, self.context["request"].user)
            except ValueError as exc:
                raise serializers.ValidationError({"exchange_rate_to_eur": str(exc)}) from exc
        return receipt


class CreditNoteLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    net_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_amount = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)

    class Meta:
        model = CreditNoteLine
        fields = "__all__"
        read_only_fields = ["credit_note"]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class CreditNoteAllocationSerializer(serializers.ModelSerializer):
    invoice_number = serializers.CharField(source="invoice.number", read_only=True)

    class Meta:
        model = CreditNoteAllocation
        fields = ["id", "invoice", "invoice_number", "amount"]
        read_only_fields = ["credit_note"]


class CreditNoteSerializer(serializers.ModelSerializer):
    lines = CreditNoteLineSerializer(many=True, read_only=True)
    allocations = CreditNoteAllocationSerializer(many=True, read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    invoice_number = serializers.CharField(source="invoice.number", read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    return_number = serializers.CharField(source="sales_return.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    sdi_status_label = serializers.CharField(source="get_sdi_status_display", read_only=True)
    subtotal = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    vat_total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    total = serializers.DecimalField(max_digits=16, decimal_places=4, read_only=True)
    applied_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    refunded_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    available_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)

    class Meta:
        model = CreditNote
        fields = "__all__"
        read_only_fields = [
            "customer", "invoice", "order", "sales_return", "currency", "reason", "status",
            "issued_at", "cancelled_at", "created_by", "sdi_status", "sdi_external_id",
            "sdi_last_error", "sdi_submitted_at", "sdi_receipt_at",
        ]


class PaymentRefundSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    receipt_number = serializers.CharField(source="receipt.number", read_only=True)
    credit_note_number = serializers.CharField(source="credit_note.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = PaymentRefund
        fields = "__all__"
        read_only_fields = [
            "customer", "currency", "created_by", "status", "reviewed_by", "reviewed_at",
            "review_note", "paid_by", "paid_at", "failure_reason", "reversed_by", "reversed_at",
            "reversal_reason", "exchange_rate_to_eur",
        ]

    def validate(self, attrs):
        receipt = attrs.get("receipt")
        credit_note = attrs.get("credit_note")
        amount = attrs.get("amount")
        if bool(receipt) == bool(credit_note):
            raise serializers.ValidationError("退款必须且只能关联一笔未分配回款或一张贷项通知单。")
        pending_receipt = PaymentRefund.objects.filter(
            receipt=receipt, status__in=[PaymentRefund.Status.REQUESTED, PaymentRefund.Status.APPROVED]
        ).aggregate(total=Sum("amount"))["total"] or Decimal("0")
        pending_credit = PaymentRefund.objects.filter(
            credit_note=credit_note, status__in=[PaymentRefund.Status.REQUESTED, PaymentRefund.Status.APPROVED]
        ).aggregate(total=Sum("amount"))["total"] or Decimal("0")
        if receipt and amount > receipt.unallocated_amount - pending_receipt:
            raise serializers.ValidationError({"amount": "退款金额超过该回款的未分配余额。"})
        if credit_note and credit_note.status == CreditNote.Status.DRAFT:
            raise serializers.ValidationError({"credit_note": "草稿贷项通知单不能退款。"})
        if credit_note and amount > credit_note.available_amount - pending_credit:
            raise serializers.ValidationError({"amount": "退款金额超过贷项通知单可退余额。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        source = validated_data.get("receipt") or validated_data.get("credit_note")
        refund = PaymentRefund.objects.create(
            customer=source.customer,
            currency=source.currency,
            created_by=self.context["request"].user,
            **validated_data,
        )
        return refund


class SalesCommissionAssignmentSerializer(serializers.ModelSerializer):
    salesperson_name = serializers.CharField(source="salesperson.get_full_name", read_only=True)
    is_locked = serializers.BooleanField(read_only=True)

    class Meta:
        model = SalesCommissionAssignment
        fields = "__all__"
        read_only_fields = [
            "salesperson_name_snapshot", "share_percent_snapshot", "role_snapshot",
            "locked_at", "locked_by",
        ]

    def validate(self, attrs):
        order = attrs.get("order", getattr(self.instance, "order", None))
        if order and order.status != SalesOrder.Status.DRAFT:
            raise serializers.ValidationError({"order": "订单确认后佣金归属已锁定，不能新增或修改。"})
        share = Decimal(str(attrs.get("share_percent", getattr(self.instance, "share_percent", 0))))
        existing = SalesCommissionAssignment.objects.filter(order=order)
        if self.instance:
            existing = existing.exclude(pk=self.instance.pk)
        assigned = existing.aggregate(total=Sum("share_percent"))["total"] or Decimal("0")
        if assigned + share > Decimal("100"):
            raise serializers.ValidationError({"share_percent": "同一订单的佣金分配比例合计不能超过 100%。"})
        return attrs
