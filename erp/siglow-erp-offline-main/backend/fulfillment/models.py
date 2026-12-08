import re
from decimal import Decimal
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from catalog.models import Product, Supplier
from core.models import TimeStampedModel
from inventory.models import InventoryLocation, PickingList
from sales.models import Quotation, SalesOrder, SalesOrderLine


class Carrier(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=160)
    supplier = models.OneToOneField(
        Supplier, null=True, blank=True, on_delete=models.PROTECT, related_name="carrier_profile"
    )
    contact_name = models.CharField(max_length=120, blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=60, blank=True)
    default_currency = models.CharField(max_length=3, default="EUR")
    payment_terms_days = models.PositiveIntegerField(default=30)
    active = models.BooleanField(default=True)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["name", "code"]

    def __str__(self):
        return f"{self.code} · {self.name}"


class DeliveryNote(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        SHIPPED = "shipped", "已发货"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    picking_list = models.OneToOneField(
        PickingList, null=True, blank=True, on_delete=models.PROTECT, related_name="delivery_note"
    )
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="delivery_notes")
    source_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT)
    issue_date = models.DateField()
    shipping_address = models.TextField(blank=True)
    carrier_account = models.ForeignKey(
        Carrier, null=True, blank=True, on_delete=models.PROTECT, related_name="delivery_notes"
    )
    carrier = models.CharField(max_length=120, blank=True)
    tracking_number = models.CharField(max_length=120, blank=True)
    tracking_status = models.CharField(
        max_length=30,
        choices=[
            ("pending", "待发货"), ("in_transit", "运输中"), ("out_for_delivery", "派送中"),
            ("delivered", "已签收"), ("exception", "运输异常"), ("returned", "已退回"),
        ],
        default="pending",
        db_index=True,
    )
    shipped_at = models.DateTimeField(null=True, blank=True)
    shipped_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="delivery_notes_shipped",
    )
    delivered_at = models.DateTimeField(null=True, blank=True)
    last_tracking_at = models.DateTimeField(null=True, blank=True)
    logistics_fee = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    logistics_invoice_number = models.CharField(max_length=80, blank=True)
    logistics_currency = models.CharField(max_length=3, default="EUR")
    legacy_exception = models.BooleanField(default=False)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    def __str__(self):
        return self.number


class DeliveryTrackingEvent(TimeStampedModel):
    delivery_note = models.ForeignKey(DeliveryNote, on_delete=models.CASCADE, related_name="tracking_events")
    status = models.CharField(
        max_length=30,
        choices=[
            ("in_transit", "运输中"), ("out_for_delivery", "派送中"),
            ("delivered", "已签收"), ("exception", "运输异常"), ("returned", "已退回"),
        ],
    )
    event_at = models.DateTimeField()
    location = models.CharField(max_length=255, blank=True)
    description = models.TextField(blank=True)
    source = models.CharField(max_length=30, default="manual")
    external_reference = models.CharField(max_length=160, blank=True)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-event_at", "-id"]


class DeliveryProof(TimeStampedModel):
    delivery_note = models.ForeignKey(DeliveryNote, on_delete=models.PROTECT, related_name="proofs")
    document = models.FileField(upload_to="logistics/proof/%Y/%m")
    original_filename = models.CharField(max_length=255)
    checksum_sha256 = models.CharField(max_length=64)
    captured_at = models.DateTimeField()
    notes = models.TextField(blank=True)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-captured_at", "-id"]


class LogisticsCharge(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        CONFIRMED = "confirmed", "已确认"
        INVOICED = "invoiced", "已匹配发票"
        CANCELLED = "cancelled", "已取消"

    class AllocationMethod(models.TextChoices):
        ORDER = "order", "整单"
        QUANTITY = "quantity", "按数量"
        VALUE = "value", "按销售金额"
        WEIGHT = "weight", "按重量"

    number = models.CharField(max_length=60, unique=True)
    delivery_note = models.ForeignKey(DeliveryNote, on_delete=models.PROTECT, related_name="logistics_charges")
    carrier = models.ForeignKey(Carrier, on_delete=models.PROTECT, related_name="charges")
    charge_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    exchange_rate_source = models.CharField(max_length=80, blank=True)
    exchange_rate_date = models.DateField(null=True, blank=True)
    allocation_method = models.CharField(
        max_length=20, choices=AllocationMethod.choices, default=AllocationMethod.ORDER
    )
    invoice_number = models.CharField(max_length=80, blank=True)
    invoice_date = models.DateField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="logistics_charges_created"
    )
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="logistics_charges_confirmed",
    )
    confirmed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-charge_date", "-id"]

    def clean(self):
        if self.amount <= 0:
            raise ValidationError("物流费用必须大于零。")
        if self.exchange_rate_to_eur <= 0:
            raise ValidationError("物流费用汇率必须大于零。")
        if self.delivery_note_id and self.carrier_id and self.delivery_note.carrier_account_id != self.carrier_id:
            raise ValidationError("物流费用承运商必须与 DDT 承运商一致。")


class DeliveryNoteLine(models.Model):
    delivery_note = models.ForeignKey(DeliveryNote, on_delete=models.CASCADE, related_name="lines")
    order_line = models.ForeignKey(SalesOrderLine, on_delete=models.PROTECT, related_name="delivery_lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    lot_code = models.CharField(max_length=80, blank=True)

    def clean(self):
        if self.quantity <= Decimal("0"):
            raise ValidationError("发货数量必须大于零。")
        if self.order_line_id and self.product_id != self.order_line.product_id:
            raise ValidationError("发货商品必须与订单行商品一致。")
        if self.delivery_note_id and self.order_line_id and self.delivery_note.order_id != self.order_line.order_id:
            raise ValidationError("发货明细必须属于同一销售订单。")


class PackingList(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        FINALIZED = "finalized", "已确认"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    quotation = models.ForeignKey(
        Quotation, null=True, blank=True, on_delete=models.PROTECT, related_name="packing_lists"
    )
    order = models.ForeignKey(SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="packing_lists")
    delivery_note = models.ForeignKey(
        DeliveryNote, null=True, blank=True, on_delete=models.PROTECT, related_name="packing_lists"
    )
    revision = models.PositiveIntegerField(default=1)
    supersedes = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="revisions"
    )
    legacy_exception = models.BooleanField(default=False)
    customer_name_snapshot = models.CharField(max_length=255)
    shipping_address_snapshot = models.TextField(blank=True)
    issue_date = models.DateField()
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["delivery_note"],
                condition=(models.Q(delivery_note__isnull=False) & ~models.Q(status="cancelled") & models.Q(legacy_exception=False)),
                name="uq_active_packing_per_ddt",
            )
        ]

    @property
    def total_cartons(self):
        return sum((line.carton_count for line in self.lines.all()), 0)

    @property
    def total_net_weight(self):
        return sum((line.net_weight_kg or Decimal("0") for line in self.lines.all()), Decimal("0"))

    @property
    def total_gross_weight(self):
        return sum((line.gross_weight_kg or Decimal("0") for line in self.lines.all()), Decimal("0"))

    @property
    def total_volume(self):
        return sum((line.volume_cbm or Decimal("0") for line in self.lines.all()), Decimal("0"))


class PackingListLine(models.Model):
    packing_list = models.ForeignKey(PackingList, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    sku_snapshot = models.CharField(max_length=80, blank=True)
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    units_per_carton = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    carton_count = models.PositiveIntegerField(default=1)
    net_weight_kg = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    gross_weight_kg = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    volume_cbm = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    dimensions_cm = models.CharField(max_length=80, blank=True)

    def clean(self):
        if self.quantity <= 0 or self.units_per_carton <= 0 or self.carton_count <= 0:
            raise ValidationError("装箱数量、每箱数量和箱数必须大于零。")
        if self.net_weight_kg is not None and self.net_weight_kg < 0:
            raise ValidationError("净重不能小于零。")
        if self.gross_weight_kg is not None and self.gross_weight_kg < 0:
            raise ValidationError("毛重不能小于零。")
        if self.net_weight_kg is not None and self.gross_weight_kg is not None and self.gross_weight_kg <= self.net_weight_kg:
            raise ValidationError("毛重必须大于净重；请计入包装和外箱重量。")
        if self.units_per_carton * self.carton_count < self.quantity:
            raise ValidationError("实际箱数容量不足以容纳本行装箱数量。")
        dimensions = [part.strip() for part in re.split(r"[xX×*]", self.dimensions_cm or "") if part.strip()]
        if len(dimensions) != 3:
            raise ValidationError("外箱尺寸必须按 长×宽×高 填写，例如 60×40×35 cm。")
        try:
            length, width, height = [Decimal(part) for part in dimensions]
        except Exception as exc:
            raise ValidationError("外箱尺寸只能填写三个数字。") from exc
        if min(length, width, height) <= 0 or max(length, width, height) > 500:
            raise ValidationError("外箱长宽高必须大于0且单边不超过500 cm。")
        calculated = (length * width * height * self.carton_count / Decimal("1000000")).quantize(Decimal("0.0001"))
        if calculated > Decimal("100"):
            raise ValidationError("本行总体积超过100 m³，请核对尺寸单位和箱数。")
        self.volume_cbm = calculated


class PackingCarton(models.Model):
    packing_list = models.ForeignKey(PackingList, on_delete=models.CASCADE, related_name="cartons")
    carton_number = models.CharField(max_length=80)
    sscc = models.CharField(max_length=18, blank=True, db_index=True)
    pallet_number = models.CharField(max_length=80, blank=True)
    net_weight_kg = models.DecimalField(max_digits=14, decimal_places=3)
    gross_weight_kg = models.DecimalField(max_digits=14, decimal_places=3)
    length_cm = models.DecimalField(max_digits=10, decimal_places=2)
    width_cm = models.DecimalField(max_digits=10, decimal_places=2)
    height_cm = models.DecimalField(max_digits=10, decimal_places=2)
    volume_cbm = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    label_printed = models.BooleanField(default=False)

    class Meta:
        ordering = ["carton_number", "id"]
        constraints = [
            models.UniqueConstraint(fields=["packing_list", "carton_number"], name="uq_packing_carton_number"),
            models.UniqueConstraint(
                fields=["sscc"], condition=~models.Q(sscc=""), name="uq_nonblank_packing_sscc"
            ),
        ]

    def clean(self):
        if self.packing_list_id and self.packing_list.status != PackingList.Status.DRAFT:
            raise ValidationError("只有草稿装箱单可以修改逐箱明细。")
        if self.net_weight_kg < 0 or self.gross_weight_kg <= self.net_weight_kg:
            raise ValidationError("逐箱毛重必须大于净重，且净重不能小于零。")
        dimensions = (self.length_cm, self.width_cm, self.height_cm)
        if min(dimensions) <= 0 or max(dimensions) > 500:
            raise ValidationError("逐箱长宽高必须大于0且单边不超过500 cm。")
        if self.sscc and (len(self.sscc) != 18 or not self.sscc.isdigit()):
            raise ValidationError("SSCC 必须是18位数字。")
        self.volume_cbm = (
            self.length_cm * self.width_cm * self.height_cm / Decimal("1000000")
        ).quantize(Decimal("0.0001"))

    def __str__(self):
        return f"{self.packing_list.number} · {self.carton_number}"


class PackingCartonItem(models.Model):
    carton = models.ForeignKey(PackingCarton, on_delete=models.CASCADE, related_name="items")
    packing_line = models.ForeignKey(PackingListLine, on_delete=models.PROTECT, related_name="carton_items")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["carton", "packing_line"], name="uq_carton_packing_line")
        ]

    def clean(self):
        if self.quantity <= 0:
            raise ValidationError("逐箱商品数量必须大于零。")
        if self.carton_id and self.packing_line_id:
            if self.carton.packing_list_id != self.packing_line.packing_list_id:
                raise ValidationError("逐箱商品必须属于同一装箱单。")
            if self.product_id != self.packing_line.product_id:
                raise ValidationError("逐箱商品必须与装箱商品行一致。")
