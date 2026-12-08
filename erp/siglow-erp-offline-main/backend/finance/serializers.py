import hashlib
from decimal import Decimal

from django.db import transaction
from rest_framework import serializers
from .models import (
    AccountingExport, BankStatement, BankStatementLine, CashbookEntry, ChartOfAccount,
    CommissionRecalculationTask, CommissionSettlement, CompanyBankAccount, CustomerStatement, JournalEntry, JournalLine,
    CommissionSettlementLine,
    ExchangeRate, ExpenseAllocation, FixedAsset, FixedAssetCategory, FixedAssetCount, FixedAssetCountLine,
    FixedAssetDepartment, FixedAssetLocation,
    FixedAssetDepreciation, FixedAssetEvent, PaymentRequest, PaymentRequestApproval, ReconciliationMatch,
    SalesCostAllocation, SupplierInvoice, SupplierPayment, SupplierPaymentAllocation,
)


class ExchangeRateSerializer(serializers.ModelSerializer):
    class Meta:
        model = ExchangeRate
        fields = "__all__"
        read_only_fields = ["approved_by", "approved_at"]

    def validate(self, attrs):
        source = attrs.get("source_currency", getattr(self.instance, "source_currency", "")).upper()
        target = attrs.get("target_currency", getattr(self.instance, "target_currency", "EUR")).upper()
        if source == target:
            raise serializers.ValidationError("源币种和目标币种不能相同。")
        attrs["source_currency"] = source
        attrs["target_currency"] = target
        return attrs


class BankStatementLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = BankStatementLine
        fields = "__all__"
        read_only_fields = ["statement", "matched", "fingerprint"]


class BankStatementSerializer(serializers.ModelSerializer):
    lines = BankStatementLineSerializer(many=True, required=False)
    matched_count = serializers.SerializerMethodField()

    class Meta:
        model = BankStatement
        fields = "__all__"
        read_only_fields = ["uploaded_by"]

    def get_matched_count(self, obj):
        return obj.lines.filter(matched=True).count()

    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        fingerprints = []
        for row in lines:
            raw = "|".join([
                str(validated_data.get("bank_name", "")).strip().lower(),
                str(validated_data.get("account_name", "")).strip().lower(),
                str(validated_data.get("currency", "EUR")).upper(),
                str(row["transaction_date"]), str(row.get("value_date") or ""),
                str(row.get("bank_reference") or "").strip().lower(),
                str(row.get("amount")), str(row.get("description") or "").strip().lower(),
            ])
            fingerprints.append(hashlib.sha256(raw.encode("utf-8")).hexdigest())
        if len(fingerprints) != len(set(fingerprints)):
            raise serializers.ValidationError({"lines": "导入文件包含重复银行流水。"})
        duplicates = set(BankStatementLine.objects.filter(fingerprint__in=fingerprints).values_list("fingerprint", flat=True))
        if duplicates:
            raise serializers.ValidationError({"lines": f"检测到 {len(duplicates)} 条已导入银行流水，已阻止重复导入。"})
        statement = BankStatement.objects.create(**validated_data)
        BankStatementLine.objects.bulk_create([
            BankStatementLine(statement=statement, fingerprint=fingerprint, **row)
            for row, fingerprint in zip(lines, fingerprints)
        ])
        return statement


class ReconciliationMatchSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReconciliationMatch
        fields = "__all__"
        read_only_fields = ["matched_by", "status", "reviewed_by", "reviewed_at"]

    def validate(self, attrs):
        line = attrs.get("statement_line", getattr(self.instance, "statement_line", None))
        invoice = attrs.get("invoice", getattr(self.instance, "invoice", None))
        receipt = attrs.get("receipt", getattr(self.instance, "receipt", None))
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        amount = Decimal(str(attrs.get("amount", getattr(self.instance, "amount", 0))))
        if not invoice and not receipt:
            raise serializers.ValidationError("必须关联销售发票或已有回款。")
        if line and line.matched:
            raise serializers.ValidationError("银行流水已经完成匹配。")
        currency = line.statement.currency if line else None
        if invoice:
            if invoice.currency != currency:
                raise serializers.ValidationError({"invoice": "发票与银行流水币种不一致。"})
            if customer and invoice.customer_id != customer.id:
                raise serializers.ValidationError({"customer": "客户与发票不一致。"})
            if amount <= 0 or amount > invoice.outstanding_amount:
                raise serializers.ValidationError({"amount": "匹配金额必须大于零且不能超过发票未收余额。"})
        if receipt:
            if receipt.status != receipt.Status.POSTED or receipt.currency != currency:
                raise serializers.ValidationError({"receipt": "只能关联同币种、已入账的回款。"})
            if customer and receipt.customer_id != customer.id:
                raise serializers.ValidationError({"customer": "客户与回款不一致。"})
            if amount != receipt.amount:
                raise serializers.ValidationError({"amount": "已有回款匹配金额必须等于回款金额。"})
        return attrs

    def validate(self, attrs):
        line = attrs.get("statement_line", getattr(self.instance, "statement_line", None))
        invoice = attrs.get("invoice", getattr(self.instance, "invoice", None))
        receipt = attrs.get("receipt", getattr(self.instance, "receipt", None))
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        amount = Decimal(str(attrs.get("amount", getattr(self.instance, "amount", 0))))
        invoice_amount = Decimal(str(attrs.get("invoice_amount", getattr(self.instance, "invoice_amount", 0))))
        exchange_rate = Decimal(str(attrs.get("exchange_rate", getattr(self.instance, "exchange_rate", 1))))
        fee_amount = Decimal(str(attrs.get("fee_amount", getattr(self.instance, "fee_amount", 0))))
        tolerance_amount = Decimal(str(attrs.get("tolerance_amount", getattr(self.instance, "tolerance_amount", 0))))
        if not invoice and not receipt:
            raise serializers.ValidationError("必须关联销售发票或已有回款。")
        if line and line.matched:
            raise serializers.ValidationError("银行流水已经完成匹配。")
        currency = line.statement.currency if line else None
        if amount <= 0 or (line and amount > abs(line.amount)):
            raise serializers.ValidationError({"amount": "银行匹配金额必须大于零且不能超过流水金额。"})
        if fee_amount < 0 or (line and fee_amount > abs(line.amount)):
            raise serializers.ValidationError({"fee_amount": "手续费不能为负数或超过流水金额。"})
        if exchange_rate <= 0:
            raise serializers.ValidationError({"exchange_rate": "对账汇率必须大于零。"})
        if abs(tolerance_amount) > Decimal("5"):
            raise serializers.ValidationError({"tolerance_amount": "人工差额核销绝对值不能超过 5 个发票币种单位。"})
        if invoice:
            if invoice.currency == currency and invoice_amount <= 0:
                invoice_amount = amount
                exchange_rate = Decimal("1")
            if invoice.currency != currency and invoice_amount <= 0:
                invoice_amount = (amount * exchange_rate).quantize(Decimal("0.01"))
            if invoice.currency != currency and not str(attrs.get("rate_source", "")).strip():
                raise serializers.ValidationError({"rate_source": "跨币种对账必须记录汇率来源。"})
            if customer and invoice.customer_id != customer.id:
                raise serializers.ValidationError({"customer": "客户与发票不一致。"})
            if invoice_amount <= 0 or invoice_amount > invoice.outstanding_amount:
                raise serializers.ValidationError({"invoice_amount": "发票币种核销金额必须大于零且不能超过未收余额。"})
            attrs["invoice_amount"] = invoice_amount
            attrs["exchange_rate"] = exchange_rate
        if receipt:
            if receipt.status != receipt.Status.POSTED or receipt.currency != currency:
                raise serializers.ValidationError({"receipt": "只能关联同币种且已入账的回款。"})
            if customer and receipt.customer_id != customer.id:
                raise serializers.ValidationError({"customer": "客户与回款不一致。"})
            if amount != receipt.amount:
                raise serializers.ValidationError({"amount": "已有回款匹配金额必须等于回款金额。"})
            attrs["invoice_amount"] = receipt.amount
            attrs["exchange_rate"] = Decimal("1")
        return attrs


class AccountingExportSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccountingExport
        fields = "__all__"
        read_only_fields = ["generated_by", "row_count"]


class SupplierInvoiceSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    purchase_order_number = serializers.CharField(source="purchase_order.number", read_only=True, default="")
    paid_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    outstanding_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)

    class Meta:
        model = SupplierInvoice
        fields = "__all__"
        read_only_fields = ["created_by", "status"]

    def validate(self, attrs):
        net = Decimal(str(attrs.get("net_amount", getattr(self.instance, "net_amount", 0))))
        vat = Decimal(str(attrs.get("vat_amount", getattr(self.instance, "vat_amount", 0))))
        total = Decimal(str(attrs.get("total_amount", getattr(self.instance, "total_amount", 0))))
        if net < 0 or vat < 0 or total != net + vat:
            raise serializers.ValidationError({"total_amount": "含税总额必须等于未税金额加 VAT，且金额不能为负。"})
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        rate = Decimal(str(attrs.get("exchange_rate_to_eur", getattr(self.instance, "exchange_rate_to_eur", 1))))
        if rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "汇率必须大于 0。"})
        supplier = attrs.get("supplier", getattr(self.instance, "supplier", None))
        purchase_orders = attrs.get("purchase_orders")
        inbound_receipts = attrs.get("inbound_receipts")
        logistics_charges = attrs.get("logistics_charges")
        if supplier and purchase_orders is not None and any(order.supplier_id != supplier.pk for order in purchase_orders):
            raise serializers.ValidationError({"purchase_orders": "供应商发票中的采购订单必须属于同一供应商。"})
        if supplier and inbound_receipts is not None:
            for receipt in inbound_receipts:
                supplier_ids = set(receipt.lines.values_list(
                    "shipment_line__purchase_order_line__order__supplier_id", flat=True
                ))
                supplier_ids.discard(None)
                if supplier_ids and supplier_ids != {supplier.pk}:
                    raise serializers.ValidationError({"inbound_receipts": "收货单与供应商不一致。"})
        if supplier and logistics_charges is not None and any(
            charge.carrier.supplier_id != supplier.pk for charge in logistics_charges
        ):
            raise serializers.ValidationError({"logistics_charges": "物流费用与发票供应商不一致。"})
        attrs["currency"] = currency
        return attrs


class PaymentRequestSerializer(serializers.ModelSerializer):
    paid_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    outstanding_amount = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    supplier_name = serializers.CharField(source="supplier_invoice.supplier.name", read_only=True, default="")
    supplier_invoice_number = serializers.CharField(source="supplier_invoice.number", read_only=True, default="")
    commission_settlement_number = serializers.CharField(
        source="commission_settlement.number", read_only=True, default=""
    )
    source_type = serializers.SerializerMethodField()
    source_number = serializers.SerializerMethodField()
    approval_count = serializers.IntegerField(read_only=True)
    approvals = serializers.SerializerMethodField()

    class Meta:
        model = PaymentRequest
        fields = "__all__"
        read_only_fields = [
            "requested_by", "reviewed_by", "reviewed_at", "required_approvals", "approval_policy_snapshot",
        ]

    def get_approvals(self, obj):
        return [
            {
                "id": item.id, "reviewer": item.reviewer_id,
                "reviewer_name": item.reviewer.get_username() if item.reviewer else "external",
                "decision": item.decision, "note": item.note, "source": item.source,
                "external_reference": item.external_reference, "created_at": item.created_at,
            }
            for item in obj.approvals.select_related("reviewer").all()
        ]

    def get_source_type(self, obj):
        return "supplier_invoice" if obj.supplier_invoice_id else "commission_settlement"

    def get_source_number(self, obj):
        if obj.supplier_invoice_id:
            return obj.supplier_invoice.number
        return obj.commission_settlement.number if obj.commission_settlement_id else ""

    def validate(self, attrs):
        supplier_invoice = attrs.get("supplier_invoice", getattr(self.instance, "supplier_invoice", None))
        commission_settlement = attrs.get(
            "commission_settlement", getattr(self.instance, "commission_settlement", None)
        )
        amount = attrs.get("requested_amount", getattr(self.instance, "requested_amount", None))
        if bool(supplier_invoice) == bool(commission_settlement):
            raise serializers.ValidationError("付款申请必须且只能关联一张供应商发票或一张佣金结算单。")
        if supplier_invoice and amount and amount > supplier_invoice.outstanding_amount:
            raise serializers.ValidationError({"requested_amount": "申请金额超过供应商发票待付余额。"})
        if commission_settlement:
            if commission_settlement.status != CommissionSettlement.Status.APPROVED:
                raise serializers.ValidationError({"commission_settlement": "佣金结算单必须先审核。"})
            if amount and amount != commission_settlement.commission_amount:
                raise serializers.ValidationError({"requested_amount": "佣金付款申请金额必须等于已审核佣金金额。"})
        return attrs


class SupplierPaymentAllocationSerializer(serializers.ModelSerializer):
    invoice_number = serializers.CharField(source="supplier_invoice.number", read_only=True)

    class Meta:
        model = SupplierPaymentAllocation
        fields = "__all__"
        read_only_fields = ["payment"]


class SupplierPaymentSerializer(serializers.ModelSerializer):
    allocations = SupplierPaymentAllocationSerializer(many=True, required=False)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)

    class Meta:
        model = SupplierPayment
        fields = "__all__"
        read_only_fields = ["created_by"]

    def validate(self, attrs):
        allocations = attrs.get("allocations", [])
        amount = attrs.get("amount")
        supplier = attrs.get("supplier")
        payment_request = attrs.get("payment_request")
        reference = str(attrs.get("reference", "")).strip()
        if not reference:
            raise serializers.ValidationError({"reference": "付款凭证号不能为空。"})
        attrs["reference"] = reference
        if allocations and sum((item["amount"] for item in allocations), 0) > amount:
            raise serializers.ValidationError({"allocations": "核销金额合计不能超过付款金额。"})
        if not allocations and payment_request and payment_request.supplier_invoice_id:
            allocations = [{"supplier_invoice": payment_request.supplier_invoice, "amount": amount}]
            attrs["allocations"] = allocations
        if not allocations:
            raise serializers.ValidationError({"allocations": "付款必须至少核销一张供应商发票；选择付款申请时系统会自动核销其来源发票。"})
        if sum((item["amount"] for item in allocations), 0) != amount:
            raise serializers.ValidationError({"allocations": "核销金额合计必须等于付款金额。"})
        if payment_request:
            if not payment_request.supplier_invoice_id:
                raise serializers.ValidationError({"payment_request": "佣金付款申请不能用于供应商付款。"})
            if payment_request.status != PaymentRequest.Status.APPROVED:
                raise serializers.ValidationError({"payment_request": "付款申请尚未批准。"})
            if payment_request.supplier_invoice.supplier_id != supplier.id:
                raise serializers.ValidationError({"payment_request": "付款申请与付款供应商不一致。"})
            already_paid = sum((item.amount for item in payment_request.payments.all()), Decimal("0"))
            remaining = max(payment_request.requested_amount - already_paid, Decimal("0"))
            if amount > remaining:
                raise serializers.ValidationError({"amount": f"付款金额不能超过该申请剩余可付金额 {remaining}。"})
        for item in allocations:
            invoice = item["supplier_invoice"]
            if invoice.supplier_id != supplier.id:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 不属于当前供应商。"})
            if invoice.currency.upper() != attrs.get("currency", "EUR").upper():
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 与付款币种不一致。"})
            if item["amount"] > invoice.outstanding_amount:
                raise serializers.ValidationError({"allocations": f"发票 {invoice.number} 核销金额超过待付余额。"})
        return attrs

    def create(self, validated_data):
        allocations = validated_data.pop("allocations", [])
        payment = SupplierPayment.objects.create(created_by=self.context["request"].user, **validated_data)
        SupplierPaymentAllocation.objects.bulk_create(
            [SupplierPaymentAllocation(payment=payment, **item) for item in allocations]
        )
        return payment


class CashbookEntrySerializer(serializers.ModelSerializer):
    class Meta:
        model = CashbookEntry
        fields = "__all__"
        read_only_fields = ["created_by"]

    def validate(self, attrs):
        if self.instance and self.instance.posted:
            raise serializers.ValidationError("已过账现金账不可直接修改，请使用冲销流程。")
        if attrs.get("reversal_of"):
            raise serializers.ValidationError({"reversal_of": "冲销关联只能由系统生成。"})
        return attrs


class ChartOfAccountSerializer(serializers.ModelSerializer):
    account_type_label = serializers.CharField(source="get_account_type_display", read_only=True)

    class Meta:
        model = ChartOfAccount
        fields = "__all__"

    def validate(self, attrs):
        parent = attrs.get("parent", getattr(self.instance, "parent", None))
        account_type = attrs.get("account_type", getattr(self.instance, "account_type", None))
        if parent and parent.account_type != account_type:
            raise serializers.ValidationError({"parent": "父级科目与子科目的类型必须一致。"})
        if self.instance and parent and parent.pk == self.instance.pk:
            raise serializers.ValidationError({"parent": "科目不能以自身作为父级。"})
        return attrs


class JournalLineSerializer(serializers.ModelSerializer):
    account_code = serializers.CharField(source="account.code", read_only=True)
    account_name = serializers.CharField(source="account.name", read_only=True)

    class Meta:
        model = JournalLine
        fields = "__all__"
        read_only_fields = ["entry"]


class JournalEntrySerializer(serializers.ModelSerializer):
    lines = JournalLineSerializer(many=True)
    total_debit = serializers.DecimalField(max_digits=18, decimal_places=2, read_only=True)
    total_credit = serializers.DecimalField(max_digits=18, decimal_places=2, read_only=True)

    class Meta:
        model = JournalEntry
        fields = "__all__"
        read_only_fields = ["created_by", "posted_by", "posted_at", "status", "reversal_of", "reversal_reason"]

    def validate(self, attrs):
        if self.instance and self.instance.status != JournalEntry.Status.DRAFT:
            raise serializers.ValidationError("已过账或已冲销凭证不可修改。")
        rate = Decimal(str(attrs.get("exchange_rate_to_eur", getattr(self.instance, "exchange_rate_to_eur", 1))))
        if rate <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "入账汇率必须大于 0。"})
        lines = attrs.get("lines")
        if lines is not None:
            if len(lines) < 2:
                raise serializers.ValidationError({"lines": "会计凭证至少需要两条分录。"})
            debit = sum((Decimal(str(line.get("debit", 0))) for line in lines), Decimal("0"))
            credit = sum((Decimal(str(line.get("credit", 0))) for line in lines), Decimal("0"))
            if debit <= 0 or debit != credit:
                raise serializers.ValidationError({"lines": "借方与贷方合计必须相等且大于 0。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        entry = JournalEntry.objects.create(created_by=self.context["request"].user, **validated_data)
        JournalLine.objects.bulk_create([JournalLine(entry=entry, **line) for line in lines])
        return entry

    @transaction.atomic
    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        instance = super().update(instance, validated_data)
        if lines is not None:
            instance.lines.all().delete()
            JournalLine.objects.bulk_create([JournalLine(entry=instance, **line) for line in lines])
        return instance


class ExpenseAllocationSerializer(serializers.ModelSerializer):
    order_number = serializers.CharField(source="sales_order.number", read_only=True, default="")
    sku = serializers.CharField(source="product.sku", read_only=True, default="")

    class Meta:
        model = ExpenseAllocation
        fields = "__all__"
        read_only_fields = ["created_by"]


class SalesCostAllocationSerializer(serializers.ModelSerializer):
    order_number = serializers.CharField(source="sales_order_line.order.number", read_only=True)
    sku = serializers.CharField(source="sales_order_line.product.sku", read_only=True)

    class Meta:
        model = SalesCostAllocation
        fields = "__all__"


class CompanyBankAccountSerializer(serializers.ModelSerializer):
    class Meta:
        model = CompanyBankAccount
        fields = "__all__"

    def validate(self, attrs):
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "币种必须是 EUR、USD 或 CNY。"})
        attrs["currency"] = currency
        return attrs


class CustomerStatementSerializer(serializers.ModelSerializer):
    customer_code = serializers.CharField(source="customer.code", read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    bank_account_detail = CompanyBankAccountSerializer(source="bank_account", read_only=True)

    class Meta:
        model = CustomerStatement
        fields = "__all__"
        validators = []
        read_only_fields = [
            "number", "version", "status", "opening_balance", "period_debit", "period_credit",
            "closing_balance", "snapshot", "generated_by", "reviewed_by", "reviewed_at",
            "queued_at", "sent_at", "confirmed_by", "confirmed_at",
            "confirmation_reference", "confirmation_note", "voided_at", "dispute_note",
        ]

    def validate(self, attrs):
        period_start = attrs.get("period_start")
        period_end = attrs.get("period_end")
        currency = str(attrs.get("currency") or "EUR").upper()
        if period_start and period_end and period_end < period_start:
            raise serializers.ValidationError({"period_end": "结束日期不能早于开始日期。"})
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "币种必须是 EUR、USD 或 CNY。"})
        attrs["currency"] = currency
        return attrs


class FixedAssetCategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = FixedAssetCategory
        fields = "__all__"


class FixedAssetDepartmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = FixedAssetDepartment
        fields = "__all__"


class FixedAssetLocationSerializer(serializers.ModelSerializer):
    class Meta:
        model = FixedAssetLocation
        fields = "__all__"


class FixedAssetDepreciationSerializer(serializers.ModelSerializer):
    class Meta:
        model = FixedAssetDepreciation
        fields = "__all__"
        read_only_fields = ["posted_at", "posted_by", "reversed_at", "reversed_by"]


class FixedAssetEventSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, default="")

    class Meta:
        model = FixedAssetEvent
        fields = "__all__"
        read_only_fields = ["created_by"]


class FixedAssetCountLineSerializer(serializers.ModelSerializer):
    asset_code = serializers.CharField(source="asset.code", read_only=True)
    asset_name = serializers.CharField(source="asset.name", read_only=True)
    has_difference = serializers.BooleanField(read_only=True)

    class Meta:
        model = FixedAssetCountLine
        fields = "__all__"
        read_only_fields = [
            "count", "asset", "expected_department", "expected_location",
            "expected_custodian", "expected_status",
        ]


class FixedAssetCountSerializer(serializers.ModelSerializer):
    lines = FixedAssetCountLineSerializer(many=True, read_only=True)
    line_count = serializers.IntegerField(source="lines.count", read_only=True)
    difference_count = serializers.SerializerMethodField()

    class Meta:
        model = FixedAssetCount
        fields = "__all__"
        read_only_fields = [
            "status", "created_by", "started_at", "submitted_at",
            "reviewed_by", "reviewed_at",
        ]

    def get_difference_count(self, obj):
        return sum(1 for line in obj.lines.all() if line.has_difference)


class FixedAssetSerializer(serializers.ModelSerializer):
    original_value = serializers.DecimalField(max_digits=16, decimal_places=2, required=False)
    net_book_value = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    monthly_depreciation = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    disposal_gain_loss = serializers.DecimalField(max_digits=16, decimal_places=2, read_only=True)
    category_name = serializers.CharField(source="asset_category.name", read_only=True, default="")
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, default="")
    supplier_invoice_number = serializers.CharField(source="supplier_invoice.number", read_only=True, default="")
    custodian_username = serializers.CharField(source="custodian_user.username", read_only=True, default="")
    department_name = serializers.CharField(source="department_master.name", read_only=True, default="")
    location_name = serializers.CharField(source="location_master.name", read_only=True, default="")
    depreciations = FixedAssetDepreciationSerializer(many=True, read_only=True)
    events = FixedAssetEventSerializer(many=True, read_only=True)

    class Meta:
        model = FixedAsset
        fields = "__all__"
        read_only_fields = [
            "accumulated_depreciation", "accumulated_impairment", "disposal_date", "disposal_reason", "disposal_proceeds",
            "disposal_cost", "disposed_by", "approval_status", "created_by", "approved_by", "approved_at", "approval_note",
            "acquisition_posted_by", "acquisition_posted_at",
        ]

    def validate(self, attrs):
        instance = self.instance
        category = attrs.get("asset_category", getattr(instance, "asset_category", None))
        if not instance and category:
            attrs.setdefault("useful_life_months", category.useful_life_months)
            attrs.setdefault("depreciation_method", category.depreciation_method)
            original_currency_value = attrs.get("original_currency_value")
            rate = attrs.get("exchange_rate_to_eur", Decimal("1"))
            if "original_value" not in attrs and original_currency_value is not None:
                attrs["original_value"] = (original_currency_value * rate).quantize(Decimal("0.01"))
            if "residual_value" not in attrs and attrs.get("original_value") is not None:
                attrs["residual_value"] = (
                    attrs["original_value"] * category.residual_rate / Decimal("100")
                ).quantize(Decimal("0.01"))
        original = attrs.get("original_value", getattr(instance, "original_value", None))
        residual = attrs.get("residual_value", getattr(instance, "residual_value", 0))
        if original is not None and residual is not None and residual > original:
            raise serializers.ValidationError({"residual_value": "残值不能高于资产原值。"})
        if instance and instance.status == FixedAsset.Status.DISPOSED:
            protected = {"original_value", "residual_value", "useful_life_months", "acquisition_date"}
            if protected.intersection(attrs):
                raise serializers.ValidationError("已处置资产的核算基础不能直接修改。")
        if instance and instance.approval_status == FixedAsset.ApprovalStatus.APPROVED:
            protected = {
                "asset_category", "acquisition_date", "currency", "original_currency_value",
                "exchange_rate_to_eur", "original_value", "residual_value", "useful_life_months",
                "depreciation_method", "supplier", "supplier_invoice",
            }
            if protected.intersection(attrs):
                raise serializers.ValidationError("已审核资产的核算基础不能直接修改；请走价值调整或处置流程。")
        if original is None:
            raise serializers.ValidationError({"original_value": "必须填写入账原值，或填写原币金额与兑 EUR 汇率。"})
        return attrs


class CommissionSettlementLineSerializer(serializers.ModelSerializer):
    receipt_number = serializers.SerializerMethodField()
    payment_date = serializers.SerializerMethodField()
    invoice_number = serializers.SerializerMethodField()
    sku = serializers.SerializerMethodField()
    product_name = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()
    order_number = serializers.SerializerMethodField()

    class Meta:
        model = CommissionSettlementLine
        fields = "__all__"
        read_only_fields = ["settlement"]

    def get_receipt_number(self, obj):
        if obj.payment_allocation_id:
            return obj.payment_allocation.receipt.number
        return obj.credit_note_line.credit_note.number if obj.credit_note_line_id else ""

    def get_payment_date(self, obj):
        if obj.payment_allocation_id:
            return obj.payment_allocation.receipt.payment_date
        return obj.credit_note_line.credit_note.issue_date if obj.credit_note_line_id else None

    def get_invoice_number(self, obj):
        return obj.invoice_line.invoice.number if obj.invoice_line_id else ""

    def get_sku(self, obj):
        return obj.invoice_line.product.sku if obj.invoice_line_id and obj.invoice_line.product_id else ""

    def get_product_name(self, obj):
        return obj.invoice_line.product.name_zh if obj.invoice_line_id and obj.invoice_line.product_id else ""

    def get_customer_name(self, obj):
        return obj.invoice_line.invoice.customer.name if obj.invoice_line_id else ""

    def get_order_number(self, obj):
        return obj.invoice_line.invoice.order.number if obj.invoice_line_id and obj.invoice_line.invoice.order_id else ""


class CommissionRecalculationTaskSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    salesperson_name = serializers.CharField(source="salesperson.username", read_only=True)
    source_settlement_number = serializers.CharField(source="source_settlement.number", read_only=True)
    result_settlement_number = serializers.CharField(
        source="result_settlement.number", read_only=True, default=""
    )

    class Meta:
        model = CommissionRecalculationTask
        fields = "__all__"
        read_only_fields = [
            "number", "source_settlement", "salesperson", "currency", "period_start", "period_end",
            "reason", "status", "result_settlement", "created_by", "completed_by", "completed_at",
            "cancellation_reason",
        ]


class CommissionSettlementSerializer(serializers.ModelSerializer):
    salesperson_name = serializers.CharField(source="salesperson.username", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    lines = CommissionSettlementLineSerializer(many=True, read_only=True)
    line_count = serializers.IntegerField(source="lines.count", read_only=True)
    sales_amount_eur = serializers.SerializerMethodField()
    commission_amount_eur = serializers.SerializerMethodField()
    paid_amount_eur = serializers.SerializerMethodField()
    exchange_difference_eur = serializers.SerializerMethodField()
    payment_request_id = serializers.SerializerMethodField()
    payment_request_number = serializers.SerializerMethodField()
    payment_request_status = serializers.SerializerMethodField()
    carry_forward_from_number = serializers.CharField(
        source="carry_forward_from.number", read_only=True, default=""
    )
    recalculation_tasks = CommissionRecalculationTaskSerializer(many=True, read_only=True)

    class Meta:
        model = CommissionSettlement
        fields = "__all__"
        read_only_fields = [
            "sales_amount", "commission_rate", "commission_amount", "status", "approved_by", "approved_at",
            "paid_by", "paid_at", "payment_reference", "payment_account", "actual_payment_amount",
            "payment_exchange_rate_to_eur", "reversed_by", "reversed_at", "reversal_reason",
        ]

    def get_sales_amount_eur(self, obj):
        return (
            Decimal(str(obj.sales_amount)) * Decimal(str(obj.exchange_rate_to_eur))
        ).quantize(Decimal("0.01"))

    def get_commission_amount_eur(self, obj):
        return (
            Decimal(str(obj.commission_amount)) * Decimal(str(obj.exchange_rate_to_eur))
        ).quantize(Decimal("0.01"))

    def get_paid_amount_eur(self, obj):
        if obj.actual_payment_amount is None or obj.payment_exchange_rate_to_eur is None:
            return None
        return (obj.actual_payment_amount * obj.payment_exchange_rate_to_eur).quantize(Decimal("0.01"))

    def get_exchange_difference_eur(self, obj):
        paid = self.get_paid_amount_eur(obj)
        if paid is None:
            return None
        return (paid - self.get_commission_amount_eur(obj)).quantize(Decimal("0.01"))

    def _payment_request(self, obj):
        return getattr(obj, "payment_request", None)

    def get_payment_request_id(self, obj):
        item = self._payment_request(obj)
        return item.id if item else None

    def get_payment_request_number(self, obj):
        item = self._payment_request(obj)
        return item.number if item else ""

    def get_payment_request_status(self, obj):
        item = self._payment_request(obj)
        return item.status if item else ""

    def validate(self, attrs):
        start = attrs.get("period_start", getattr(self.instance, "period_start", None))
        end = attrs.get("period_end", getattr(self.instance, "period_end", None))
        if start and end and end < start:
            raise serializers.ValidationError({"period_end": "结束日期不能早于开始日期。"})
        salesperson = attrs.get("salesperson", getattr(self.instance, "salesperson", None))
        if salesperson and start and end:
            overlap = CommissionSettlement.objects.filter(
                salesperson=salesperson,
                period_start__lte=end,
                period_end__gte=start,
            ).exclude(status=CommissionSettlement.Status.REVERSED)
            if self.instance:
                overlap = overlap.exclude(pk=self.instance.pk)
            if overlap.exists():
                raise serializers.ValidationError("同一业务员不能创建日期重叠的有效佣金结算。")
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        rate = attrs.get("exchange_rate_to_eur", getattr(self.instance, "exchange_rate_to_eur", 1))
        if Decimal(str(rate)) <= 0:
            raise serializers.ValidationError({"exchange_rate_to_eur": "结算汇率必须大于 0。"})
        attrs["currency"] = currency
        return attrs
