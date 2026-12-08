from django.conf import settings
import uuid
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from decimal import Decimal
from catalog.models import Customer, Product, Supplier
from core.models import TimeStampedModel
from purchasing.models import InventoryValuationLayer, PurchaseOrder
from sales.models import PaymentReceipt, SalesInvoice, SalesOrder, SalesOrderLine


class ExchangeRate(TimeStampedModel):
    class Status(models.TextChoices):
        REFERENCE = "reference", "参考汇率"
        APPROVED = "approved", "已审核"

    rate_date = models.DateField()
    source_currency = models.CharField(max_length=3)
    target_currency = models.CharField(max_length=3, default="EUR")
    rate = models.DecimalField(max_digits=14, decimal_places=6)
    source = models.CharField(max_length=80, default="manual")
    source_url = models.URLField(blank=True)
    retrieved_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.REFERENCE)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="approved_exchange_rates",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    notes = models.CharField(max_length=255, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["rate_date", "source_currency", "target_currency"], name="uq_exchange_rate_day_pair")]
        ordering = ["-rate_date", "source_currency"]

    def save(self, *args, **kwargs):
        self.source_currency = self.source_currency.upper()
        self.target_currency = self.target_currency.upper()
        self.rate = Decimal(str(self.rate))
        if self.rate <= 0:
            raise ValidationError({"rate": "汇率必须大于 0。"})
        super().save(*args, **kwargs)


class BankStatement(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        RECONCILING = "reconciling", "对账中"
        RECONCILED = "reconciled", "已完成"

    reference = models.CharField(max_length=80, unique=True)
    bank_name = models.CharField(max_length=120)
    account_name = models.CharField(max_length=120, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    period_start = models.DateField()
    period_end = models.DateField()
    opening_balance = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    closing_balance = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class BankStatementLine(models.Model):
    statement = models.ForeignKey(BankStatement, on_delete=models.CASCADE, related_name="lines")
    transaction_date = models.DateField()
    value_date = models.DateField(null=True, blank=True)
    description = models.CharField(max_length=255)
    counterparty = models.CharField(max_length=180, blank=True)
    bank_reference = models.CharField(max_length=120, blank=True)
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    matched = models.BooleanField(default=False)
    fingerprint = models.CharField(max_length=64, unique=True, default=uuid.uuid4)


class ReconciliationMatch(TimeStampedModel):
    class Status(models.TextChoices):
        SUGGESTED = "suggested", "待复核"
        CONFIRMED = "confirmed", "已入账"
        REJECTED = "rejected", "已拒绝"

    statement_line = models.ForeignKey(BankStatementLine, on_delete=models.PROTECT, related_name="matches")
    receipt = models.ForeignKey(PaymentReceipt, null=True, blank=True, on_delete=models.PROTECT, related_name="bank_matches")
    invoice = models.ForeignKey(SalesInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="bank_matches")
    customer = models.ForeignKey(Customer, null=True, blank=True, on_delete=models.PROTECT, related_name="bank_matches")
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    invoice_amount = models.DecimalField(
        max_digits=16, decimal_places=2, default=0,
        help_text="Amount cleared in the invoice currency.",
    )
    exchange_rate = models.DecimalField(
        max_digits=18, decimal_places=8, default=1,
        help_text="Invoice currency amount per one bank statement currency unit.",
    )
    fee_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    tolerance_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    rate_source = models.CharField(max_length=80, blank=True)
    matched_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    note = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.SUGGESTED, db_index=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reconciliation_matches_reviewed",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)


class AccountingExport(TimeStampedModel):
    period_start = models.DateField()
    period_end = models.DateField()
    export_type = models.CharField(max_length=30, default="vat_register")
    status = models.CharField(max_length=20, default="generated")
    row_count = models.PositiveIntegerField(default=0)
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    parameters = models.JSONField(default=dict, blank=True)


class SupplierInvoice(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        APPROVED = "approved", "已审核"
        PARTIALLY_PAID = "partially_paid", "部分付款"
        PAID = "paid", "已付清"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=60, unique=True)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="supplier_invoices")
    purchase_order = models.ForeignKey(
        PurchaseOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="supplier_invoices"
    )
    inbound_receipt = models.ForeignKey(
        "purchasing.InboundReceipt", null=True, blank=True, on_delete=models.PROTECT,
        related_name="supplier_invoices",
    )
    logistics_charge = models.ForeignKey(
        "fulfillment.LogisticsCharge", null=True, blank=True, on_delete=models.PROTECT,
        related_name="legacy_supplier_invoices",
    )
    purchase_orders = models.ManyToManyField(
        PurchaseOrder, blank=True, related_name="ap_invoices"
    )
    inbound_receipts = models.ManyToManyField(
        "purchasing.InboundReceipt", blank=True, related_name="ap_invoices"
    )
    logistics_charges = models.ManyToManyField(
        "fulfillment.LogisticsCharge", blank=True, related_name="supplier_invoices"
    )
    invoice_date = models.DateField()
    due_date = models.DateField(null=True, blank=True, db_index=True)
    currency = models.CharField(max_length=3, default="EUR")
    net_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    vat_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    total_amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-invoice_date", "-id"]

    @property
    def paid_amount(self):
        return sum((item.amount for item in self.payment_allocations.all()), Decimal("0"))

    @property
    def outstanding_amount(self):
        return max(self.total_amount - self.paid_amount, Decimal("0"))


class PaymentRequest(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        PENDING = "pending", "待审批"
        APPROVED = "approved", "已批准"
        REJECTED = "rejected", "已驳回"
        PAID = "paid", "已付款"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=60, unique=True)
    supplier_invoice = models.ForeignKey(
        SupplierInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="payment_requests"
    )
    commission_settlement = models.OneToOneField(
        "CommissionSettlement", null=True, blank=True, on_delete=models.PROTECT,
        related_name="payment_request",
    )
    requested_amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    requested_date = models.DateField()
    planned_payment_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    reason = models.TextField(blank=True)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="payment_requests_created"
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="payment_requests_reviewed",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)
    required_approvals = models.PositiveSmallIntegerField(default=1)
    approval_policy_snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-requested_date", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(supplier_invoice__isnull=False, commission_settlement__isnull=True)
                    | models.Q(supplier_invoice__isnull=True, commission_settlement__isnull=False)
                ),
                name="payment_request_exactly_one_source",
            )
        ]

    @property
    def approval_count(self):
        return self.approvals.filter(decision=PaymentRequestApproval.Decision.APPROVED).count()

    @property
    def paid_amount(self):
        return sum((payment.amount for payment in self.payments.all()), Decimal("0"))

    @property
    def outstanding_amount(self):
        return max(self.requested_amount - self.paid_amount, Decimal("0"))


class PaymentRequestApproval(TimeStampedModel):
    class Decision(models.TextChoices):
        APPROVED = "approved", "批准"
        REJECTED = "rejected", "驳回"

    payment_request = models.ForeignKey(PaymentRequest, on_delete=models.CASCADE, related_name="approvals")
    reviewer = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="payment_request_decisions"
    )
    decision = models.CharField(max_length=20, choices=Decision.choices)
    note = models.TextField(blank=True)
    source = models.CharField(max_length=30, default="erp")
    external_reference = models.CharField(max_length=120, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["payment_request", "reviewer"], name="uq_payment_request_reviewer")
        ]


class SupplierPayment(TimeStampedModel):
    number = models.CharField(max_length=60, unique=True)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="supplier_payments")
    payment_request = models.ForeignKey(
        PaymentRequest, null=True, blank=True, on_delete=models.PROTECT, related_name="payments"
    )
    payment_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    currency = models.CharField(max_length=3, default="EUR")
    method = models.CharField(max_length=30, default="bank")
    reference = models.CharField(max_length=120, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-payment_date", "-id"]


class SupplierPaymentAllocation(models.Model):
    payment = models.ForeignKey(SupplierPayment, on_delete=models.CASCADE, related_name="allocations")
    supplier_invoice = models.ForeignKey(
        SupplierInvoice, on_delete=models.PROTECT, related_name="payment_allocations"
    )
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["payment", "supplier_invoice"], name="uq_supplier_payment_invoice")
        ]


class CashbookEntry(TimeStampedModel):
    class EntryType(models.TextChoices):
        RECEIPT = "receipt", "收入"
        PAYMENT = "payment", "支出"
        TRANSFER = "transfer", "内部转账"
        ADJUSTMENT = "adjustment", "调整"

    number = models.CharField(max_length=60, unique=True)
    entry_date = models.DateField()
    entry_type = models.CharField(max_length=20, choices=EntryType.choices)
    account_name = models.CharField(max_length=120)
    counterparty = models.CharField(max_length=180, blank=True)
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    reference_type = models.CharField(max_length=60, blank=True)
    reference_id = models.CharField(max_length=80, blank=True)
    description = models.TextField(blank=True)
    posted = models.BooleanField(default=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    reversal_of = models.OneToOneField(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="reversal_entry"
    )

    class Meta:
        ordering = ["-entry_date", "-id"]


class ChartOfAccount(TimeStampedModel):
    class AccountType(models.TextChoices):
        ASSET = "asset", "资产"
        LIABILITY = "liability", "负债"
        EQUITY = "equity", "权益"
        REVENUE = "revenue", "收入"
        EXPENSE = "expense", "费用"

    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=120)
    account_type = models.CharField(max_length=20, choices=AccountType.choices, db_index=True)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="children"
    )
    currency = models.CharField(max_length=3, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]

    def save(self, *args, **kwargs):
        self.code = self.code.strip().upper()
        self.currency = self.currency.strip().upper()
        super().save(*args, **kwargs)


class JournalEntry(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        POSTED = "posted", "已过账"
        REVERSED = "reversed", "已冲销"

    number = models.CharField(max_length=60, unique=True)
    entry_date = models.DateField(db_index=True)
    description = models.CharField(max_length=255)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    source_type = models.CharField(max_length=60, blank=True, db_index=True)
    source_id = models.CharField(max_length=80, blank=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="journal_entries_created"
    )
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="journal_entries_posted",
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    reversal_of = models.OneToOneField(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="reversal_entry"
    )
    reversal_reason = models.TextField(blank=True)

    class Meta:
        ordering = ["-entry_date", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["source_type", "source_id"],
                condition=~models.Q(source_type="") & ~models.Q(source_id=""),
                name="uq_journal_source_document",
            )
        ]

    @property
    def total_debit(self):
        return sum((line.debit for line in self.lines.all()), Decimal("0"))

    @property
    def total_credit(self):
        return sum((line.credit for line in self.lines.all()), Decimal("0"))


class JournalLine(models.Model):
    entry = models.ForeignKey(JournalEntry, on_delete=models.CASCADE, related_name="lines")
    account = models.ForeignKey(ChartOfAccount, on_delete=models.PROTECT, related_name="journal_lines")
    description = models.CharField(max_length=255, blank=True)
    debit = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    credit = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    customer = models.ForeignKey(
        Customer, null=True, blank=True, on_delete=models.PROTECT, related_name="journal_lines"
    )
    supplier = models.ForeignKey(
        Supplier, null=True, blank=True, on_delete=models.PROTECT, related_name="journal_lines"
    )

    class Meta:
        ordering = ["id"]
        constraints = [
            models.CheckConstraint(
                condition=(models.Q(debit__gt=0, credit=0) | models.Q(credit__gt=0, debit=0)),
                name="journal_line_one_sided_amount",
            )
        ]


class ExpenseAllocation(TimeStampedModel):
    class ExpenseType(models.TextChoices):
        FREIGHT = "freight", "物流费"
        CUSTOMS = "customs", "关税"
        STORAGE = "storage", "仓储费"
        PLATFORM = "platform", "平台费"
        COMMISSION = "commission", "佣金"
        OTHER = "other", "其他"

    number = models.CharField(max_length=60, unique=True)
    expense_type = models.CharField(max_length=20, choices=ExpenseType.choices)
    expense_date = models.DateField()
    sales_order = models.ForeignKey(
        SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="expense_allocations"
    )
    product = models.ForeignKey(
        Product, null=True, blank=True, on_delete=models.PROTECT, related_name="expense_allocations"
    )
    amount = models.DecimalField(max_digits=16, decimal_places=2)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    supplier_invoice = models.ForeignKey(
        SupplierInvoice, null=True, blank=True, on_delete=models.PROTECT, related_name="expense_allocations"
    )
    logistics_charge = models.ForeignKey(
        "fulfillment.LogisticsCharge", null=True, blank=True, on_delete=models.PROTECT,
        related_name="expense_allocations",
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class SalesCostAllocation(TimeStampedModel):
    sales_order_line = models.ForeignKey(
        SalesOrderLine, on_delete=models.PROTECT, related_name="cost_allocations"
    )
    valuation_layer = models.ForeignKey(
        InventoryValuationLayer, on_delete=models.PROTECT, related_name="sales_allocations"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost_eur = models.DecimalField(max_digits=16, decimal_places=6)
    posted_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["sales_order_line", "valuation_layer"], name="uq_sales_line_cost_layer")
        ]


class CompanyBankAccount(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    beneficiary_name = models.CharField(max_length=160)
    bank_name = models.CharField(max_length=160)
    iban = models.CharField(max_length=64)
    bic_swift = models.CharField(max_length=32, blank=True)
    currency = models.CharField(max_length=3, default="EUR", db_index=True)
    bank_address = models.CharField(max_length=255, blank=True)
    active = models.BooleanField(default=True, db_index=True)
    is_default = models.BooleanField(default=False, db_index=True)

    class Meta:
        ordering = ["currency", "-is_default", "code"]
        constraints = [
            models.UniqueConstraint(
                fields=["currency"], condition=models.Q(is_default=True, active=True),
                name="uq_active_default_company_bank_currency",
            )
        ]

    def clean(self):
        self.currency = str(self.currency or "").upper()
        if self.currency not in {"EUR", "USD", "CNY"}:
            raise ValidationError({"currency": "币种必须是 EUR、USD 或 CNY。"})

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} · {self.bank_name} · {self.currency}"


class CustomerStatement(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        REVIEWED = "reviewed", "已复核"
        QUEUED = "queued", "待发送"
        SENT = "sent", "已发送"
        CONFIRMED = "confirmed", "客户已确认"
        DISPUTED = "disputed", "有争议"
        VOID = "void", "已作废"

    number = models.CharField(max_length=80, unique=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="statements")
    currency = models.CharField(max_length=3, default="EUR")
    period_start = models.DateField()
    period_end = models.DateField()
    version = models.PositiveIntegerField(default=1)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    opening_balance = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    period_debit = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    period_credit = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    closing_balance = models.DecimalField(max_digits=18, decimal_places=2, default=0)
    snapshot = models.JSONField(default=dict)
    bank_account = models.ForeignKey(
        CompanyBankAccount, null=True, blank=True, on_delete=models.PROTECT,
        related_name="customer_statements",
    )
    generated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="generated_customer_statements"
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reviewed_customer_statements",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    queued_at = models.DateTimeField(null=True, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="confirmed_customer_statements",
    )
    confirmed_at = models.DateTimeField(null=True, blank=True)
    confirmation_reference = models.CharField(max_length=120, blank=True)
    confirmation_note = models.TextField(blank=True)
    voided_at = models.DateTimeField(null=True, blank=True)
    dispute_note = models.TextField(blank=True)

    class Meta:
        ordering = ["-period_end", "-version", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["customer", "currency", "period_start", "period_end", "version"],
                name="uq_customer_statement_period_version",
            )
        ]

    def clean(self):
        if self.period_end < self.period_start:
            raise ValidationError({"period_end": "结束日期不能早于开始日期。"})


class CustomerStatementDocument(TimeStampedModel):
    class Kind(models.TextChoices):
        PDF = "pdf", "PDF"
        XLSX = "xlsx", "Excel"

    statement = models.ForeignKey(CustomerStatement, on_delete=models.PROTECT, related_name="document_archives")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    version = models.PositiveIntegerField(default=1)
    filename = models.CharField(max_length=255)
    content_type = models.CharField(max_length=100)
    content = models.BinaryField()
    sha256 = models.CharField(max_length=64)
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["statement_id", "kind", "-version"]
        constraints = [
            models.UniqueConstraint(
                fields=["statement", "kind", "version"], name="uq_customer_statement_document_version"
            )
        ]


class FixedAssetCategory(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    useful_life_months = models.PositiveIntegerField(default=60)
    residual_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    depreciation_method = models.CharField(max_length=20, default="straight_line")
    asset_account = models.CharField(max_length=40, blank=True)
    accumulated_depreciation_account = models.CharField(max_length=40, blank=True)
    depreciation_expense_account = models.CharField(max_length=40, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]

    def clean(self):
        if self.useful_life_months < 1:
            raise ValidationError({"useful_life_months": "使用月数必须大于0。"})
        if self.residual_rate < 0 or self.residual_rate > 100:
            raise ValidationError({"residual_rate": "残值率必须在0至100之间。"})

    def save(self, *args, **kwargs):
        self.full_clean()
        return super().save(*args, **kwargs)


class FixedAssetDepartment(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]


class FixedAssetLocation(TimeStampedModel):
    code = models.CharField(max_length=60, unique=True)
    name = models.CharField(max_length=180)
    address = models.TextField(blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]


class FixedAsset(TimeStampedModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "使用中"
        IDLE = "idle", "闲置"
        DISPOSED = "disposed", "已处置"

    class DepreciationMethod(models.TextChoices):
        STRAIGHT_LINE = "straight_line", "平均年限法"

    class ApprovalStatus(models.TextChoices):
        DRAFT = "draft", "待审核"
        APPROVED = "approved", "已审核"
        REJECTED = "rejected", "已驳回"

    code = models.CharField(max_length=60, unique=True)
    name = models.CharField(max_length=180)
    category = models.CharField(max_length=100, blank=True)
    asset_category = models.ForeignKey(
        FixedAssetCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="assets"
    )
    acquisition_date = models.DateField()
    depreciation_start_date = models.DateField(null=True, blank=True)
    depreciation_method = models.CharField(
        max_length=20, choices=DepreciationMethod.choices, default=DepreciationMethod.STRAIGHT_LINE
    )
    currency = models.CharField(max_length=3, default="EUR")
    original_currency_value = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    original_value = models.DecimalField(max_digits=16, decimal_places=2)
    residual_value = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    useful_life_months = models.PositiveIntegerField(default=60)
    accumulated_depreciation = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    accumulated_impairment = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    department = models.CharField(max_length=120, blank=True)
    department_master = models.ForeignKey(
        FixedAssetDepartment, null=True, blank=True, on_delete=models.PROTECT, related_name="assets"
    )
    custodian = models.CharField(max_length=120, blank=True)
    custodian_user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="custodied_fixed_assets"
    )
    location = models.CharField(max_length=180, blank=True)
    location_master = models.ForeignKey(
        FixedAssetLocation, null=True, blank=True, on_delete=models.PROTECT, related_name="assets"
    )
    supplier = models.ForeignKey(Supplier, null=True, blank=True, on_delete=models.PROTECT, related_name="fixed_assets")
    supplier_invoice = models.ForeignKey(
        "SupplierInvoice", null=True, blank=True, on_delete=models.PROTECT, related_name="fixed_assets"
    )
    serial_number = models.CharField(max_length=120, blank=True, db_index=True)
    barcode = models.CharField(max_length=120, blank=True, db_index=True)
    image = models.FileField(upload_to="fixed-assets/%Y/%m/", blank=True)
    brand = models.CharField(max_length=120, blank=True)
    model_number = models.CharField(max_length=120, blank=True)
    invoice_number = models.CharField(max_length=120, blank=True)
    warranty_until = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    approval_status = models.CharField(
        max_length=20, choices=ApprovalStatus.choices, default=ApprovalStatus.DRAFT, db_index=True
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_fixed_assets",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="approved_fixed_assets",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    approval_note = models.TextField(blank=True)
    acquisition_posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="posted_fixed_asset_acquisitions",
    )
    acquisition_posted_at = models.DateTimeField(null=True, blank=True)
    disposal_date = models.DateField(null=True, blank=True)
    disposal_reason = models.TextField(blank=True)
    disposal_proceeds = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    disposal_cost = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    disposed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="disposed_fixed_assets"
    )
    notes = models.TextField(blank=True)
    parent_asset = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="split_children"
    )
    merged_into = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="merged_assets"
    )

    class Meta:
        ordering = ["code", "id"]

    def clean(self):
        if self.original_value < 0:
            raise ValidationError({"original_value": "资产原值不能小于0。"})
        if self.residual_value < 0 or self.residual_value > self.original_value:
            raise ValidationError({"residual_value": "残值必须在0与资产原值之间。"})
        depreciable = self.original_value - self.residual_value
        if self.accumulated_depreciation < 0 or self.accumulated_depreciation > depreciable:
            raise ValidationError({"accumulated_depreciation": "累计折旧不能超过可折旧金额。"})
        if self.accumulated_impairment < 0 or self.accumulated_depreciation + self.accumulated_impairment > depreciable:
            raise ValidationError({"accumulated_impairment": "累计折旧与减值合计不能超过可折旧金额。"})
        if self.useful_life_months < 1:
            raise ValidationError({"useful_life_months": "使用月数必须大于0。"})
        if self.exchange_rate_to_eur <= 0:
            raise ValidationError({"exchange_rate_to_eur": "入账汇率必须大于0。"})
        if self.status == self.Status.DISPOSED and not self.disposal_date:
            raise ValidationError({"disposal_date": "已处置资产必须填写处置日期。"})
        if self.disposal_date and self.disposal_date < self.acquisition_date:
            raise ValidationError({"disposal_date": "处置日期不能早于购置日期。"})
        if self.supplier_invoice_id and self.supplier_id and self.supplier_invoice.supplier_id != self.supplier_id:
            raise ValidationError({"supplier_invoice": "供应商发票与资产供应商不一致。"})

    def save(self, *args, **kwargs):
        if self.department_master_id:
            self.department = self.department_master.name
        if self.location_master_id:
            self.location = self.location_master.name
        if self.custodian_user_id:
            self.custodian = self.custodian_user.get_full_name() or self.custodian_user.get_username()
        if not self.depreciation_start_date:
            self.depreciation_start_date = self.acquisition_date
        if self.original_currency_value is None:
            self.original_currency_value = self.original_value
        self.full_clean()
        return super().save(*args, **kwargs)

    @property
    def net_book_value(self):
        return max(
            self.original_value - self.accumulated_depreciation - self.accumulated_impairment,
            self.residual_value,
        )

    @property
    def monthly_depreciation(self):
        if not self.useful_life_months:
            return Decimal("0")
        return (self.original_value - self.residual_value) / Decimal(self.useful_life_months)

    @property
    def disposal_gain_loss(self):
        if self.status != self.Status.DISPOSED:
            return Decimal("0")
        return self.disposal_proceeds - self.disposal_cost - self.net_book_value


class FixedAssetDepreciation(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        POSTED = "posted", "已过账"
        REVERSED = "reversed", "已冲销"

    asset = models.ForeignKey(FixedAsset, on_delete=models.PROTECT, related_name="depreciations")
    period_date = models.DateField()
    amount = models.DecimalField(max_digits=16, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    posted_at = models.DateTimeField(null=True, blank=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="posted_asset_depreciations"
    )
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="reversed_asset_depreciations"
    )
    note = models.TextField(blank=True)

    class Meta:
        ordering = ["period_date", "id"]
        constraints = [models.UniqueConstraint(fields=["asset", "period_date"], name="uq_asset_depreciation_period")]


class FixedAssetEvent(TimeStampedModel):
    class EventType(models.TextChoices):
        ACQUISITION = "acquisition", "购置"
        ASSIGNMENT = "assignment", "领用"
        RETURN = "return", "归还"
        TRANSFER = "transfer", "调拨"
        MAINTENANCE = "maintenance", "维修"
        IMPAIRMENT = "impairment", "减值"
        DISPOSAL = "disposal", "处置"
        COUNT = "count", "盘点"
        VALUE_ADJUSTMENT = "value_adjustment", "价值调整"
        PARTIAL_DISPOSAL = "partial_disposal", "部分报废"
        SPLIT = "split", "拆分"
        MERGE = "merge", "合并"

    asset = models.ForeignKey(FixedAsset, on_delete=models.PROTECT, related_name="events")
    event_type = models.CharField(max_length=30, choices=EventType.choices)
    event_date = models.DateField()
    from_department = models.CharField(max_length=120, blank=True)
    to_department = models.CharField(max_length=120, blank=True)
    from_location = models.CharField(max_length=180, blank=True)
    to_location = models.CharField(max_length=180, blank=True)
    from_custodian = models.CharField(max_length=120, blank=True)
    to_custodian = models.CharField(max_length=120, blank=True)
    amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    reason = models.TextField(blank=True)
    metadata = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="fixed_asset_events"
    )

    class Meta:
        ordering = ["-event_date", "-id"]


class FixedAssetCount(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        IN_PROGRESS = "in_progress", "盘点中"
        SUBMITTED = "submitted", "待复核"
        APPROVED = "approved", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=60, unique=True)
    count_date = models.DateField()
    department = models.CharField(max_length=120, blank=True)
    location = models.CharField(max_length=180, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="created_fixed_asset_counts"
    )
    started_at = models.DateTimeField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reviewed_fixed_asset_counts",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-count_date", "-id"]


class FixedAssetCountLine(models.Model):
    count = models.ForeignKey(FixedAssetCount, on_delete=models.PROTECT, related_name="lines")
    asset = models.ForeignKey(FixedAsset, on_delete=models.PROTECT, related_name="count_lines")
    expected_department = models.CharField(max_length=120, blank=True)
    expected_location = models.CharField(max_length=180, blank=True)
    expected_custodian = models.CharField(max_length=120, blank=True)
    expected_status = models.CharField(max_length=20, choices=FixedAsset.Status.choices)
    recorded = models.BooleanField(default=False)
    observed = models.BooleanField(default=False)
    observed_department = models.CharField(max_length=120, blank=True)
    observed_location = models.CharField(max_length=180, blank=True)
    observed_custodian = models.CharField(max_length=120, blank=True)
    observed_status = models.CharField(max_length=20, choices=FixedAsset.Status.choices, blank=True)
    condition = models.CharField(max_length=80, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["asset__code", "id"]
        constraints = [models.UniqueConstraint(fields=["count", "asset"], name="uq_fixed_asset_count_line")]

    @property
    def has_difference(self):
        if not self.recorded or not self.observed:
            return True
        return any([
            self.observed_department != self.expected_department,
            self.observed_location != self.expected_location,
            self.observed_custodian != self.expected_custodian,
            self.observed_status != self.expected_status,
        ])


class CommissionSettlement(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        APPROVED = "approved", "已审核"
        PAID = "paid", "已支付"
        REVERSED = "reversed", "已冲销"

    number = models.CharField(max_length=60, unique=True)
    salesperson = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    period_start = models.DateField()
    period_end = models.DateField()
    sales_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    commission_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="commission_settlements_approved",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    paid_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="commission_settlements_paid",
    )
    paid_at = models.DateTimeField(null=True, blank=True)
    payment_reference = models.CharField(max_length=120, blank=True)
    payment_account = models.CharField(max_length=120, blank=True)
    actual_payment_amount = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    payment_exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, null=True, blank=True)
    currency = models.CharField(max_length=3, default="EUR")
    exchange_rate_to_eur = models.DecimalField(max_digits=14, decimal_places=6, default=1)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="commission_settlements_reversed",
    )
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversal_reason = models.TextField(blank=True)
    carry_forward_from = models.OneToOneField(
        "self", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="carried_into",
    )

    class Meta:
        ordering = ["-period_end", "number"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(period_end__gte=models.F("period_start")),
                name="commission_period_dates_valid",
            )
        ]


class CommissionSettlementLine(models.Model):
    settlement = models.ForeignKey(CommissionSettlement, on_delete=models.CASCADE, related_name="lines")
    payment_allocation = models.ForeignKey(
        "sales.PaymentAllocation", null=True, blank=True, on_delete=models.PROTECT, related_name="commission_lines"
    )
    credit_note_line = models.ForeignKey(
        "sales.CreditNoteLine", null=True, blank=True, on_delete=models.PROTECT, related_name="commission_lines"
    )
    invoice_line = models.ForeignKey(
        "sales.SalesInvoiceLine", null=True, blank=True,
        on_delete=models.PROTECT, related_name="commission_lines"
    )
    sales_amount = models.DecimalField(max_digits=16, decimal_places=2)
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    commission_amount = models.DecimalField(max_digits=16, decimal_places=2, default=0)
    commission_source = models.CharField(max_length=30, default="product")
    promotion_code = models.CharField(max_length=40, blank=True)
    line_kind = models.CharField(max_length=30, default="receipt")
    policy_snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["payment_allocation__receipt__payment_date", "invoice_line__invoice__number", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["settlement", "payment_allocation", "invoice_line"],
                name="uq_commission_settlement_allocation_line",
            ),
            models.UniqueConstraint(
                fields=["settlement", "credit_note_line"],
                condition=models.Q(credit_note_line__isnull=False),
                name="uq_commission_settlement_credit_line",
            ),
        ]


class CommissionRecalculationTask(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "pending", "待重算"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=80, unique=True)
    source_settlement = models.ForeignKey(
        CommissionSettlement, on_delete=models.PROTECT, related_name="recalculation_tasks"
    )
    salesperson = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    currency = models.CharField(max_length=3)
    period_start = models.DateField()
    period_end = models.DateField()
    reason = models.TextField()
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    result_settlement = models.ForeignKey(
        CommissionSettlement, null=True, blank=True, on_delete=models.PROTECT,
        related_name="completed_recalculation_tasks",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL,
        related_name="commission_recalculation_tasks_created",
    )
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="commission_recalculation_tasks_completed",
    )
    completed_at = models.DateTimeField(null=True, blank=True)
    cancellation_reason = models.TextField(blank=True)

    class Meta:
        ordering = ["status", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["source_settlement"], condition=models.Q(status="pending"),
                name="uq_pending_commission_recalc_source",
            )
        ]
