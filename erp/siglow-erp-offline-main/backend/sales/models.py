from datetime import date, timedelta
from decimal import Decimal
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.utils import timezone
from catalog.models import Customer, Product, ProductCategory
from core.models import TimeStampedModel


class SalesOrder(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        CONFIRMED = "confirmed", "已确认"
        ALLOCATED = "allocated", "已分配"
        PICKING = "picking", "配货中"
        PARTIALLY_SHIPPED = "partially_shipped", "部分发货"
        SHIPPED = "shipped", "已发货"
        INVOICED = "invoiced", "已开票"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="orders")
    customer_po = models.CharField(max_length=100, blank=True)
    external_order_id = models.CharField(max_length=120, blank=True, null=True, unique=True)
    source = models.CharField(max_length=30, default="manual")
    order_date = models.DateField()
    requested_delivery_date = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    shipping_address = models.TextField(blank=True)
    payment_terms = models.CharField(max_length=255, blank=True)
    delivery_terms = models.CharField(max_length=255, blank=True)
    notes = models.TextField(blank=True)
    sales_owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_sales_orders",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="created_sales_orders"
    )
    confirmed_at = models.DateTimeField(null=True, blank=True)
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="confirmed_sales_orders",
    )
    approval_status = models.CharField(max_length=20, default="not_required", db_index=True)
    hold_reason = models.CharField(max_length=255, blank=True)

    @property
    def total(self):
        return sum((line.line_total for line in self.lines.all()), Decimal("0"))

    @property
    def vat_total(self):
        return sum((line.vat_amount for line in self.lines.all()), Decimal("0"))

    @property
    def gross_total(self):
        return self.total + self.vat_total

    def mark_confirmed(self, user):
        self.status = self.Status.CONFIRMED
        self.confirmed_at = timezone.now()
        self.confirmed_by = user

    def __str__(self):
        return self.number


class SalesOrderLine(models.Model):
    order = models.ForeignKey(SalesOrder, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    description = models.CharField(max_length=255, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(Decimal("0"))])
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    price_source = models.CharField(max_length=30, default="sales_price")
    applied_promotion = models.ForeignKey(
        "Promotion", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales_order_lines"
    )
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    pricing_trace = models.JSONField(default=dict, blank=True)

    @property
    def line_total(self):
        return self.quantity * self.unit_price * (Decimal("1") - self.discount_percent / Decimal("100"))

    @property
    def vat_amount(self):
        return self.line_total * (self.vat_rate or Decimal("0")) / Decimal("100")

    @property
    def shipped_quantity(self):
        return sum(
            (line.quantity for line in self.delivery_lines.filter(delivery_note__status="shipped")),
            Decimal("0"),
        )


class SalesCommissionAssignment(models.Model):
    order = models.ForeignKey(SalesOrder, on_delete=models.CASCADE, related_name="commission_assignments")
    salesperson = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="sales_commission_assignments"
    )
    share_percent = models.DecimalField(
        max_digits=5, decimal_places=2, default=100,
        validators=[MinValueValidator(Decimal("0.01")), MaxValueValidator(Decimal("100"))],
    )
    role = models.CharField(max_length=60, blank=True)
    salesperson_name_snapshot = models.CharField(max_length=160, blank=True)
    share_percent_snapshot = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    role_snapshot = models.CharField(max_length=60, blank=True)
    locked_at = models.DateTimeField(null=True, blank=True, db_index=True)
    locked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="locked_sales_commission_assignments",
    )

    @property
    def is_locked(self):
        return self.locked_at is not None

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order", "salesperson"], name="uq_order_commission_salesperson")
        ]


class ProformaInvoice(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ISSUED = "issued", "已开具"
        PARTIALLY_PAID = "partially_paid", "部分收款"
        PAID = "paid", "已结清"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="proformas")
    stage_sequence = models.PositiveIntegerField(default=1)
    stage_code = models.CharField(max_length=40, default="deposit")
    version = models.PositiveIntegerField(default=1)
    revised_from = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="revisions"
    )
    issue_date = models.DateField()
    valid_until = models.DateField(null=True, blank=True)
    payment_instructions = models.TextField(blank=True)
    payment_stage = models.CharField(max_length=80, blank=True)
    payment_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, validators=[MinValueValidator(Decimal("0.01")), MaxValueValidator(Decimal("100"))])
    amount_due = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    issued_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["order", "stage_sequence", "version"], name="uq_order_pi_stage_version"
            )
        ]

    @property
    def paid_amount(self):
        return sum((receipt.available_amount for receipt in self.payment_receipts.all()), Decimal("0"))

    @property
    def outstanding_amount(self):
        due = self.amount_due if self.amount_due is not None else self.order.gross_total
        return max(due - self.paid_amount, Decimal("0"))

    @property
    def issue_block_reason(self):
        if self.status != self.Status.DRAFT:
            return "只有草稿 PI 可以签发。"
        if self.order.status == SalesOrder.Status.CANCELLED:
            return "销售订单已取消，不能签发 PI。"
        if self.amount_due is None or self.amount_due <= 0:
            return "本阶段应收金额必须大于零。"
        if self.valid_until and self.valid_until < date.today():
            return "PI 已超过有效期，不能签发。"
        latest_version = self.order.proformas.filter(stage_sequence=self.stage_sequence).aggregate(
            value=models.Max("version")
        )["value"] or self.version
        if self.version < latest_version:
            return "该 PI 已存在更新版本，只能签发最新版本。"
        return ""

    @property
    def can_issue(self):
        return not self.issue_block_reason

    def __str__(self):
        return self.number


class Quotation(TimeStampedModel):
    class Language(models.TextChoices):
        ITALIAN = "it", "Italiano"
        ENGLISH = "en", "English"
        CHINESE = "zh", "简体中文"

    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        PENDING_APPROVAL = "pending_approval", "待审批"
        APPROVED = "approved", "已批准"
        SENT = "sent", "已发送"
        ACCEPTED = "accepted", "已接受"
        REJECTED = "rejected", "已拒绝"
        EXPIRED = "expired", "已过期"
        CONVERTED = "converted", "已转订单"

    number = models.CharField(max_length=40)
    version = models.PositiveIntegerField(default=1)
    revised_from = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="revisions"
    )
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="quotations")
    customer_reference = models.CharField(max_length=100, blank=True)
    language = models.CharField(max_length=2, choices=Language.choices, default=Language.ITALIAN)
    contact_name = models.CharField(max_length=120, blank=True)
    contact_email = models.EmailField(blank=True)
    customer_name_snapshot = models.CharField(max_length=255, blank=True)
    customer_vat_snapshot = models.CharField(max_length=32, blank=True)
    billing_address_snapshot = models.TextField(blank=True)
    shipping_address_snapshot = models.TextField(blank=True)
    issue_date = models.DateField()
    valid_until = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    payment_terms = models.CharField(max_length=255, blank=True)
    delivery_terms = models.CharField(max_length=255, blank=True)
    incoterm = models.CharField(max_length=20, blank=True)
    incoterm_place = models.CharField(max_length=120, blank=True)
    delivery_lead_days = models.PositiveIntegerField(null=True, blank=True)
    notes = models.TextField(blank=True)
    converted_order = models.OneToOneField(
        SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="source_quotation"
    )
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    sales_owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_quotations",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="approved_quotations"
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    approval_reason = models.CharField(max_length=255, blank=True)
    contract_waiver_reason = models.CharField(max_length=255, blank=True)
    contract_waived_at = models.DateTimeField(null=True, blank=True)
    contract_waived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="waived_contract_quotations",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["number", "version"], name="uq_quotation_number_version")
        ]

    @property
    def subtotal(self):
        return sum((line.net_total for line in self.lines.all()), Decimal("0"))

    @property
    def vat_total(self):
        return sum((line.vat_amount for line in self.lines.all()), Decimal("0"))

    @property
    def total(self):
        return self.subtotal + self.vat_total

    @property
    def document_number(self):
        return f"{self.number}/V{self.version}"

    def __str__(self):
        return self.number


class QuotationLine(models.Model):
    quotation = models.ForeignKey(Quotation, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    sku_snapshot = models.CharField(max_length=80, blank=True)
    ean_snapshot = models.CharField(max_length=32, blank=True)
    product_name_snapshot = models.CharField(max_length=255, blank=True)
    uom_snapshot = models.CharField(max_length=20, blank=True)
    description = models.CharField(max_length=255, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(Decimal("0"))])
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=22)
    vat_override_reason = models.CharField(max_length=255, blank=True)
    price_source = models.CharField(max_length=30, default="sales_price")
    applied_promotion = models.ForeignKey(
        "Promotion", null=True, blank=True, on_delete=models.SET_NULL, related_name="quotation_lines"
    )
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    pricing_trace = models.JSONField(default=dict, blank=True)

    @property
    def net_total(self):
        return self.quantity * self.unit_price * (Decimal("1") - self.discount_percent / Decimal("100"))

    @property
    def vat_amount(self):
        return self.net_total * self.vat_rate / Decimal("100")


class QuotationFollowUp(TimeStampedModel):
    class Stage(models.TextChoices):
        TO_CONTACT = "to_contact", "待联系"
        WAITING_REPLY = "waiting_reply", "等待回复"
        PRICE_NEGOTIATION = "price_negotiation", "价格协商"
        SAMPLE_CONFIRMATION = "sample_confirmation", "样品确认"
        WAITING_CONFIRMATION = "waiting_confirmation", "等待客户确认"
        POSTPONED = "postponed", "暂缓"
        LOST = "lost", "未成交"

    quotation = models.ForeignKey(Quotation, on_delete=models.CASCADE, related_name="follow_ups")
    stage = models.CharField(max_length=30, choices=Stage.choices, default=Stage.WAITING_REPLY)
    content = models.TextField()
    next_action = models.CharField(max_length=255, blank=True)
    contacted_at = models.DateTimeField(default=timezone.now)
    next_follow_up_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-contacted_at", "-id"]


class SalesContract(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        PENDING_SIGNATURE = "pending_signature", "待签署"
        ACTIVE = "active", "履行中"
        COMPLETED = "completed", "已完成"
        TERMINATED = "terminated", "已终止"
        EXPIRED = "expired", "已到期"

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="sales_contracts")
    quotation = models.ForeignKey(Quotation, null=True, blank=True, on_delete=models.PROTECT, related_name="contracts")
    order = models.ForeignKey(SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="contracts")
    start_date = models.DateField()
    end_date = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    contract_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    payment_terms = models.CharField(max_length=255, blank=True)
    delivery_terms = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    signed_at = models.DateTimeField(null=True, blank=True)
    activated_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    terminated_at = models.DateTimeField(null=True, blank=True)
    termination_reason = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    def __str__(self):
        return self.number


class SalesContractOrder(TimeStampedModel):
    contract = models.ForeignKey(SalesContract, on_delete=models.CASCADE, related_name="order_links")
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="contract_links")
    linked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="linked_contract_orders",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["contract", "order"], name="uq_contract_order_link")
        ]


class CommercialInvoice(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        FINALIZED = "finalized", "已确认"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=40, unique=True)
    quotation = models.OneToOneField(Quotation, null=True, blank=True, on_delete=models.PROTECT, related_name="commercial_invoice")
    delivery_note = models.OneToOneField("fulfillment.DeliveryNote", null=True, blank=True, on_delete=models.PROTECT, related_name="commercial_invoice")
    order = models.ForeignKey(SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="commercial_invoices")
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="commercial_invoices")
    customer_name_snapshot = models.CharField(max_length=255)
    billing_address_snapshot = models.TextField(blank=True)
    shipping_address_snapshot = models.TextField(blank=True)
    customer_vat_snapshot = models.CharField(max_length=32, blank=True)
    issue_date = models.DateField()
    currency = models.CharField(max_length=3, default="EUR")
    incoterm = models.CharField(max_length=20, blank=True)
    payment_terms = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    @property
    def subtotal(self):
        return sum((line.net_total for line in self.lines.all()), Decimal("0"))

    @property
    def vat_total(self):
        return sum((line.vat_amount for line in self.lines.all()), Decimal("0"))

    @property
    def total(self):
        return self.subtotal + self.vat_total

    def __str__(self):
        return self.number


class CommercialInvoiceLine(models.Model):
    invoice = models.ForeignKey(CommercialInvoice, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, null=True, blank=True, on_delete=models.PROTECT)
    sku_snapshot = models.CharField(max_length=80, blank=True)
    description = models.CharField(max_length=255)
    uom_snapshot = models.CharField(max_length=20, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(Decimal("0"))])
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=22)

    @property
    def net_total(self):
        return self.quantity * self.unit_price * (Decimal("1") - self.discount_percent / Decimal("100"))

    @property
    def vat_amount(self):
        return self.net_total * self.vat_rate / Decimal("100")


class SalesInvoice(TimeStampedModel):
    class SdiDocumentType(models.TextChoices):
        IMMEDIATE = "TD01", "即时发票 TD01"
        DEFERRED = "TD24", "延迟发票 TD24"

    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ISSUED = "issued", "已开具"
        PARTIALLY_PAID = "partially_paid", "部分回款"
        PAID = "paid", "已结清"
        CANCELLED = "cancelled", "已取消"

    class SdiStatus(models.TextChoices):
        NOT_CONFIGURED = "not_configured", "未配置"
        READY = "ready", "待发送"
        SENT = "sent", "已发送"
        DELIVERED = "delivered", "已送达"
        REJECTED = "rejected", "被拒绝"

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="sales_invoices")
    order = models.ForeignKey(SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="invoices")
    delivery_note = models.ForeignKey(
        "fulfillment.DeliveryNote", null=True, blank=True, on_delete=models.PROTECT, related_name="invoices"
    )
    invoice_date = models.DateField()
    operation_date = models.DateField(null=True, blank=True)
    sdi_document_type = models.CharField(
        max_length=4, choices=SdiDocumentType.choices, default=SdiDocumentType.IMMEDIATE
    )
    due_date = models.DateField(null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    sdi_status = models.CharField(max_length=20, choices=SdiStatus.choices, default=SdiStatus.NOT_CONFIGURED)
    sdi_external_id = models.CharField(max_length=120, blank=True)
    sdi_last_error = models.TextField(blank=True)
    sdi_submitted_at = models.DateTimeField(null=True, blank=True)
    sdi_receipt_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reviewed_sales_invoices",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)
    issued_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="issued_sales_invoices",
    )
    issued_at = models.DateTimeField(null=True, blank=True)
    sdi_prepared_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="prepared_sdi_sales_invoices",
    )

    @property
    def subtotal(self):
        return sum((line.net_total for line in self.lines.all()), Decimal("0"))

    @property
    def vat_total(self):
        return sum((line.vat_amount for line in self.lines.all()), Decimal("0"))

    @property
    def total(self):
        return self.subtotal + self.vat_total

    @property
    def paid_amount(self):
        return sum((allocation.amount for allocation in self.payment_allocations.all()), Decimal("0"))

    @property
    def credited_amount(self):
        return sum((allocation.amount for allocation in self.credit_allocations.all()), Decimal("0"))

    @property
    def settled_amount(self):
        return self.paid_amount + self.credited_amount

    @property
    def outstanding_amount(self):
        return max(self.total - self.settled_amount, Decimal("0"))

    @property
    def sdi_submission_deadline(self):
        operation_date = self.operation_date or (
            self.delivery_note.issue_date if self.delivery_note_id else self.invoice_date
        )
        if self.sdi_document_type == self.SdiDocumentType.DEFERRED:
            if operation_date.month == 12:
                return date(operation_date.year + 1, 1, 15)
            return date(operation_date.year, operation_date.month + 1, 15)
        return operation_date + timedelta(days=12)

    def __str__(self):
        return self.number


class SalesInvoiceLine(models.Model):
    invoice = models.ForeignKey(SalesInvoice, on_delete=models.CASCADE, related_name="lines")
    product = models.ForeignKey(Product, null=True, blank=True, on_delete=models.PROTECT)
    order_line = models.ForeignKey(
        SalesOrderLine, null=True, blank=True, on_delete=models.PROTECT, related_name="invoice_lines"
    )
    delivery_note_line = models.ForeignKey(
        "fulfillment.DeliveryNoteLine", null=True, blank=True, on_delete=models.PROTECT,
        related_name="invoice_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(Decimal("0"))])
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=22)

    @property
    def net_total(self):
        return self.quantity * self.unit_price * (Decimal("1") - self.discount_percent / Decimal("100"))

    @property
    def vat_amount(self):
        return self.net_total * self.vat_rate / Decimal("100")


class SalesInvoiceDocument(TimeStampedModel):
    class Kind(models.TextChoices):
        PDF = "pdf", "PDF"
        XLSX = "xlsx", "Excel"

    invoice = models.ForeignKey(SalesInvoice, on_delete=models.PROTECT, related_name="document_archives")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    version = models.PositiveIntegerField(default=1)
    filename = models.CharField(max_length=255)
    content_type = models.CharField(max_length=100)
    content = models.BinaryField()
    sha256 = models.CharField(max_length=64)
    snapshot = models.JSONField(default=dict)
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["invoice_id", "kind", "-version"]
        constraints = [
            models.UniqueConstraint(fields=["invoice", "kind", "version"], name="uq_invoice_document_version")
        ]


class FiscalXmlArchive(TimeStampedModel):
    class DocumentType(models.TextChoices):
        INVOICE = "invoice", "Fattura"
        CREDIT_NOTE = "credit_note", "Nota di credito"

    invoice = models.ForeignKey(
        SalesInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="fiscal_xml_archives"
    )
    credit_note = models.ForeignKey(
        "CreditNote", null=True, blank=True, on_delete=models.PROTECT, related_name="fiscal_xml_archives"
    )
    document_type = models.CharField(max_length=20, choices=DocumentType.choices)
    version = models.PositiveIntegerField(default=1)
    filename = models.CharField(max_length=255)
    content = models.BinaryField()
    sha256 = models.CharField(max_length=64)
    snapshot = models.JSONField(default=dict)
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-created_at", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(invoice__isnull=False, credit_note__isnull=True)
                    | models.Q(invoice__isnull=True, credit_note__isnull=False)
                ),
                name="fiscal_xml_exactly_one_document",
            ),
            models.UniqueConstraint(
                fields=["invoice", "version"],
                condition=models.Q(invoice__isnull=False),
                name="uq_invoice_fiscal_xml_version",
            ),
            models.UniqueConstraint(
                fields=["credit_note", "version"],
                condition=models.Q(credit_note__isnull=False),
                name="uq_credit_note_fiscal_xml_version",
            ),
        ]


class PaymentReceipt(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        REVIEWED = "reviewed", "已复核"
        POSTED = "posted", "已入账"
        REVERSED = "reversed", "已冲销"

    class Method(models.TextChoices):
        BANK = "bank", "银行转账"
        CASH = "cash", "现金"
        CARD = "card", "银行卡"
        OTHER = "other", "其他"

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="payment_receipts")
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    contract = models.ForeignKey(
        SalesContract, null=True, blank=True, on_delete=models.PROTECT, related_name="payment_receipts"
    )
    order = models.ForeignKey(
        SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="payment_receipts"
    )
    proforma = models.ForeignKey(
        ProformaInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="payment_receipts"
    )
    payment_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.POSTED, db_index=True)
    method = models.CharField(max_length=20, choices=Method.choices, default=Method.BANK)
    reference = models.CharField(max_length=120, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reviewed_payment_receipts",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="posted_payment_receipts",
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reversed_payment_receipts",
    )
    reversed_at = models.DateTimeField(null=True, blank=True)

    @property
    def allocated_amount(self):
        return sum((allocation.amount for allocation in self.allocations.all()), Decimal("0"))

    @property
    def refunded_amount(self):
        return sum(
            (refund.amount for refund in self.refunds.all() if refund.status == PaymentRefund.Status.PAID),
            Decimal("0"),
        )

    @property
    def available_amount(self):
        if self.status == self.Status.REVERSED:
            return Decimal("0")
        return max(self.amount - self.refunded_amount, Decimal("0"))

    @property
    def unallocated_amount(self):
        return max(self.available_amount - self.allocated_amount, Decimal("0"))

    def __str__(self):
        return self.number


class PaymentAllocation(models.Model):
    receipt = models.ForeignKey(PaymentReceipt, on_delete=models.CASCADE, related_name="allocations")
    invoice = models.ForeignKey(SalesInvoice, on_delete=models.PROTECT, related_name="payment_allocations")
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])

    class Meta:
        constraints = [models.UniqueConstraint(fields=["receipt", "invoice"], name="uq_receipt_invoice_allocation")]


class CreditNote(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ISSUED = "issued", "已开具"
        PARTIALLY_SETTLED = "partially_settled", "部分处理"
        SETTLED = "settled", "已处理"
        CANCELLED = "cancelled", "已取消"

    SdiStatus = SalesInvoice.SdiStatus

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="credit_notes")
    sales_return = models.OneToOneField(
        "inventory.SalesReturn", on_delete=models.PROTECT, related_name="credit_note"
    )
    invoice = models.ForeignKey(SalesInvoice, on_delete=models.PROTECT, related_name="credit_notes")
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="credit_notes")
    issue_date = models.DateField()
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.DRAFT)
    sdi_status = models.CharField(
        max_length=20, choices=SalesInvoice.SdiStatus.choices,
        default=SalesInvoice.SdiStatus.NOT_CONFIGURED,
    )
    sdi_external_id = models.CharField(max_length=120, blank=True)
    sdi_last_error = models.TextField(blank=True)
    sdi_submitted_at = models.DateTimeField(null=True, blank=True)
    sdi_receipt_at = models.DateTimeField(null=True, blank=True)
    reason = models.TextField()
    notes = models.TextField(blank=True)
    issued_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    @property
    def subtotal(self):
        return sum((line.net_total for line in self.lines.all()), Decimal("0"))

    @property
    def vat_total(self):
        return sum((line.vat_amount for line in self.lines.all()), Decimal("0"))

    @property
    def total(self):
        return self.subtotal + self.vat_total

    @property
    def applied_amount(self):
        return sum((allocation.amount for allocation in self.allocations.all()), Decimal("0"))

    @property
    def refunded_amount(self):
        return sum(
            (refund.amount for refund in self.refunds.all() if refund.status == PaymentRefund.Status.PAID),
            Decimal("0"),
        )

    @property
    def available_amount(self):
        return max(self.total - self.applied_amount - self.refunded_amount, Decimal("0"))

    def __str__(self):
        return self.number


class CreditNoteLine(models.Model):
    credit_note = models.ForeignKey(CreditNote, on_delete=models.CASCADE, related_name="lines")
    return_line = models.OneToOneField(
        "inventory.SalesReturnLine", on_delete=models.PROTECT, related_name="credit_note_line"
    )
    invoice_line = models.ForeignKey(SalesInvoiceLine, on_delete=models.PROTECT, related_name="credit_note_lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, validators=[MinValueValidator(Decimal("0"))])
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=22)

    @property
    def net_total(self):
        return self.quantity * self.unit_price * (Decimal("1") - self.discount_percent / Decimal("100"))

    @property
    def vat_amount(self):
        return self.net_total * self.vat_rate / Decimal("100")


class CreditNoteAllocation(models.Model):
    credit_note = models.ForeignKey(CreditNote, on_delete=models.CASCADE, related_name="allocations")
    invoice = models.ForeignKey(SalesInvoice, on_delete=models.PROTECT, related_name="credit_allocations")
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["credit_note", "invoice"], name="uq_credit_note_invoice_allocation")
        ]


class PaymentRefund(TimeStampedModel):
    class Status(models.TextChoices):
        REQUESTED = "requested", "待审批"
        APPROVED = "approved", "已批准"
        REJECTED = "rejected", "已驳回"
        PAID = "paid", "已退款"
        FAILED = "failed", "付款失败"
        REVERSED = "reversed", "已冲销"

    number = models.CharField(max_length=40, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="payment_refunds")
    receipt = models.ForeignKey(
        PaymentReceipt, null=True, blank=True, on_delete=models.PROTECT, related_name="refunds"
    )
    credit_note = models.ForeignKey(
        CreditNote, null=True, blank=True, on_delete=models.PROTECT, related_name="refunds"
    )
    refund_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    currency = models.CharField(max_length=3, default="EUR")
    method = models.CharField(max_length=20, choices=PaymentReceipt.Method.choices, default=PaymentReceipt.Method.BANK)
    reference = models.CharField(max_length=120, blank=True)
    reason = models.TextField()
    notes = models.TextField(blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.REQUESTED, db_index=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="payment_refunds_reviewed",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)
    paid_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="payment_refunds_paid",
    )
    paid_at = models.DateTimeField(null=True, blank=True)
    failure_reason = models.TextField(blank=True)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="payment_refunds_reversed",
    )
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversal_reason = models.TextField(blank=True)
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class CommissionPolicy(TimeStampedModel):
    """Versioned commission rule used when an order/quotation line snapshot is created."""

    code = models.CharField(max_length=40)
    version = models.PositiveIntegerField(default=1)
    name = models.CharField(max_length=160)
    customer = models.ForeignKey(
        Customer, null=True, blank=True, on_delete=models.PROTECT, related_name="commission_policies"
    )
    category = models.ForeignKey(
        ProductCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="commission_policies"
    )
    product = models.ForeignKey(
        Product, null=True, blank=True, on_delete=models.PROTECT, related_name="commission_policies"
    )
    effective_from = models.DateField()
    effective_until = models.DateField(null=True, blank=True)
    commission_rate = models.DecimalField(
        max_digits=5, decimal_places=2,
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))],
    )
    priority = models.IntegerField(default=0)
    active = models.BooleanField(default=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-effective_from", "-priority", "code", "-version"]
        constraints = [
            models.UniqueConstraint(fields=["code", "version"], name="uq_commission_policy_version")
        ]

    def clean(self):
        from django.core.exceptions import ValidationError

        if self.effective_until and self.effective_until < self.effective_from:
            raise ValidationError({"effective_until": "失效日期不能早于生效日期。"})


class Promotion(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ACTIVE = "active", "进行中"
        ENDED = "ended", "已结束"
        CANCELLED = "cancelled", "已取消"

    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=160)
    category = models.ForeignKey(
        ProductCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="promotions"
    )
    start_date = models.DateField()
    end_date = models.DateField()
    default_discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0, help_text="历史兼容字段；新记录请使用 commission_policy。")
    commission_policy = models.ForeignKey(
        CommissionPolicy, null=True, blank=True, on_delete=models.PROTECT,
        related_name="promotions", help_text="促销只引用版本化佣金政策，不另建佣金规则。"
    )
    priority = models.IntegerField(default=0, help_text="Higher values win when promotions overlap.")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-start_date", "code"]

    def clean(self):
        from django.core.exceptions import ValidationError

        if self.end_date < self.start_date:
            raise ValidationError({"end_date": "结束日期不能早于开始日期。"})

    def __str__(self):
        return f"{self.code} - {self.name}"


class PromotionItem(models.Model):
    promotion = models.ForeignKey(Promotion, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="promotion_items")
    promotional_price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, help_text="历史兼容字段；新记录请使用 commission_policy。")
    commission_policy = models.ForeignKey(
        CommissionPolicy, null=True, blank=True, on_delete=models.PROTECT,
        related_name="promotion_items"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["promotion", "product"], name="uq_promotion_product")
        ]
