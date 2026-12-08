from django.conf import settings
from django.db import models
from catalog.models import Product, Supplier
from core.models import TimeStampedModel
from inventory.models import InventoryLocation, StorageBin


class PurchaseOrder(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        CONFIRMED = "confirmed", "已确认"
        SENT = "sent", "已发送供应商"
        SUPPLIER_CONFIRMED = "supplier_confirmed", "供应商已确认"
        PARTIALLY_RECEIVED = "partially_received", "部分到货"
        RECEIVED = "received", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="purchase_orders")
    order_date = models.DateField()
    expected_date = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.DRAFT)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    supplier_confirmed_at = models.DateTimeField(null=True, blank=True)
    supplier_pi_number = models.CharField(max_length=80, blank=True)
    supplier_pi_date = models.DateField(null=True, blank=True)
    supplier_pi_confirmed = models.BooleanField(default=False)
    notes = models.TextField(blank=True)


class PurchaseOrderLine(models.Model):
    order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    received_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    target_unit_price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    price_tolerance_percent = models.DecimalField(max_digits=7, decimal_places=2, default=0)
    supplier_sku = models.CharField(max_length=80, blank=True)
    previous_sku = models.CharField(max_length=80, blank=True)


class SupplierProformaInvoice(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        CONFIRMED = "confirmed", "已确认"
        SUPERSEDED = "superseded", "已被新版本替代"
        CANCELLED = "cancelled", "已取消"

    purchase_order = models.ForeignKey(
        PurchaseOrder, null=True, blank=True, on_delete=models.PROTECT,
        related_name="legacy_supplier_proformas"
    )
    purchase_orders = models.ManyToManyField(
        PurchaseOrder, blank=True, related_name="supplier_proformas"
    )
    number = models.CharField(max_length=80)
    revision = models.PositiveIntegerField(default=1)
    pi_date = models.DateField()
    valid_until = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    total_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL,
        related_name="supplier_proformas_created",
    )

    class Meta:
        ordering = ["-pi_date", "number", "-revision", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["number", "revision"],
                name="uq_supplier_pi_number_revision",
            )
        ]


class SupplierProformaInvoiceLine(models.Model):
    supplier_pi = models.ForeignKey(
        SupplierProformaInvoice, on_delete=models.CASCADE, related_name="lines"
    )
    purchase_order_line = models.ForeignKey(
        PurchaseOrderLine, on_delete=models.PROTECT, related_name="supplier_pi_lines"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_price = models.DecimalField(max_digits=14, decimal_places=4)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["supplier_pi", "purchase_order_line"],
                name="uq_supplier_pi_purchase_line",
            )
        ]


class InboundShipment(TimeStampedModel):
    class Status(models.TextChoices):
        PLANNED = "planned", "计划"
        DEPARTED = "departed", "已离港"
        IN_TRANSIT = "in_transit", "运输中"
        CUSTOMS = "customs", "清关中"
        ARRIVED = "arrived", "已到港"
        PARTIALLY_RECEIVED = "partially_received", "部分收货"
        RECEIVED = "received", "已入库"

    reference = models.CharField(max_length=80, unique=True)
    container_number = models.CharField(max_length=80, blank=True)
    transport_mode = models.CharField(max_length=20, default="sea")
    etd = models.DateField(null=True, blank=True)
    eta = models.DateField(null=True, blank=True)
    actual_departure = models.DateField(null=True, blank=True)
    actual_arrival = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PLANNED)
    purchase_orders = models.ManyToManyField(PurchaseOrder, blank=True, related_name="shipments")
    target_location = models.ForeignKey(
        InventoryLocation, null=True, blank=True, on_delete=models.PROTECT, related_name="inbound_shipments"
    )
    receiving_bin = models.ForeignKey(
        StorageBin, null=True, blank=True, on_delete=models.PROTECT, related_name="inbound_shipments"
    )
    legacy_direct_posting = models.BooleanField(default=True)
    putaway_generated_at = models.DateTimeField(null=True, blank=True)
    source_system = models.CharField(max_length=30, default="manual", db_index=True)
    source_key = models.CharField(max_length=255, blank=True)
    inventory_posting_enabled = models.BooleanField(default=True)
    received_at = models.DateTimeField(null=True, blank=True)
    received_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="received_shipments"
    )
    notes = models.TextField(blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["source_system", "source_key"],
                condition=~models.Q(source_key=""),
                name="uq_inbound_source_key",
            )
        ]


class InboundShipmentLine(models.Model):
    shipment = models.ForeignKey(InboundShipment, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    purchase_order_line = models.ForeignKey(
        PurchaseOrderLine, null=True, blank=True, on_delete=models.SET_NULL, related_name="inbound_lines"
    )
    carton_count = models.PositiveIntegerField(default=0)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    gross_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, null=True, blank=True)
    net_weight_kg = models.DecimalField(max_digits=12, decimal_places=3, null=True, blank=True)
    volume_cbm = models.DecimalField(max_digits=12, decimal_places=4, null=True, blank=True)
    lot_code = models.CharField(max_length=80, blank=True)
    received_date = models.DateField(null=True, blank=True)
    received_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    damaged_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    shortage_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    source_key = models.CharField(max_length=255, blank=True)
    factory_dispatched_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["shipment", "source_key"],
                condition=~models.Q(source_key=""),
                name="uq_inbound_line_source_key",
            )
        ]


class InboundReceipt(TimeStampedModel):
    shipment = models.ForeignKey(InboundShipment, on_delete=models.PROTECT, related_name="receipts")
    receipt_date = models.DateField()
    completed = models.BooleanField(default=False)
    notes = models.TextField(blank=True)
    received_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="inbound_receipts"
    )


class InboundReceiptLine(models.Model):
    receipt = models.ForeignKey(InboundReceipt, on_delete=models.CASCADE, related_name="lines")
    shipment_line = models.ForeignKey(InboundShipmentLine, on_delete=models.PROTECT, related_name="receipt_lines")
    received_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    damaged_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    shortage_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    variance_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["receipt", "shipment_line"],
                name="uq_inbound_receipt_shipment_line",
            )
        ]


class ReplenishmentRun(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "待审核"
        CONVERTED = "converted", "已生成采购单"
        SUPERSEDED = "superseded", "已替代"
        CANCELLED = "cancelled", "已取消"

    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="replenishment_runs"
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="approved_replenishment_runs",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)


class ReplenishmentLine(models.Model):
    class Status(models.TextChoices):
        SUGGESTED = "suggested", "建议采购"
        EXCEPTION = "exception", "待处理"
        EXCLUDED = "excluded", "已排除"
        CONVERTED = "converted", "已生成采购单"

    run = models.ForeignKey(ReplenishmentRun, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    location = models.ForeignKey(InventoryLocation, on_delete=models.PROTECT)
    supplier = models.ForeignKey(Supplier, null=True, blank=True, on_delete=models.PROTECT)
    on_hand_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    reserved_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    incoming_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    projected_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    minimum_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    target_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    average_daily_sales = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    forecast_days = models.PositiveIntegerField(default=0)
    forecast_demand = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    reorder_point = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    effective_target_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    backorder_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    pack_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    recommended_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    adjusted_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    selected_for_purchase = models.BooleanField(default=False)
    review_note = models.CharField(max_length=255, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reviewed_replenishment_lines",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices)
    reason = models.CharField(max_length=255, blank=True)
    purchase_order_line = models.ForeignKey(
        PurchaseOrderLine, null=True, blank=True, on_delete=models.SET_NULL, related_name="replenishment_lines"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["run", "product", "location"], name="uq_replenishment_run_product_location")
        ]


class ReplenishmentPurchaseAllocation(TimeStampedModel):
    replenishment_line = models.ForeignKey(
        ReplenishmentLine, on_delete=models.CASCADE, related_name="purchase_allocations"
    )
    purchase_order_line = models.ForeignKey(
        PurchaseOrderLine, on_delete=models.PROTECT, related_name="replenishment_allocations"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["replenishment_line", "purchase_order_line"],
                name="uq_replenishment_purchase_allocation",
            )
        ]


class InboundImportBatch(TimeStampedModel):
    class Status(models.TextChoices):
        UPLOADED = "uploaded", "已上传"
        READY = "ready", "可导入"
        FAILED = "failed", "校验失败"
        IMPORTED = "imported", "已导入"

    original_filename = models.CharField(max_length=255)
    file = models.FileField(upload_to="inbound-imports/%Y/%m/")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.UPLOADED)
    total_rows = models.PositiveIntegerField(default=0)
    valid_rows = models.PositiveIntegerField(default=0)
    error_rows = models.PositiveIntegerField(default=0)
    inventory_posting_enabled = models.BooleanField(default=True)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class InboundImportRow(models.Model):
    batch = models.ForeignKey(InboundImportBatch, on_delete=models.CASCADE, related_name="rows")
    row_number = models.PositiveIntegerField()
    raw_data = models.JSONField(default=dict)
    normalized_data = models.JSONField(default=dict)
    errors = models.JSONField(default=list)
    is_valid = models.BooleanField(default=False)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["batch", "row_number"], name="uq_inbound_import_batch_row")]


class LandedCost(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        POSTED = "posted", "已入账"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    shipment = models.ForeignKey(
        InboundShipment, null=True, blank=True, on_delete=models.PROTECT,
        related_name="legacy_landed_costs"
    )
    shipments = models.ManyToManyField(
        InboundShipment, blank=True, related_name="landed_costs"
    )
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    allocation_method = models.CharField(max_length=20, default="value")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    posted_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class LandedCostComponent(models.Model):
    landed_cost = models.ForeignKey(LandedCost, on_delete=models.CASCADE, related_name="components")
    component_type = models.CharField(max_length=30)
    description = models.CharField(max_length=255, blank=True)
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    supplier_invoice_number = models.CharField(max_length=80, blank=True)
    invoice_date = models.DateField(null=True, blank=True)


class LandedCostAllocation(models.Model):
    landed_cost = models.ForeignKey(LandedCost, on_delete=models.CASCADE, related_name="allocations")
    shipment_line = models.ForeignKey(InboundShipmentLine, on_delete=models.PROTECT, related_name="cost_allocations")
    allocated_amount = models.DecimalField(max_digits=16, decimal_places=2)
    unit_landed_cost = models.DecimalField(max_digits=16, decimal_places=6)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["landed_cost", "shipment_line"], name="uq_landed_cost_line")]


class InventoryValuationLayer(TimeStampedModel):
    class CostStatus(models.TextChoices):
        BASE = "base", "采购成本"
        LANDED = "landed", "完整到岸成本"

    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="valuation_layers")
    shipment_line = models.ForeignKey(
        InboundShipmentLine, on_delete=models.PROTECT, related_name="valuation_layers"
    )
    landed_cost = models.ForeignKey(
        LandedCost, null=True, blank=True, on_delete=models.PROTECT, related_name="valuation_layers"
    )
    cost_status = models.CharField(max_length=16, choices=CostStatus.choices, default=CostStatus.BASE)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    base_unit_cost_eur = models.DecimalField(max_digits=16, decimal_places=6)
    landed_unit_cost_eur = models.DecimalField(max_digits=16, decimal_places=6)
    total_unit_cost_eur = models.DecimalField(max_digits=16, decimal_places=6)
    posted_at = models.DateTimeField()


class FactoryInventorySnapshot(TimeStampedModel):
    class InventoryType(models.TextChoices):
        FINISHED = "finished", "国内成品"
        WORK_IN_PROGRESS = "wip", "国内在制品"

    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="factory_inventory")
    supplier = models.ForeignKey(
        Supplier, null=True, blank=True, on_delete=models.PROTECT, related_name="factory_inventory"
    )
    inventory_type = models.CharField(max_length=20, choices=InventoryType.choices)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    expected_completion_date = models.DateField(null=True, blank=True)
    source_reference = models.CharField(max_length=120, blank=True)
    snapshot_date = models.DateField()
    notes = models.TextField(blank=True)
    provenance_status = models.CharField(max_length=24, choices=[("verified", "已核验"), ("legacy_unverified", "历史待核验")], default="verified")

    class Meta:
        ordering = ["-snapshot_date", "product__sku", "inventory_type"]
        constraints = [
            models.UniqueConstraint(
                fields=["product", "supplier", "inventory_type", "snapshot_date"],
                name="uq_factory_inventory_snapshot",
            )
        ]


class FactoryInventoryVerification(TimeStampedModel):
    source_snapshot = models.OneToOneField(
        FactoryInventorySnapshot, on_delete=models.PROTECT, related_name="verification"
    )
    original_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    verified_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    quantity_difference = models.DecimalField(max_digits=14, decimal_places=3)
    verification_date = models.DateField()
    evidence_reference = models.CharField(max_length=160)
    notes = models.TextField()
    verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL,
        related_name="factory_inventory_verifications",
    )
    adjustment_movement = models.OneToOneField(
        "FactoryInventoryMovement", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="inventory_verification",
    )

    class Meta:
        ordering = ["-verification_date", "-id"]


class FactoryInventoryDocument(TimeStampedModel):
    class DocumentType(models.TextChoices):
        RECEIPT = "receipt", "国内入库"
        COMPLETION = "completion", "在制转成品"
        DISPATCH = "dispatch", "国内发出"
        ADJUSTMENT = "adjustment", "库存调整"

    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        POSTED = "posted", "已过账"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=50, unique=True)
    document_type = models.CharField(max_length=20, choices=DocumentType.choices)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="factory_inventory_documents")
    purchase_order = models.ForeignKey(
        PurchaseOrder, null=True, blank=True, on_delete=models.PROTECT,
        related_name="legacy_factory_inventory_documents"
    )
    purchase_orders = models.ManyToManyField(
        PurchaseOrder, blank=True, related_name="factory_inventory_documents"
    )
    inbound_shipment = models.ForeignKey(
        InboundShipment, null=True, blank=True, on_delete=models.PROTECT,
        related_name="factory_inventory_documents",
    )
    document_date = models.DateField()
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="factory_inventory_documents_created"
    )
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="factory_inventory_documents_posted",
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="factory_inventory_documents_cancelled",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True)
    ownership_status = models.CharField(max_length=24, choices=[("supplier_owned", "供应商所有"), ("title_pending", "权属待转移"), ("company_owned", "公司所有"), ("legacy_unverified", "历史待核验")], default="supplier_owned")
    title_transfer_date = models.DateField(null=True, blank=True)
    title_evidence_reference = models.CharField(max_length=160, blank=True)
    reversal_of = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="reversals")

    class Meta:
        ordering = ["-document_date", "-id"]
        constraints = [models.UniqueConstraint(fields=["reversal_of"], condition=models.Q(reversal_of__isnull=False), name="uq_factory_inventory_document_reversal")]


class FactoryInventoryDocumentLine(models.Model):
    document = models.ForeignKey(FactoryInventoryDocument, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="factory_inventory_document_lines")
    purchase_order_line = models.ForeignKey(
        PurchaseOrderLine, null=True, blank=True, on_delete=models.PROTECT,
        related_name="factory_inventory_document_lines",
    )
    production_task = models.ForeignKey("FactoryProductionTask", null=True, blank=True, on_delete=models.PROTECT, related_name="inventory_document_lines")
    inbound_shipment_line = models.ForeignKey(InboundShipmentLine, null=True, blank=True, on_delete=models.PROTECT, related_name="factory_inventory_document_lines")
    inventory_type = models.CharField(max_length=20, choices=FactoryInventorySnapshot.InventoryType.choices, default=FactoryInventorySnapshot.InventoryType.FINISHED)
    quantity_delta = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    expected_completion_date = models.DateField(null=True, blank=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=~models.Q(quantity_delta=0),
                name="factory_inventory_document_line_nonzero",
            )
        ]


class SupplierFactorySite(TimeStampedModel):
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="factory_sites")
    code = models.CharField(max_length=40)
    name = models.CharField(max_length=160)
    address = models.TextField(blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["supplier__name", "code"]
        constraints = [models.UniqueConstraint(fields=["supplier", "code"], name="uq_supplier_factory_site")]


class FactoryProductionTask(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "pending", "未开工"
        IN_PRODUCTION = "in_production", "生产中"
        COMPLETED = "completed", "已完工"
        STAGED = "staged", "验收待发"
        PARTIALLY_DISPATCHED = "partially_dispatched", "部分发运"
        DISPATCHED = "dispatched", "已发运"
        REJECTED = "rejected", "全部不合格"
        CANCELLED = "cancelled", "已取消"

    class OwnershipStatus(models.TextChoices):
        SUPPLIER_OWNED = "supplier_owned", "供应商所有"
        TITLE_PENDING = "title_pending", "权属待转移"
        COMPANY_OWNED = "company_owned", "公司所有"

    purchase_order_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.PROTECT, related_name="production_tasks")
    factory_site = models.ForeignKey(SupplierFactorySite, null=True, blank=True, on_delete=models.PROTECT, related_name="production_tasks")
    batch_code = models.CharField(max_length=80, default="MAIN")
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.PENDING)
    planned_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    in_production_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    completed_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    rejected_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    staged_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    dispatched_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    expected_completion_date = models.DateField(null=True, blank=True)
    ownership_status = models.CharField(max_length=24, choices=OwnershipStatus.choices, default=OwnershipStatus.SUPPLIER_OWNED)
    title_transfer_date = models.DateField(null=True, blank=True)
    title_evidence_reference = models.CharField(max_length=160, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="factory_production_tasks_created")
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="factory_production_tasks_updated")

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["purchase_order_line", "batch_code"], name="uq_factory_production_task_batch"),
            models.CheckConstraint(condition=models.Q(planned_quantity__gt=0), name="factory_production_planned_positive"),
        ]


class FactoryProductionUpdate(TimeStampedModel):
    task = models.ForeignKey(FactoryProductionTask, on_delete=models.PROTECT, related_name="updates")
    report_date = models.DateField()
    status = models.CharField(max_length=32, choices=FactoryProductionTask.Status.choices)
    in_production_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    completed_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    rejected_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    staged_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    dispatched_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    source_stage = models.CharField(max_length=32, blank=True)
    target_stage = models.CharField(max_length=32, blank=True)
    quantity_delta = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    factory_site = models.ForeignKey(
        SupplierFactorySite, null=True, blank=True, on_delete=models.PROTECT,
        related_name="production_updates",
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="factory_production_updates")

    class Meta:
        ordering = ["-report_date", "-id"]


class FactoryInventoryMovement(TimeStampedModel):
    document_line = models.ForeignKey(FactoryInventoryDocumentLine, null=True, blank=True, on_delete=models.PROTECT, related_name="movements")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="factory_inventory_movements")
    supplier = models.ForeignKey(Supplier, null=True, blank=True, on_delete=models.PROTECT, related_name="factory_inventory_movements")
    inventory_type = models.CharField(max_length=20, choices=FactoryInventorySnapshot.InventoryType.choices)
    quantity_delta = models.DecimalField(max_digits=14, decimal_places=3)
    balance_after = models.DecimalField(max_digits=14, decimal_places=3)
    movement_date = models.DateField()
    source_reference = models.CharField(max_length=160)
    ownership_status = models.CharField(max_length=24, default="company_owned")
    provenance_status = models.CharField(max_length=24, default="verified")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="factory_inventory_movements_created")

    class Meta:
        ordering = ["-movement_date", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["document_line"], condition=models.Q(document_line__isnull=False), name="uq_factory_inventory_movement_document_line"),
        ]
