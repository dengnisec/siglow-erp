from decimal import Decimal
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from catalog.models import Customer, Product, ProductCategory
from core.models import TimeStampedModel
from sales.models import SalesOrder, SalesOrderLine


class InventoryLocation(TimeStampedModel):
    class Kind(models.TextChoices):
        ADJUSTMENT = "adjustment", "Inventory adjustment"
        INTERNAL = "internal", "内部库位"
        SUPPLIER = "supplier", "供应商"
        CUSTOMER = "customer", "客户"
        TRANSIT = "transit", "在途"
        QUARANTINE = "quarantine", "冻结"

    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    kind = models.CharField(max_length=20, choices=Kind.choices, default=Kind.INTERNAL)
    active = models.BooleanField(default=True)
    purpose = models.CharField(max_length=240, blank=True)
    parent_location = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="child_locations")
    system_managed = models.BooleanField(default=False)
    display_order = models.PositiveIntegerField(default=0)
    map_x = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_y = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_width = models.DecimalField(max_digits=8, decimal_places=2, default=20)
    map_height = models.DecimalField(max_digits=8, decimal_places=2, default=15)
    map_color = models.CharField(max_length=20, default="#E8EEF8")

    def __str__(self):
        return self.code


class WarehouseZone(TimeStampedModel):
    location = models.ForeignKey(InventoryLocation, on_delete=models.CASCADE, related_name="zones")
    code = models.CharField(max_length=40)
    name = models.CharField(max_length=120)
    active = models.BooleanField(default=True)
    description = models.CharField(max_length=240, blank=True)
    display_order = models.PositiveIntegerField(default=0)
    map_x = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_y = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_width = models.DecimalField(max_digits=8, decimal_places=2, default=30)
    map_height = models.DecimalField(max_digits=8, decimal_places=2, default=30)
    map_color = models.CharField(max_length=20, default="#DDE7F7")

    class Meta:
        constraints = [models.UniqueConstraint(fields=["location", "code"], name="uq_zone_location_code")]


class WarehouseRack(TimeStampedModel):
    class Orientation(models.TextChoices):
        HORIZONTAL = "horizontal", "横向"
        VERTICAL = "vertical", "纵向"

    zone = models.ForeignKey(WarehouseZone, on_delete=models.CASCADE, related_name="racks")
    aisle_code = models.CharField(max_length=20)
    code = models.CharField(max_length=20)
    name = models.CharField(max_length=120, blank=True)
    orientation = models.CharField(max_length=20, choices=Orientation.choices, default=Orientation.HORIZONTAL)
    active = models.BooleanField(default=True)
    display_order = models.PositiveIntegerField(default=0)
    levels = models.PositiveSmallIntegerField(default=4)
    map_x = models.DecimalField(max_digits=8, decimal_places=2, default=5)
    map_y = models.DecimalField(max_digits=8, decimal_places=2, default=5)
    map_width = models.DecimalField(max_digits=8, decimal_places=2, default=20)
    map_height = models.DecimalField(max_digits=8, decimal_places=2, default=8)

    class Meta:
        ordering = ["zone__location__code", "zone__display_order", "aisle_code", "display_order", "code"]
        constraints = [models.UniqueConstraint(fields=["zone", "aisle_code", "code"], name="uq_rack_zone_aisle_code")]

    def __str__(self):
        return f"{self.aisle_code}-{self.code}"


class StorageBin(TimeStampedModel):
    class BinType(models.TextChoices):
        STORAGE = "storage", "存储位"
        PICKING = "picking", "拣货位"
        BUFFER = "buffer", "暂存位"
        QUARANTINE = "quarantine", "隔离位"

    zone = models.ForeignKey(WarehouseZone, on_delete=models.CASCADE, related_name="bins")
    rack = models.ForeignKey(WarehouseRack, null=True, blank=True, on_delete=models.PROTECT, related_name="bins")
    code = models.CharField(max_length=60, unique=True)
    barcode = models.CharField(max_length=80, unique=True)
    active = models.BooleanField(default=True)
    pick_sequence = models.PositiveIntegerField(default=0)
    bin_type = models.CharField(max_length=20, choices=BinType.choices, default=BinType.STORAGE)
    shelf_level = models.PositiveSmallIntegerField(default=1)
    capacity_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    category_hint = models.CharField(max_length=80, blank=True)
    aisle_code = models.CharField(max_length=20, blank=True)
    rack_code = models.CharField(max_length=20, blank=True)
    position_number = models.PositiveSmallIntegerField(null=True, blank=True)
    map_x = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_y = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    map_width = models.DecimalField(max_digits=8, decimal_places=2, default=12)
    map_height = models.DecimalField(max_digits=8, decimal_places=2, default=8)

    class Meta:
        ordering = ["zone__location__code", "pick_sequence", "code"]
        indexes = [models.Index(fields=["zone", "aisle_code", "rack_code", "shelf_level", "position_number"], name="inv_bin_structure_idx")]
        constraints = [
            models.CheckConstraint(condition=models.Q(position_number__isnull=True) | models.Q(position_number__gte=1), name="ck_bin_position_positive"),
            models.CheckConstraint(condition=models.Q(capacity_quantity__isnull=True) | models.Q(capacity_quantity__gte=0), name="ck_bin_capacity_nonnegative"),
            models.CheckConstraint(condition=(models.Q(map_x__gte=0, map_x__lte=100) & models.Q(map_y__gte=0, map_y__lte=100) & models.Q(map_width__gt=0, map_width__lte=100) & models.Q(map_height__gt=0, map_height__lte=100)), name="ck_bin_map_range"),
        ]


class WarehouseLayoutElement(TimeStampedModel):
    class ElementType(models.TextChoices):
        PASSAGE = "passage", "通道"
        PILLAR = "pillar", "柱子"
    location = models.ForeignKey(InventoryLocation, on_delete=models.CASCADE, related_name="layout_elements")
    code = models.CharField(max_length=80)
    element_type = models.CharField(max_length=20, choices=ElementType.choices)
    aisle_code = models.CharField(max_length=20, blank=True)
    zone_code = models.CharField(max_length=20, blank=True)
    shelf_level = models.PositiveSmallIntegerField(default=1)
    position_number = models.PositiveSmallIntegerField(default=1)
    display_order = models.PositiveIntegerField(default=0)
    source_reference = models.CharField(max_length=120, blank=True)
    class Meta:
        ordering = ["display_order", "code"]
        constraints = [models.UniqueConstraint(fields=["location", "code"], name="uq_layout_element_location_code")]


class StockMovement(TimeStampedModel):
    class MovementType(models.TextChoices):
        RECEIPT = "receipt", "收货"
        TRANSFER = "transfer", "移库"
        SHIPMENT = "shipment", "发货"
        RETURN = "return", "退货"
        ADJUSTMENT = "adjustment", "盘点调整"

    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="stock_movements")
    source_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="outgoing")
    destination_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="incoming")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    movement_type = models.CharField(max_length=20, choices=MovementType.choices, default=MovementType.TRANSFER)
    movement_date = models.DateTimeField()
    reference = models.CharField(max_length=80)
    lot_code = models.CharField(max_length=80, blank=True)
    received_date = models.DateField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    reversal_of = models.OneToOneField(
        "self",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="reversal",
        editable=False,
    )
    source_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="outgoing_movements")
    destination_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="incoming_movements")

    def clean(self):
        if self.quantity <= Decimal("0"):
            raise ValidationError("库存流水数量必须大于零。")
        if self.source_location_id == self.destination_location_id:
            if not self.source_bin_id or not self.destination_bin_id:
                raise ValidationError("同仓移动必须同时指定来源仓位和目标仓位。")
            if self.source_bin_id == self.destination_bin_id:
                raise ValidationError("来源仓位与目标仓位不能相同。")
        if self.source_bin_id and self.source_bin.zone.location_id != self.source_location_id:
            raise ValidationError("来源仓位不属于来源仓库。")
        if self.destination_bin_id and self.destination_bin.zone.location_id != self.destination_location_id:
            raise ValidationError("目标仓位不属于目标仓库。")

    def __str__(self):
        return f"{self.reference}: {self.product.sku} {self.quantity}"


class InventoryReservation(TimeStampedModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "有效"
        CONSUMED = "consumed", "已消耗"
        RELEASED = "released", "已释放"

    order_line = models.ForeignKey(SalesOrderLine, on_delete=models.CASCADE, related_name="reservations")
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="reservations")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    storage_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="reservations")
    expires_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order_line", "location"], name="uq_reservation_order_line_location")
        ]

    def clean(self):
        if self.quantity < Decimal("0"):
            raise ValidationError("预留数量不能小于零。")


class SafetyStockRule(TimeStampedModel):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="safety_rules")
    location = models.ForeignKey(InventoryLocation, on_delete=models.CASCADE)
    minimum_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    target_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    lead_time_days = models.PositiveIntegerField(default=30)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["product", "location"], name="uq_safety_product_location")]


class InventoryCount(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        COUNTING = "counting", "盘点中"
        REVIEW = "review", "待审核"
        POSTED = "posted", "已入账"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="inventory_counts")
    zone = models.ForeignKey(
        WarehouseZone, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_counts"
    )
    storage_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_counts"
    )
    category = models.ForeignKey(
        ProductCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_counts"
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    task_group = models.CharField(max_length=80, blank=True, db_index=True)
    risk_score = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    risk_reasons = models.JSONField(default=list, blank=True)
    target_product_ids = models.JSONField(default=list, blank=True)
    blind_count = models.BooleanField(default=False)
    recount_required = models.BooleanField(default=False)
    first_count_completed_at = models.DateTimeField(null=True, blank=True)
    workload_limit = models.PositiveIntegerField(default=100)
    snapshot_at = models.DateTimeField(null=True, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="inventory_counts_created"
    )
    submitted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_counts_submitted",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_counts_approved",
    )
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_counts_cancelled",
    )

    def __str__(self):
        return self.number


class InventoryCountLine(models.Model):
    inventory_count = models.ForeignKey(InventoryCount, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="inventory_count_lines")
    expected_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    counted_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    recount_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    recount_reason = models.TextField(blank=True)
    variance_reason = models.TextField(blank=True)
    posted_movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_count_line"
    )
    storage_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="count_lines")

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["inventory_count", "product", "storage_bin"],
                condition=models.Q(storage_bin__isnull=False),
                name="uq_count_product_bin",
            ),
            models.UniqueConstraint(
                fields=["inventory_count", "product"],
                condition=models.Q(storage_bin__isnull=True),
                name="uq_count_product_without_bin",
            ),
        ]
        ordering = ["product__sku", "storage_bin_id"]

    @property
    def difference(self):
        effective = self.recount_quantity if self.recount_quantity is not None else self.counted_quantity
        if effective is None:
            return None
        return effective - self.expected_quantity

    @property
    def effective_counted_quantity(self):
        return self.recount_quantity if self.recount_quantity is not None else self.counted_quantity


class InventoryTransfer(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        CONFIRMED = "confirmed", "已确认"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    source_location = models.ForeignKey(
        InventoryLocation, on_delete=models.PROTECT, related_name="transfers_out"
    )
    destination_location = models.ForeignKey(
        InventoryLocation, on_delete=models.PROTECT, related_name="transfers_in"
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="inventory_transfers_created"
    )
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_transfers_confirmed",
    )
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_transfers_completed",
    )
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_transfers_cancelled",
    )

    def clean(self):
        if self.source_location_id and self.source_location_id == self.destination_location_id:
            raise ValidationError("来源库位与目标库位不能相同。")

    def __str__(self):
        return self.number


class InventoryTransferLine(models.Model):
    transfer = models.ForeignKey(InventoryTransfer, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="transfer_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    lot_code = models.CharField(max_length=80, blank=True)
    movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="transfer_line"
    )
    source_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="transfer_lines_out")
    destination_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="transfer_lines_in")

    def clean(self):
        if self.quantity <= Decimal("0"):
            raise ValidationError("调拨数量必须大于零。")


class InventoryHold(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ACTIVE = "active", "冻结中"
        PARTIALLY_RELEASED = "partially_released", "部分解冻"
        CLOSED = "closed", "已解除"
        CANCELLED = "cancelled", "已取消"

    class ReasonCode(models.TextChoices):
        QUALITY = "quality", "质量异常"
        CUSTOMER_RETURN = "customer_return", "客户退货"
        COMPLIANCE = "compliance", "认证或合规问题"
        COUNT_VARIANCE = "count_variance", "盘点异常"
        PACKAGING = "packaging", "包装问题"
        BATCH_RECALL = "batch_recall", "批次召回"
        CUSTOMER_DISPUTE = "customer_dispute", "客户争议"
        WAREHOUSE_RISK = "warehouse_risk", "仓储异常"
        OTHER = "other", "其他"

    class Severity(models.TextChoices):
        LOW = "low", "低"
        MEDIUM = "medium", "中"
        HIGH = "high", "高"
        CRITICAL = "critical", "紧急"

    number = models.CharField(max_length=40, unique=True)
    source_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="holds_out")
    quarantine_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="holds_in")
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.DRAFT)
    reason_code = models.CharField(max_length=30, choices=ReasonCode.choices)
    reason = models.TextField()
    severity = models.CharField(max_length=20, choices=Severity.choices, default=Severity.MEDIUM)
    source_type = models.CharField(max_length=40, blank=True)
    source_reference = models.CharField(max_length=100, blank=True)
    review_due_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)
    activated_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="inventory_holds_created")
    activated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_holds_activated")
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_holds_closed")
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="inventory_holds_cancelled")

    def clean(self):
        if self.source_location_id:
            count_variance_source = (
                self.reason_code == self.ReasonCode.COUNT_VARIANCE
                and self.source_location.kind == InventoryLocation.Kind.ADJUSTMENT
            )
            if self.source_location.kind != InventoryLocation.Kind.INTERNAL and not count_variance_source:
                raise ValidationError("冻结来源必须是内部仓库；盘盈异常可以来自盘点调整库位。")
        if self.quarantine_location_id and self.quarantine_location.kind != InventoryLocation.Kind.QUARANTINE:
            raise ValidationError("冻结目标必须是隔离库位。")


class InventoryHoldLine(models.Model):
    hold = models.ForeignKey(InventoryHold, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="inventory_hold_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    released_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    lot_code = models.CharField(max_length=80, blank=True)
    source_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_hold_lines_out"
    )
    quarantine_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_hold_lines_in"
    )
    freeze_movement = models.OneToOneField(StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_hold_line")

    @property
    def remaining_quantity(self):
        return self.quantity - self.released_quantity

    def clean(self):
        if self.quantity <= 0:
            raise ValidationError("冻结数量必须大于零。")
        if self.released_quantity < 0 or self.released_quantity > self.quantity:
            raise ValidationError("解冻数量必须在零与冻结数量之间。")
        if self.source_bin_id and self.source_bin.zone.location_id != self.hold.source_location_id:
            raise ValidationError("冻结来源库位不属于冻结来源仓库。")
        if self.quarantine_bin_id and self.quarantine_bin.zone.location_id != self.hold.quarantine_location_id:
            raise ValidationError("冻结目标库位不属于隔离仓库。")


class InventoryHoldRelease(TimeStampedModel):
    class Disposition(models.TextChoices):
        AVAILABLE = "available", "恢复可销售"
        REPACKAGE = "repackage", "重新包装"
        REPAIR = "repair", "维修"
        SCRAP = "scrap", "报废"
        RETURN_SUPPLIER = "return_supplier", "退供应商"
        OTHER = "other", "其他"

    number = models.CharField(max_length=40, unique=True)
    hold = models.ForeignKey(InventoryHold, on_delete=models.PROTECT, related_name="releases")
    disposition = models.CharField(max_length=30, choices=Disposition.choices)
    destination_location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="hold_releases")
    notes = models.TextField(blank=True)
    completed_at = models.DateTimeField()
    completed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="inventory_hold_releases")


class InventoryHoldReleaseLine(models.Model):
    release = models.ForeignKey(InventoryHoldRelease, on_delete=models.CASCADE, related_name="lines")
    hold_line = models.ForeignKey(InventoryHoldLine, on_delete=models.PROTECT, related_name="release_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    movement = models.OneToOneField(StockMovement, on_delete=models.PROTECT, related_name="inventory_hold_release_line")


class SalesReturn(TimeStampedModel):
    class ReturnMode(models.TextChoices):
        RETURN_AND_REFUND = "return_and_refund", "退货退款"
        REFUND_ONLY = "refund_only", "退款不退货（报损）"

    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        APPROVED = "approved", "已批准"
        IN_TRANSIT = "in_transit", "退货在途"
        RECEIVED = "received", "待质检"
        INSPECTED = "inspected", "质检完成"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    class SourceType(models.TextChoices):
        ERP_INVOICE = "erp_invoice", "ERP销售发票"
        RETAIL_PLATFORM = "retail_platform", "零售平台"
        STORE_POS = "store_pos", "门店/POS"
        MANUAL_EXCEPTION = "manual_exception", "无票售后特批"

    class RefundStatus(models.TextChoices):
        NONE = "none", "无需退款"
        PENDING = "pending", "待退款"
        REFUNDED = "refunded", "平台已退款"
        DISPUTED = "disputed", "退款争议"

    class ReasonCode(models.TextChoices):
        DEFECTIVE = "defective", "商品故障"
        DAMAGED = "damaged", "商品破损"
        WRONG_ITEM = "wrong_item", "错发商品"
        NOT_AS_DESCRIBED = "not_as_described", "与描述不符"
        CUSTOMER_CHANGED_MIND = "changed_mind", "客户改变主意"
        DELIVERY_ISSUE = "delivery_issue", "配送问题"
        OTHER = "other", "其他"

    class ResponsibilityCode(models.TextChoices):
        CUSTOMER = "customer", "客户责任"
        SALES = "sales", "销售责任"
        WAREHOUSE = "warehouse", "仓库责任"
        LOGISTICS = "logistics", "物流责任"
        SUPPLIER = "supplier", "供应商责任"
        PLATFORM = "platform", "平台责任"
        UNKNOWN = "unknown", "待判定"

    number = models.CharField(max_length=40, unique=True)
    authorization_number = models.CharField(max_length=50, unique=True, null=True, blank=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="sales_returns")
    sales_order = models.ForeignKey(
        SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="returns"
    )
    sales_invoice = models.ForeignKey(
        "sales.SalesInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="returns"
    )
    delivery_note = models.ForeignKey(
        "fulfillment.DeliveryNote", null=True, blank=True, on_delete=models.PROTECT, related_name="returns"
    )
    destination_location = models.ForeignKey(
        InventoryLocation, null=True, blank=True, on_delete=models.PROTECT, related_name="sales_returns"
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    source_type = models.CharField(max_length=24, choices=SourceType.choices, default=SourceType.ERP_INVOICE)
    return_mode = models.CharField(
        max_length=24, choices=ReturnMode.choices, default=ReturnMode.RETURN_AND_REFUND
    )
    platform_name = models.CharField(max_length=80, blank=True)
    platform_order_number = models.CharField(max_length=100, blank=True)
    platform_return_number = models.CharField(max_length=100, blank=True)
    platform_refund_number = models.CharField(max_length=100, blank=True)
    refund_status = models.CharField(max_length=20, choices=RefundStatus.choices, default=RefundStatus.NONE)
    refund_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    currency = models.CharField(max_length=3, default="EUR")
    reason_code = models.CharField(max_length=30, choices=ReasonCode.choices, default=ReasonCode.OTHER)
    responsibility_code = models.CharField(
        max_length=20, choices=ResponsibilityCode.choices, default=ResponsibilityCode.UNKNOWN
    )
    reason = models.TextField()
    return_carrier = models.CharField(max_length=120, blank=True)
    return_tracking_number = models.CharField(max_length=120, blank=True)
    expected_return_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)
    approved_at = models.DateTimeField(null=True, blank=True)
    received_at = models.DateTimeField(null=True, blank=True)
    inspected_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="sales_returns_created"
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="sales_returns_approved",
    )
    received_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="sales_returns_received",
    )
    inspected_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="sales_returns_inspected")
    completed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="sales_returns_completed")
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="sales_returns_cancelled",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["source_type", "platform_name", "platform_return_number"],
                condition=~models.Q(platform_return_number=""),
                name="uniq_external_return_reference",
            )
        ]

    def clean(self):
        if self.return_mode == self.ReturnMode.RETURN_AND_REFUND and not self.destination_location_id:
            raise ValidationError("退货退款必须选择良品目标仓库。")
        if self.return_mode == self.ReturnMode.REFUND_ONLY and self.destination_location_id:
            raise ValidationError("退款不退货不得选择目标仓库或产生库存流水。")
        if self.destination_location_id and self.destination_location.kind != InventoryLocation.Kind.INTERNAL:
            raise ValidationError("销售退货的良品目标必须是内部仓库。")
        if self.sales_order_id and self.customer_id != self.sales_order.customer_id:
            raise ValidationError("销售订单与退货客户不一致。")
        if self.sales_invoice_id and self.customer_id != self.sales_invoice.customer_id:
            raise ValidationError("原发票与退货客户不一致。")
        if self.delivery_note_id and self.customer_id != self.delivery_note.order.customer_id:
            raise ValidationError("原DDT与退货客户不一致。")
        if self.sales_invoice_id and self.sales_order_id and self.sales_invoice.order_id != self.sales_order_id:
            raise ValidationError("原发票不属于所选销售订单。")
        if self.delivery_note_id and self.sales_order_id and self.delivery_note.order_id != self.sales_order_id:
            raise ValidationError("原DDT不属于所选销售订单。")

    def __str__(self):
        return self.number


class SalesReturnLine(models.Model):
    sales_return = models.ForeignKey(SalesReturn, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="sales_return_lines")
    invoice_line = models.ForeignKey(
        "sales.SalesInvoiceLine", null=True, blank=True, on_delete=models.PROTECT, related_name="return_lines"
    )
    delivery_note_line = models.ForeignKey(
        "fulfillment.DeliveryNoteLine", null=True, blank=True, on_delete=models.PROTECT, related_name="return_lines"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    good_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    damaged_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    repackage_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    repair_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    scrap_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    supplier_return_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    external_line_reference = models.CharField(max_length=100, blank=True)
    original_sold_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    inspection_notes = models.TextField(blank=True)
    lot_code = models.CharField(max_length=80, blank=True)
    good_movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="sales_return_good_line"
    )
    damaged_movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="sales_return_damaged_line"
    )
    received_movement = models.OneToOneField(StockMovement, null=True, blank=True, on_delete=models.PROTECT, related_name="sales_return_received_line")

    def clean(self):
        if self.quantity <= Decimal("0"):
            raise ValidationError("退货数量必须大于零。")
        classifications = [
            self.good_quantity, self.damaged_quantity, self.repackage_quantity,
            self.repair_quantity, self.scrap_quantity, self.supplier_return_quantity,
        ]
        if any(value < 0 for value in classifications):
            raise ValidationError("质检分类数量不能小于零。")
        if sum(classifications) > self.quantity:
            raise ValidationError("质检分类数量之和不能超过退货数量。")
        if self.invoice_line_id and self.product_id != self.invoice_line.product_id:
            raise ValidationError("退货商品与原发票行商品不一致。")
        if self.delivery_note_line_id and self.product_id != self.delivery_note_line.product_id:
            raise ValidationError("退货商品与原DDT行商品不一致。")


class SalesReturnDisposition(TimeStampedModel):
    class Classification(models.TextChoices):
        DAMAGED = "damaged", "残损待判定"
        REPACKAGE = "repackage", "重新包装"
        REPAIR = "repair", "维修"
        SCRAP = "scrap", "报废"
        RETURN_SUPPLIER = "return_supplier", "退供应商"

    class Decision(models.TextChoices):
        AVAILABLE = "available", "恢复可销售"
        REPACKAGE = "repackage", "重新包装后入库"
        REPAIR = "repair", "维修后入库"
        SCRAP = "scrap", "报废"
        RETURN_SUPPLIER = "return_supplier", "退供应商"

    class Status(models.TextChoices):
        PENDING = "pending", "待审批"
        APPROVED = "approved", "待执行"
        EXECUTED = "executed", "已执行"
        REJECTED = "rejected", "已驳回"

    sales_return = models.ForeignKey(SalesReturn, on_delete=models.PROTECT, related_name="dispositions")
    return_line = models.ForeignKey(SalesReturnLine, on_delete=models.PROTECT, related_name="dispositions")
    classification = models.CharField(max_length=30, choices=Classification.choices)
    decision = models.CharField(max_length=30, choices=Decision.choices, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    source_location = models.ForeignKey(
        InventoryLocation, on_delete=models.PROTECT, related_name="sales_return_dispositions_out"
    )
    destination_location = models.ForeignKey(
        InventoryLocation, null=True, blank=True, on_delete=models.PROTECT,
        related_name="sales_return_dispositions_in",
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    notes = models.TextField(blank=True)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL,
        related_name="sales_return_dispositions_requested",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="sales_return_dispositions_approved",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    executed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="sales_return_dispositions_executed",
    )
    executed_at = models.DateTimeField(null=True, blank=True)
    movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT,
        related_name="sales_return_disposition",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["return_line", "classification"], name="uq_return_line_disposition_classification"
            )
        ]

    def clean(self):
        if self.quantity <= 0:
            raise ValidationError("退货处置数量必须大于零。")
        if self.return_line_id and self.sales_return_id != self.return_line.sales_return_id:
            raise ValidationError("退货处置明细与退货单不一致。")
        if self.status in [self.Status.APPROVED, self.Status.EXECUTED] and not self.decision:
            raise ValidationError("批准退货处置前必须选择最终处置方式。")


class PickingWave(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "待开始"
        IN_PROGRESS = "in_progress", "执行中"
        PAUSED = "paused", "已暂停"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    class Strategy(models.TextChoices):
        BIN_ROUTE = "bin_route", "按库位路线"
        ORDER_PRIORITY = "order_priority", "按订单优先级"

    number = models.CharField(max_length=40, unique=True)
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="picking_waves")
    strategy = models.CharField(max_length=30, choices=Strategy.choices, default=Strategy.BIN_ROUTE)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_picking_waves",
    )
    notes = models.TextField(blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    paused_at = models.DateTimeField(null=True, blank=True)
    pause_reason = models.TextField(blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="picking_waves_created"
    )

    class Meta:
        ordering = ["-created_at", "number"]

    def __str__(self):
        return self.number


class PickingList(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "待配货"
        IN_PROGRESS = "in_progress", "配货中"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="picking_lists")
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT)
    wave = models.ForeignKey(
        PickingWave, null=True, blank=True, on_delete=models.SET_NULL, related_name="picking_lists"
    )
    wave_sequence = models.PositiveIntegerField(default=0)
    priority = models.PositiveSmallIntegerField(default=3, help_text="1 最高，5 最低")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    started_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="picking_lists_started",
    )
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="picking_lists_completed",
    )


class PickingLine(models.Model):
    class ExceptionCode(models.TextChoices):
        SHORTAGE = "shortage", "库存短缺"
        DAMAGED = "damaged", "商品破损"
        NOT_FOUND = "not_found", "未找到商品"
        BIN_MISMATCH = "bin_mismatch", "库位不符"
        OTHER = "other", "其他异常"

    picking_list = models.ForeignKey(PickingList, on_delete=models.CASCADE, related_name="lines")
    order_line = models.ForeignKey(SalesOrderLine, null=True, blank=True, on_delete=models.PROTECT, related_name="picking_lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    requested_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    picked_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    lot_code = models.CharField(max_length=80, blank=True)
    expiry_date = models.DateField(null=True, blank=True)
    storage_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="picking_lines")
    scanned_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    last_scanned_at = models.DateTimeField(null=True, blank=True)
    exception_code = models.CharField(max_length=30, choices=ExceptionCode.choices, blank=True)
    exception_note = models.CharField(max_length=255, blank=True)


class PickingBackorder(TimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "open", "待补货"
        RELEASED = "released", "已生成补配"
        COMPLETED = "completed", "已补发完成"
        CLOSED = "closed", "已关闭"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=50, unique=True)
    order_line = models.ForeignKey(
        SalesOrderLine, on_delete=models.PROTECT, related_name="picking_backorders"
    )
    source_picking_line = models.OneToOneField(
        PickingLine, on_delete=models.PROTECT, related_name="backorder"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    reason_code = models.CharField(max_length=30, blank=True)
    reason = models.CharField(max_length=255, blank=True)
    expected_restock_date = models.DateField(null=True, blank=True)
    urgency = models.PositiveSmallIntegerField(default=3)
    release_picking = models.ForeignKey(
        PickingList, null=True, blank=True, on_delete=models.PROTECT, related_name="released_backorders"
    )
    closed_reason = models.CharField(max_length=255, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.OPEN)
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="picking_backorders_resolved",
    )

    class Meta:
        ordering = ["-created_at", "number"]


class ScanEvent(TimeStampedModel):
    operation = models.CharField(max_length=30, db_index=True)
    barcode = models.CharField(max_length=120)
    product = models.ForeignKey(Product, null=True, blank=True, on_delete=models.PROTECT)
    storage_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    reference_type = models.CharField(max_length=80, blank=True)
    reference_id = models.CharField(max_length=80, blank=True)
    result = models.CharField(max_length=20, default="accepted")
    message = models.CharField(max_length=255, blank=True)
    scanned_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    warehouse_task = models.ForeignKey(
        "WarehouseExecutionTask", null=True, blank=True, on_delete=models.SET_NULL, related_name="scan_events"
    )


class CycleCountSchedule(TimeStampedModel):
    name = models.CharField(max_length=120)
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT, related_name="cycle_schedules")
    zone = models.ForeignKey(WarehouseZone, null=True, blank=True, on_delete=models.PROTECT)
    storage_bin = models.ForeignKey(StorageBin, null=True, blank=True, on_delete=models.PROTECT)
    category = models.ForeignKey(ProductCategory, null=True, blank=True, on_delete=models.PROTECT)
    frequency_days = models.PositiveIntegerField(default=30)
    abc_class = models.CharField(max_length=1, choices=[("A", "A类"), ("B", "B类"), ("C", "C类")], blank=True)
    risk_threshold = models.DecimalField(max_digits=8, decimal_places=2, default=30)
    max_lines_per_task = models.PositiveIntegerField(default=100)
    blind_count = models.BooleanField(default=True)
    require_recount_on_variance = models.BooleanField(default=True)
    next_count_date = models.DateField()
    active = models.BooleanField(default=True)
    auto_create = models.BooleanField(default=True)
    last_generated_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)

    def clean(self):
        if self.location.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
            raise ValidationError("循环盘点只能选择内部仓库或冻结隔离仓库。")
        if self.zone_id and self.zone.location_id != self.location_id:
            raise ValidationError("所选区域不属于盘点仓库。")
        if self.storage_bin_id and self.storage_bin.zone.location_id != self.location_id:
            raise ValidationError("所选仓位不属于盘点仓库。")
        if self.zone_id and self.storage_bin_id and self.storage_bin.zone_id != self.zone_id:
            raise ValidationError("所选仓位不属于盘点区域。")

    def __str__(self):
        return self.name


class WarehouseSuggestion(TimeStampedModel):
    class SuggestionType(models.TextChoices):
        PUTAWAY = "putaway", "上架建议"
        RELOCATION = "relocation", "移库建议"
        PICK_ROUTE = "pick_route", "拣货路径"

    class Status(models.TextChoices):
        OPEN = "open", "待处理"
        ACCEPTED = "accepted", "已接受"
        COMPLETED = "completed", "已完成"
        DISMISSED = "dismissed", "已忽略"

    suggestion_type = models.CharField(max_length=20, choices=SuggestionType.choices)
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="warehouse_suggestions")
    source_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="outgoing_suggestions"
    )
    destination_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="incoming_suggestions"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    score = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    reason = models.TextField(blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.OPEN)
    source_reference = models.CharField(max_length=120, blank=True)
    priority = models.PositiveSmallIntegerField(default=3)
    due_at = models.DateTimeField(null=True, blank=True)
    accepted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="warehouse_suggestions_completed",
    )
    completed_at = models.DateTimeField(null=True, blank=True)
    generated_by_engine = models.BooleanField(default=False)
    scoring_factors = models.JSONField(default=dict, blank=True)
    baseline_metrics = models.JSONField(default=dict, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)
    executed_movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT,
        related_name="warehouse_suggestion",
    )

    class Meta:
        ordering = ["status", "-score", "-created_at"]


class WarehouseExecutionTask(TimeStampedModel):
    """Scannable execution layer between a warehouse suggestion and stock posting."""

    class Status(models.TextChoices):
        READY = "ready", "待领取"
        IN_PROGRESS = "in_progress", "执行中"
        PAUSED = "paused", "已暂停"
        REVIEW = "review", "待主管复核"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=50, unique=True)
    suggestion = models.OneToOneField(
        WarehouseSuggestion, on_delete=models.PROTECT, related_name="execution_task"
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.READY, db_index=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="warehouse_execution_tasks",
    )
    required_steps = models.JSONField(default=list, blank=True)
    completed_steps = models.JSONField(default=list, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    paused_at = models.DateTimeField(null=True, blank=True)
    pause_reason = models.TextField(blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.TextField(blank=True)
    exception_note = models.TextField(blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="warehouse_execution_tasks_cancelled",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="warehouse_execution_tasks_reviewed",
    )
    executed_movement = models.OneToOneField(
        StockMovement, null=True, blank=True, on_delete=models.PROTECT,
        related_name="warehouse_execution_task",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="warehouse_execution_tasks_created",
    )

    class Meta:
        ordering = ["status", "-created_at"]

    def __str__(self):
        return self.number


class InventoryAutomationRule(TimeStampedModel):
    class RuleType(models.TextChoices):
        AGING = "aging", "库龄与临期"
        CYCLE_COUNT = "cycle_count", "风险盘点"
        SLOTTING = "slotting", "移库优化"
    rule_type = models.CharField(max_length=24, choices=RuleType.choices)
    code = models.CharField(max_length=60, unique=True)
    name = models.CharField(max_length=120)
    active = models.BooleanField(default=True)
    priority = models.PositiveSmallIntegerField(default=100)
    config = models.JSONField(default=dict, blank=True)
    last_run_at = models.DateTimeField(null=True, blank=True)
    last_result = models.JSONField(default=dict, blank=True)
    class Meta:
        ordering = ["rule_type", "priority", "code"]


class InventoryAgingRebuildBatch(TimeStampedModel):
    class Status(models.TextChoices):
        PREVIEW = "preview", "试算"
        APPLIED = "applied", "已执行"
        ROLLED_BACK = "rolled_back", "已回滚"
    number = models.CharField(max_length=50, unique=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PREVIEW)
    changes = models.JSONField(default=list, blank=True)
    comparison = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="aging_rebuilds_created")
    applied_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="aging_rebuilds_applied")
    rolled_back_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="aging_rebuilds_rolled_back")
    applied_at = models.DateTimeField(null=True, blank=True)
    rolled_back_at = models.DateTimeField(null=True, blank=True)
    class Meta:
        ordering = ["-created_at"]
