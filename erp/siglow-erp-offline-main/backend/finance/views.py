from calendar import monthrange
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from django.contrib.auth import get_user_model
from django.http import HttpResponse
from django.db import transaction
from django.db.models import Max, Q, Sum
from django.utils import timezone
from rest_framework import decorators, response, status, viewsets
from config.offline_policy import OFFLINE_NETWORK_MESSAGE, offline_mode_enabled
from integrations.jobs import prepare_outbound_email, prepare_outbound_job
from integrations.serializers import IntegrationJobSerializer
from catalog.models import Customer
from purchasing.models import InventoryValuationLayer
from sales.models import (
    CreditNote, PaymentAllocation, PaymentReceipt, PaymentRefund, SalesInvoice,
    SalesInvoiceLine, SalesOrderLine,
)
from core.models import AccountingPeriod, AuditEvent
from .models import (
    AccountingExport, BankStatement, CashbookEntry, ChartOfAccount, CommissionRecalculationTask, CommissionSettlement,
    CommissionSettlementLine, CompanyBankAccount, CustomerStatement,
    CustomerStatementDocument,
    ExchangeRate, JournalEntry, JournalLine,
    ExpenseAllocation, FixedAsset, FixedAssetCategory, FixedAssetCount, FixedAssetCountLine,
    FixedAssetDepartment, FixedAssetLocation,
    FixedAssetDepreciation, FixedAssetEvent,
    PaymentRequest, PaymentRequestApproval, ReconciliationMatch, SalesCostAllocation,
    SupplierInvoice, SupplierPayment,
)
from .services import (
    approve_commission_settlement, calculate_commission_settlement,
    pay_commission_settlement, reverse_commission_settlement,
)
from .exchange_rates import ExchangeRateSyncError, latest_rate_snapshot, sync_ecb_reference_rates
from .serializers import (
    AccountingExportSerializer, BankStatementSerializer, CashbookEntrySerializer, ChartOfAccountSerializer,
    CompanyBankAccountSerializer, CustomerStatementSerializer, JournalEntrySerializer,
    CommissionRecalculationTaskSerializer, CommissionSettlementSerializer, ExchangeRateSerializer, ExpenseAllocationSerializer,
    FixedAssetCategorySerializer, FixedAssetCountSerializer, FixedAssetDepartmentSerializer,
    FixedAssetDepreciationSerializer, FixedAssetEventSerializer, FixedAssetLocationSerializer,
    FixedAssetSerializer, PaymentRequestSerializer, ReconciliationMatchSerializer,
    SalesCostAllocationSerializer, SupplierInvoiceSerializer, SupplierPaymentSerializer,
)
from .statements import archive_statement_document, build_statement_snapshot


class ExchangeRateViewSet(viewsets.ModelViewSet):
    queryset = ExchangeRate.objects.all()
    serializer_class = ExchangeRateSerializer

    @decorators.action(detail=False, methods=["get"])
    def latest(self, request):
        return response.Response({"results": latest_rate_snapshot()})

    @decorators.action(detail=False, methods=["post"], url_path="sync-ecb")
    def sync_ecb(self, request):
        if offline_mode_enabled():
            return response.Response(
                {"detail": OFFLINE_NETWORK_MESSAGE},
                status=status.HTTP_409_CONFLICT,
            )
        try:
            rows = sync_ecb_reference_rates()
        except ExchangeRateSyncError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        AuditEvent.objects.create(
            actor=request.user,
            action="exchange_rate.ecb_sync",
            entity_type="ExchangeRate",
            entity_id=",".join(str(row.pk) for row in rows),
            after={"rates": self.get_serializer(rows, many=True).data},
            source="ui",
        )
        return response.Response(self.get_serializer(rows, many=True).data)

    @decorators.action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        row = self.get_object()
        if row.status == ExchangeRate.Status.APPROVED:
            return response.Response(self.get_serializer(row).data)
        before = self.get_serializer(row).data
        row.status = ExchangeRate.Status.APPROVED
        row.approved_by = request.user
        row.approved_at = timezone.now()
        row.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="exchange_rate.approve", entity_type="ExchangeRate",
            entity_id=str(row.pk), before=before, after=self.get_serializer(row).data, source="ui",
        )
        return response.Response(self.get_serializer(row).data)


class BankStatementViewSet(viewsets.ModelViewSet):
    queryset = BankStatement.objects.prefetch_related("lines").order_by("-period_end", "-id")
    serializer_class = BankStatementSerializer

    def perform_create(self, serializer):
        serializer.save(uploaded_by=self.request.user)

    @decorators.action(detail=True, methods=["post"], url_path="auto-match")
    @transaction.atomic
    def auto_match(self, request, pk=None):
        statement = self.get_object()
        matched = []
        ambiguous = []
        for line in statement.lines.select_for_update().filter(matched=False, amount__gt=0).exclude(
            matches__status__in=[ReconciliationMatch.Status.SUGGESTED, ReconciliationMatch.Status.CONFIRMED]
        ):
            if not line.bank_reference and not line.counterparty:
                continue
            lookup = Q()
            if line.bank_reference:
                lookup |= Q(number__icontains=line.bank_reference)
            if line.counterparty:
                lookup |= Q(customer__name__icontains=line.counterparty)
            candidates = [invoice for invoice in SalesInvoice.objects.filter(
                lookup,
                status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID],
                currency=statement.currency,
                invoice_date__lte=line.transaction_date,
            ).select_related("customer").prefetch_related("lines", "payment_allocations", "credit_allocations")[:20]
                if line.amount <= invoice.outstanding_amount]
            if len(candidates) != 1:
                if candidates:
                    ambiguous.append(line.id)
                continue
            candidate = candidates[0]
            match = ReconciliationMatch.objects.create(
                statement_line=line,
                invoice=candidate,
                customer=candidate.customer,
                amount=line.amount,
                invoice_amount=line.amount,
                exchange_rate=Decimal("1"),
                matched_by=request.user,
                note="系统按发票号或客户名称唯一匹配；仍需财务复核入账。",
            )
            matched.append(match.id)
        return response.Response({"matched": matched, "ambiguous_lines": ambiguous})


class ReconciliationMatchViewSet(viewsets.ModelViewSet):
    queryset = ReconciliationMatch.objects.select_related(
        "statement_line", "receipt", "invoice", "customer"
    ).order_by("-created_at", "-pk")
    serializer_class = ReconciliationMatchSerializer

    @transaction.atomic
    def perform_create(self, serializer):
        invoice = serializer.validated_data.get("invoice")
        receipt = serializer.validated_data.get("receipt")
        serializer.save(
            matched_by=self.request.user,
            customer=serializer.validated_data.get("customer") or (invoice.customer if invoice else receipt.customer),
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def confirm(self, request, pk=None):
        match = ReconciliationMatch.objects.select_for_update(of=("self",)).select_related(
            "statement_line__statement", "invoice", "customer"
        ).get(pk=self.get_object().pk)
        if match.status != ReconciliationMatch.Status.SUGGESTED:
            return response.Response({"detail": "只有待复核匹配可以入账。"}, status=status.HTTP_409_CONFLICT)
        if match.receipt_id:
            receipt = PaymentReceipt.objects.select_for_update().get(pk=match.receipt_id)
            if receipt.status != PaymentReceipt.Status.POSTED:
                return response.Response({"detail": "关联回款尚未入账。"}, status=status.HTTP_409_CONFLICT)
            match.customer = receipt.customer
            match.status = ReconciliationMatch.Status.CONFIRMED
            match.reviewed_by = request.user
            match.reviewed_at = timezone.now()
            match.save(update_fields=["customer", "status", "reviewed_by", "reviewed_at", "updated_at"])
            line = match.statement_line
            line.matched = True
            line.save(update_fields=["matched"])
            if not line.statement.lines.filter(matched=False).exists():
                line.statement.status = BankStatement.Status.RECONCILED
                line.statement.save(update_fields=["status", "updated_at"])
            return response.Response(self.get_serializer(match).data)
        if not match.invoice_id or not match.customer_id:
            return response.Response({"detail": "入账前必须关联客户和发票。"}, status=status.HTTP_409_CONFLICT)
        invoice = SalesInvoice.objects.select_for_update().get(pk=match.invoice_id)
        invoice_amount = min(match.invoice_amount or match.amount, invoice.outstanding_amount)
        if invoice_amount <= 0:
            return response.Response({"detail": "发票已无待收金额。"}, status=status.HTTP_409_CONFLICT)
        line = match.statement_line
        receipt = PaymentReceipt.objects.create(
            number=f"BANK-{line.statement.reference}-{line.pk}", customer=match.customer,
            currency=invoice.currency, payment_date=line.transaction_date, amount=invoice_amount,
            status=PaymentReceipt.Status.POSTED, method=PaymentReceipt.Method.BANK,
            reference=line.bank_reference or line.statement.reference,
            notes=line.description, created_by=request.user,
        )
        PaymentAllocation.objects.create(receipt=receipt, invoice=invoice, amount=invoice_amount)
        invoice.status = (
            SalesInvoice.Status.PAID if invoice.outstanding_amount <= 0 else SalesInvoice.Status.PARTIALLY_PAID
        )
        invoice.save(update_fields=["status", "updated_at"])
        match.receipt = receipt
        match.status = ReconciliationMatch.Status.CONFIRMED
        match.reviewed_by = request.user
        match.reviewed_at = timezone.now()
        match.save(update_fields=["receipt", "status", "reviewed_by", "reviewed_at", "updated_at"])
        line.matched = True
        line.save(update_fields=["matched"])
        if not line.statement.lines.filter(matched=False).exists():
            line.statement.status = BankStatement.Status.RECONCILED
            line.statement.save(update_fields=["status", "updated_at"])
        CashbookEntry.objects.create(
            number=f"CB-{receipt.number}", entry_date=receipt.payment_date,
            entry_type=CashbookEntry.EntryType.RECEIPT, account_name=line.statement.account_name or line.statement.bank_name,
            counterparty=line.counterparty or match.customer.name, amount=match.amount, currency=line.statement.currency,
            reference_type="PaymentReceipt", reference_id=str(receipt.pk), description=line.description,
            posted=True, created_by=request.user,
        )
        from .accounting import post_reconciled_receipt
        try:
            post_reconciled_receipt(receipt, match, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        AuditEvent.objects.create(
            actor=request.user, action="bank_match.confirm", entity_type="ReconciliationMatch",
            entity_id=str(match.pk), after={
                "receipt": receipt.number, "invoice": invoice.number,
                "bank_amount": str(match.amount), "bank_currency": line.statement.currency,
                "invoice_amount": str(invoice_amount), "invoice_currency": invoice.currency,
                "exchange_rate": str(match.exchange_rate), "fee_amount": str(match.fee_amount),
                "tolerance_amount": str(match.tolerance_amount), "rate_source": match.rate_source,
            },
        )
        return response.Response(self.get_serializer(match).data)

    @decorators.action(detail=True, methods=["post"])
    def reject(self, request, pk=None):
        match = self.get_object()
        if match.status != ReconciliationMatch.Status.SUGGESTED:
            return response.Response({"detail": "只有待复核匹配可以拒绝。"}, status=status.HTTP_409_CONFLICT)
        match.status = ReconciliationMatch.Status.REJECTED
        match.reviewed_by = request.user
        match.reviewed_at = timezone.now()
        match.note = str(request.data.get("note", match.note)).strip()
        match.save(update_fields=["status", "reviewed_by", "reviewed_at", "note", "updated_at"])
        return response.Response(self.get_serializer(match).data)


class AccountingExportViewSet(viewsets.ModelViewSet):
    queryset = AccountingExport.objects.all().order_by("-created_at")
    serializer_class = AccountingExportSerializer

    def perform_create(self, serializer):
        serializer.save(generated_by=self.request.user)


class SupplierInvoiceViewSet(viewsets.ModelViewSet):
    queryset = SupplierInvoice.objects.select_related("supplier", "purchase_order", "created_by").prefetch_related("payment_allocations")
    serializer_class = SupplierInvoiceSerializer
    search_fields = ["number", "supplier__code", "supplier__name", "purchase_order__number"]
    ordering_fields = ["invoice_date", "due_date", "total_amount", "status"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def approve(self, request, pk=None):
        item = SupplierInvoice.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != SupplierInvoice.Status.DRAFT:
            return response.Response({"detail": "只有草稿供应商发票可以审核。"}, status=status.HTTP_409_CONFLICT)
        item.status = SupplierInvoice.Status.APPROVED
        item.save(update_fields=["status", "updated_at"])
        from .accounting import post_supplier_invoice
        try:
            post_supplier_invoice(item, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        AuditEvent.objects.create(
            actor=request.user, action="supplier_invoice.approve", entity_type="SupplierInvoice",
            entity_id=str(item.pk), after={"number": item.number, "total": str(item.total_amount)},
        )
        return response.Response(self.get_serializer(item).data)


class PaymentRequestViewSet(viewsets.ModelViewSet):
    queryset = PaymentRequest.objects.select_related(
        "supplier_invoice__supplier", "commission_settlement__salesperson", "requested_by", "reviewed_by"
    ).prefetch_related("approvals__reviewer")
    serializer_class = PaymentRequestSerializer
    search_fields = [
        "number", "supplier_invoice__number", "supplier_invoice__supplier__name",
        "commission_settlement__number", "commission_settlement__salesperson__username",
    ]
    ordering_fields = ["requested_date", "planned_payment_date", "requested_amount", "status"]

    def perform_create(self, serializer):
        serializer.save(requested_by=self.request.user)

    @staticmethod
    def source_financials(item):
        if item.supplier_invoice_id:
            source = item.supplier_invoice
            return source.currency, source.exchange_rate_to_eur, "supplier_invoice", source.number
        source = item.commission_settlement
        return source.currency, source.exchange_rate_to_eur, "commission_settlement", source.number

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def submit(self, request, pk=None):
        from .accounting import resolve_rate

        # Lock only the payment-request row. PostgreSQL rejects FOR UPDATE when
        # select_related() adds nullable outer joins for the two alternative sources.
        item = PaymentRequest.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRequest.Status.DRAFT:
            return response.Response({"detail": "只有草稿可以提交审批。"}, status=status.HTTP_409_CONFLICT)
        try:
            currency, fallback_rate, source_type, source_number = self.source_financials(item)
            rate = resolve_rate(currency, item.requested_date, fallback_rate)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        eur_amount = (item.requested_amount * rate).quantize(Decimal("0.01"))
        item.required_approvals = 2 if eur_amount >= Decimal("10000") else 1
        item.approval_policy_snapshot = {
            "version": "2026-11-21", "currency": currency,
            "rate_to_eur": str(rate), "amount_eur": str(eur_amount),
            "threshold_eur": "10000", "required_approvals": item.required_approvals,
            "source_type": source_type, "source_number": source_number,
        }
        item.status = PaymentRequest.Status.PENDING
        item.save(update_fields=["status", "required_approvals", "approval_policy_snapshot", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_request.submit", entity_type="PaymentRequest", entity_id=str(item.pk),
            after={"status": item.status, **item.approval_policy_snapshot},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def approve(self, request, pk=None):
        item = PaymentRequest.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRequest.Status.PENDING:
            return response.Response({"detail": "只有待审批申请可以批准。"}, status=status.HTTP_409_CONFLICT)
        if item.requested_by_id == request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "付款申请人不能审批自己的申请。"}, status=status.HTTP_403_FORBIDDEN)
        approval, created = PaymentRequestApproval.objects.get_or_create(
            payment_request=item, reviewer=request.user,
            defaults={"decision": PaymentRequestApproval.Decision.APPROVED, "note": request.data.get("review_note", "")},
        )
        if not created:
            return response.Response({"detail": "当前审批人已经处理过该申请。"}, status=status.HTTP_409_CONFLICT)
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = approval.note
        if item.approval_count >= item.required_approvals:
            item.status = PaymentRequest.Status.APPROVED
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_request.approve", entity_type="PaymentRequest", entity_id=str(item.pk),
            after={"status": item.status, "approval_count": item.approval_count,
                   "required_approvals": item.required_approvals, "note": item.review_note},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reject(self, request, pk=None):
        item = PaymentRequest.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRequest.Status.PENDING:
            return response.Response({"detail": "只有待审批申请可以驳回。"}, status=status.HTTP_409_CONFLICT)
        note = str(request.data.get("review_note", "")).strip()
        if not note:
            return response.Response({"detail": "驳回原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        PaymentRequestApproval.objects.get_or_create(
            payment_request=item, reviewer=request.user,
            defaults={"decision": PaymentRequestApproval.Decision.REJECTED, "note": note},
        )
        item.status = PaymentRequest.Status.REJECTED
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = note
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="payment_request.reject", entity_type="PaymentRequest", entity_id=str(item.pk), after={"status": item.status, "note": item.review_note})
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"], url_path="prepare-dingtalk")
    def prepare_dingtalk(self, request, pk=None):
        item = self.get_object()
        if item.status != PaymentRequest.Status.PENDING:
            return response.Response({"detail": "只有待审批付款申请可以准备钉钉审批。"}, status=status.HTTP_409_CONFLICT)
        currency, _rate, source_type, source_number = self.source_financials(item)
        job = prepare_outbound_job(
            connector="dingtalk", operation="submit_payment_approval", entity=item, user=request.user,
            payload={
                "payment_request_number": item.number, "amount": str(item.requested_amount),
                "currency": currency, "source_type": source_type, "source_number": source_number,
                "approval_count": item.approval_count, "required_approvals": item.required_approvals,
                "policy_snapshot": item.approval_policy_snapshot,
            },
        )
        return response.Response(IntegrationJobSerializer(job).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="apply-dingtalk-receipt")
    @transaction.atomic
    def apply_dingtalk_receipt(self, request, pk=None):
        from integrations.models import IntegrationJob, IntegrationReceipt

        item = PaymentRequest.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRequest.Status.PENDING:
            return response.Response({"detail": "只有待审批付款申请可以接收钉钉审批回执。"}, status=status.HTTP_409_CONFLICT)
        job_number = str(request.data.get("job_number", "")).strip()
        job = IntegrationJob.objects.filter(
            number=job_number, connector="dingtalk", operation="submit_payment_approval",
            entity_type=item.__class__.__name__, entity_id=str(item.pk),
        ).first()
        if not job:
            return response.Response({"detail": "未找到与该付款申请绑定的钉钉任务。"}, status=status.HTTP_404_NOT_FOUND)
        receipt = IntegrationReceipt.objects.filter(job=job).order_by("-received_at", "-id").first()
        if not receipt or receipt.status.lower() not in {"approved", "rejected"}:
            return response.Response({"detail": "尚无可验证的钉钉批准或驳回回执。"}, status=status.HTTP_409_CONFLICT)
        decision = (
            PaymentRequestApproval.Decision.APPROVED
            if receipt.status.lower() == "approved"
            else PaymentRequestApproval.Decision.REJECTED
        )
        approval, created = PaymentRequestApproval.objects.get_or_create(
            payment_request=item, reviewer=request.user,
            defaults={
                "decision": decision, "note": receipt.message, "source": "dingtalk",
                "external_reference": receipt.external_reference,
            },
        )
        if not created:
            return response.Response({"detail": "该回执执行账户已经处理过此申请。"}, status=status.HTTP_409_CONFLICT)
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = approval.note
        if decision == PaymentRequestApproval.Decision.REJECTED:
            item.status = PaymentRequest.Status.REJECTED
        elif item.approval_count >= item.required_approvals:
            item.status = PaymentRequest.Status.APPROVED
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_request.dingtalk_receipt", entity_type="PaymentRequest",
            entity_id=str(item.pk), after={
                "status": item.status, "job": job.number, "receipt": receipt.external_reference,
                "decision": decision, "approval_count": item.approval_count,
            }, source="dingtalk",
        )
        return response.Response(self.get_serializer(item).data)


class SupplierPaymentViewSet(viewsets.ModelViewSet):
    queryset = SupplierPayment.objects.select_related("supplier", "payment_request").prefetch_related("allocations__supplier_invoice")
    serializer_class = SupplierPaymentSerializer
    http_method_names = ["get", "post", "head", "options"]

    @transaction.atomic
    def perform_create(self, serializer):
        payment = serializer.save()
        for allocation in payment.allocations.select_related("supplier_invoice"):
            invoice = allocation.supplier_invoice
            invoice.status = SupplierInvoice.Status.PAID if invoice.outstanding_amount <= 0 else SupplierInvoice.Status.PARTIALLY_PAID
            invoice.save(update_fields=["status", "updated_at"])
        if payment.payment_request_id:
            request_item = PaymentRequest.objects.select_for_update().get(pk=payment.payment_request_id)
            total_paid = sum((item.amount for item in request_item.payments.all()), Decimal("0"))
            request_item.status = (
                PaymentRequest.Status.PAID
                if total_paid >= request_item.requested_amount
                else PaymentRequest.Status.APPROVED
            )
            request_item.save(update_fields=["status", "updated_at"])
        CashbookEntry.objects.create(
            number=f"CB-{payment.number}", entry_date=payment.payment_date,
            entry_type=CashbookEntry.EntryType.PAYMENT, account_name=payment.method,
            counterparty=payment.supplier.name, amount=payment.amount, currency=payment.currency,
            reference_type="SupplierPayment", reference_id=str(payment.pk),
            description=payment.reference, posted=True, created_by=self.request.user,
        )
        from .accounting import post_supplier_payment
        try:
            post_supplier_payment(payment, self.request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            from rest_framework.exceptions import ValidationError
            raise ValidationError({"detail": str(exc)})
        AuditEvent.objects.create(
            actor=self.request.user, action="supplier_payment.post", entity_type="SupplierPayment",
            entity_id=str(payment.pk), after={"number": payment.number, "amount": str(payment.amount), "reference": payment.reference},
        )


class CashbookEntryViewSet(viewsets.ModelViewSet):
    queryset = CashbookEntry.objects.all()
    serializer_class = CashbookEntrySerializer
    search_fields = ["number", "account_name", "counterparty", "description"]
    ordering_fields = ["entry_date", "amount", "entry_type", "posted"]
    http_method_names = ["get", "post", "head", "options"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reverse(self, request, pk=None):
        item = CashbookEntry.objects.select_for_update().get(pk=self.get_object().pk)
        if not item.posted:
            return response.Response({"detail": "只有已过账记录可以冲销。"}, status=status.HTTP_409_CONFLICT)
        if hasattr(item, "reversal_entry"):
            return response.Response({"detail": "该记录已经冲销。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"detail": "冲销原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        reversal = CashbookEntry.objects.create(
            number=f"REV-{item.number}", entry_date=timezone.localdate(),
            entry_type=CashbookEntry.EntryType.ADJUSTMENT, account_name=item.account_name,
            counterparty=item.counterparty, amount=item.amount, currency=item.currency,
            exchange_rate_to_eur=item.exchange_rate_to_eur, reference_type="CashbookReversal",
            reference_id=str(item.pk), description=reason, posted=True, created_by=request.user,
            reversal_of=item,
        )
        AuditEvent.objects.create(
            actor=request.user, action="cashbook.reverse", entity_type="CashbookEntry", entity_id=str(item.pk),
            before={"number": item.number, "amount": str(item.amount)}, after={"reversal": reversal.number, "reason": reason},
        )
        return response.Response(self.get_serializer(reversal).data, status=status.HTTP_201_CREATED)


class ChartOfAccountViewSet(viewsets.ModelViewSet):
    queryset = ChartOfAccount.objects.select_related("parent").all()
    serializer_class = ChartOfAccountSerializer
    search_fields = ["code", "name"]
    ordering_fields = ["code", "name", "account_type"]

    def destroy(self, request, *args, **kwargs):
        item = self.get_object()
        if item.journal_lines.exists() or item.children.exists():
            return response.Response({"detail": "已有分录或子科目的科目不能删除。"}, status=status.HTTP_409_CONFLICT)
        return super().destroy(request, *args, **kwargs)


class JournalEntryViewSet(viewsets.ModelViewSet):
    queryset = JournalEntry.objects.select_related("created_by", "posted_by", "reversal_of").prefetch_related(
        "lines__account", "lines__customer", "lines__supplier"
    )
    serializer_class = JournalEntrySerializer
    search_fields = ["number", "description", "source_type", "source_id"]
    ordering_fields = ["entry_date", "number", "status"]

    def destroy(self, request, *args, **kwargs):
        item = self.get_object()
        if item.status != JournalEntry.Status.DRAFT:
            return response.Response({"detail": "已过账或已冲销凭证不能删除。"}, status=status.HTTP_409_CONFLICT)
        return super().destroy(request, *args, **kwargs)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def post(self, request, pk=None):
        item = JournalEntry.objects.select_for_update().prefetch_related("lines").get(pk=self.get_object().pk)
        if item.status != JournalEntry.Status.DRAFT:
            return response.Response({"detail": "只有草稿凭证可以过账。"}, status=status.HTTP_409_CONFLICT)
        if AccountingPeriod.objects.filter(
            start_date__lte=item.entry_date, end_date__gte=item.entry_date, is_locked=True
        ).exists():
            return response.Response({"detail": "凭证日期所属会计期间已锁定。"}, status=status.HTTP_409_CONFLICT)
        if item.lines.count() < 2 or item.total_debit <= 0 or item.total_debit != item.total_credit:
            return response.Response({"detail": "借贷不平衡，不能过账。"}, status=status.HTTP_409_CONFLICT)
        item.status = JournalEntry.Status.POSTED
        item.posted_by = request.user
        item.posted_at = timezone.now()
        item.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="journal.post", entity_type="JournalEntry", entity_id=str(item.pk),
            after={"number": item.number, "debit": str(item.total_debit), "credit": str(item.total_credit)},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reverse(self, request, pk=None):
        item = JournalEntry.objects.select_for_update().prefetch_related("lines").get(pk=self.get_object().pk)
        if item.status != JournalEntry.Status.POSTED:
            return response.Response({"detail": "只有已过账凭证可以冲销。"}, status=status.HTTP_409_CONFLICT)
        if hasattr(item, "reversal_entry"):
            return response.Response({"detail": "该凭证已经冲销。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"detail": "冲销原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        reversal_date = date.fromisoformat(str(request.data.get("entry_date") or timezone.localdate()))
        if AccountingPeriod.objects.filter(
            start_date__lte=reversal_date, end_date__gte=reversal_date, is_locked=True
        ).exists():
            return response.Response({"detail": "冲销日期所属会计期间已锁定。"}, status=status.HTTP_409_CONFLICT)
        reversal = JournalEntry.objects.create(
            number=f"REV-{item.number}", entry_date=reversal_date, description=f"冲销 {item.number}: {reason}",
            currency=item.currency, exchange_rate_to_eur=item.exchange_rate_to_eur,
            status=JournalEntry.Status.POSTED, source_type="JournalReversal", source_id=str(item.pk),
            created_by=request.user, posted_by=request.user, posted_at=timezone.now(), reversal_of=item,
            reversal_reason=reason,
        )
        JournalLine.objects.bulk_create([
            JournalLine(
                entry=reversal, account=line.account, description=line.description,
                debit=line.credit, credit=line.debit, customer=line.customer, supplier=line.supplier,
            ) for line in item.lines.all()
        ])
        item.status = JournalEntry.Status.REVERSED
        item.reversal_reason = reason
        item.save(update_fields=["status", "reversal_reason", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="journal.reverse", entity_type="JournalEntry", entity_id=str(item.pk),
            after={"reversal": reversal.number, "reason": reason},
        )
        return response.Response(self.get_serializer(reversal).data, status=status.HTTP_201_CREATED)


class GeneralLedgerReportViewSet(viewsets.ViewSet):
    def _date_range(self, request):
        start = request.query_params.get("start")
        end = request.query_params.get("end")
        if not start or not end:
            raise ValueError("start 和 end 日期不能为空。")
        return date.fromisoformat(start), date.fromisoformat(end)

    def _rows(self, start, end, account_types=None):
        rows = JournalLine.objects.filter(
            entry__status=JournalEntry.Status.POSTED,
            entry__entry_date__gte=start,
            entry__entry_date__lte=end,
        )
        if account_types:
            rows = rows.filter(account__account_type__in=account_types)
        return list(rows.values(
            "account__code", "account__name", "account__account_type"
        ).annotate(debit=Sum("debit"), credit=Sum("credit")).order_by("account__code"))

    @decorators.action(detail=False, methods=["get"], url_path="trial-balance")
    def trial_balance(self, request):
        try:
            start, end = self._date_range(request)
        except (ValueError, TypeError):
            return response.Response({"detail": "start 和 end 必须是有效日期。"}, status=400)
        rows = self._rows(start, end)
        for row in rows:
            row["balance"] = row["debit"] - row["credit"]
        return response.Response({"start": start, "end": end, "rows": rows})

    @decorators.action(detail=False, methods=["get"], url_path="profit-loss")
    def profit_loss(self, request):
        try:
            start, end = self._date_range(request)
        except (ValueError, TypeError):
            return response.Response({"detail": "start 和 end 必须是有效日期。"}, status=400)
        rows = self._rows(start, end, [ChartOfAccount.AccountType.REVENUE, ChartOfAccount.AccountType.EXPENSE])
        revenue = sum((row["credit"] - row["debit"] for row in rows if row["account__account_type"] == "revenue"), Decimal("0"))
        expense = sum((row["debit"] - row["credit"] for row in rows if row["account__account_type"] == "expense"), Decimal("0"))
        return response.Response({"start": start, "end": end, "revenue": revenue, "expense": expense, "profit": revenue - expense, "rows": rows})

    @decorators.action(detail=False, methods=["get"], url_path="balance-sheet")
    def balance_sheet(self, request):
        end_text = request.query_params.get("end")
        if not end_text:
            return response.Response({"detail": "end 日期不能为空。"}, status=400)
        try:
            end = date.fromisoformat(end_text)
        except ValueError:
            return response.Response({"detail": "end 必须是有效日期。"}, status=400)
        rows = self._rows(date(1900, 1, 1), end, ["asset", "liability", "equity"])
        for row in rows:
            normal_debit = row["account__account_type"] == "asset"
            row["balance"] = row["debit"] - row["credit"] if normal_debit else row["credit"] - row["debit"]
        return response.Response({"end": end, "rows": rows})

    @decorators.action(detail=False, methods=["get"], url_path="cash-flow")
    def cash_flow(self, request):
        """Direct-method cash-flow statement from posted journal cash lines.

        Account 1000 is the controlled bank account used by the accounting
        service; 1010 is reserved for petty cash. Source types classify the
        movement into operating, investing or financing activities. The
        detailed source remains visible so finance can audit every amount.
        """
        try:
            start, end = self._date_range(request)
        except (ValueError, TypeError):
            return response.Response({"detail": "start 和 end 必须是有效日期。"}, status=400)
        investing_sources = {
            "FixedAsset", "FixedAssetDisposal", "FixedAssetPartialDisposal",
            "FixedAssetValueAdjustment",
        }
        financing_sources = {
            "CapitalContribution", "Loan", "LoanRepayment", "Dividend",
        }
        cash_lines = JournalLine.objects.filter(
            entry__status=JournalEntry.Status.POSTED,
            entry__entry_date__gte=start,
            entry__entry_date__lte=end,
            account__code__in=["1000", "1010"],
        ).select_related("entry", "account").order_by("entry__entry_date", "entry__number", "id")
        totals = {"operating": Decimal("0"), "investing": Decimal("0"), "financing": Decimal("0")}
        rows = []
        for line in cash_lines:
            source_type = line.entry.source_type or "ManualJournal"
            category = (
                "investing" if source_type in investing_sources else
                "financing" if source_type in financing_sources else
                "operating"
            )
            amount = line.debit - line.credit
            totals[category] += amount
            rows.append({
                "date": line.entry.entry_date,
                "number": line.entry.number,
                "description": line.entry.description,
                "source_type": source_type,
                "source_id": line.entry.source_id,
                "account_code": line.account.code,
                "account_name": line.account.name,
                "category": category,
                "inflow": line.debit,
                "outflow": line.credit,
                "net": amount,
                "account__code": f"{line.entry.number} / {line.account.code}",
                "account__name": line.entry.description,
                "account__account_type": category,
                "debit": line.debit,
                "credit": line.credit,
                "balance": amount,
            })
        net_change = sum(totals.values(), Decimal("0"))
        return response.Response({
            "start": start, "end": end, "currency": "EUR",
            "operating": totals["operating"], "investing": totals["investing"],
            "financing": totals["financing"], "net_change": net_change, "rows": rows,
        })


class ExpenseAllocationViewSet(viewsets.ModelViewSet):
    queryset = ExpenseAllocation.objects.select_related("sales_order", "product", "supplier_invoice")
    serializer_class = ExpenseAllocationSerializer

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class SalesCostAllocationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = SalesCostAllocation.objects.select_related(
        "sales_order_line__order", "sales_order_line__product", "valuation_layer"
    )
    serializer_class = SalesCostAllocationSerializer

    @decorators.action(detail=False, methods=["post"])
    @transaction.atomic
    def generate(self, request):
        created = []
        lines = SalesOrderLine.objects.select_related("product", "order").prefetch_related("delivery_lines__delivery_note")
        for line in lines:
            shipped_quantity = line.shipped_quantity
            if shipped_quantity <= 0:
                continue
            already = line.cost_allocations.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
            remaining = shipped_quantity - already
            if remaining <= 0:
                continue
            layers = InventoryValuationLayer.objects.filter(product=line.product).order_by("posted_at", "id")
            for layer in layers:
                used = layer.sales_allocations.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
                available = layer.quantity - used
                if available <= 0:
                    continue
                quantity = min(remaining, available)
                allocation = SalesCostAllocation.objects.create(
                    sales_order_line=line, valuation_layer=layer, quantity=quantity,
                    unit_cost_eur=layer.total_unit_cost_eur, posted_at=timezone.now(),
                )
                created.append(allocation.pk)
                remaining -= quantity
                if remaining <= 0:
                    break
        return response.Response({"created": created, "count": len(created)})


class CustomerStatementViewSet(viewsets.ModelViewSet):
    queryset = CustomerStatement.objects.select_related(
        "customer", "bank_account", "generated_by", "reviewed_by", "confirmed_by"
    )
    serializer_class = CustomerStatementSerializer
    http_method_names = ["get", "post", "head", "options"]
    search_fields = ["number", "customer__code", "customer__name"]
    ordering_fields = ["period_start", "period_end", "version", "status"]

    def get_queryset(self):
        queryset = super().get_queryset()
        for field in ("customer", "currency", "status"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        return queryset

    def _generate_statement(self, *, customer, currency, period_start, period_end, actor, bank_account=None):
        latest_version = CustomerStatement.objects.select_for_update().filter(
            customer=customer, currency=currency, period_start=period_start, period_end=period_end
        ).aggregate(value=Max("version"))["value"] or 0
        version = latest_version + 1
        if bank_account is None:
            bank_account = CompanyBankAccount.objects.filter(
                currency=currency, active=True
            ).order_by("-is_default", "code").first()
        snapshot = build_statement_snapshot(
            customer, currency, period_start, period_end, bank_account=bank_account
        )
        number = f"STMT-{customer.code}-{currency}-{period_end:%Y%m%d}-V{version}"
        item = CustomerStatement.objects.create(
            number=number, customer=customer, currency=currency, period_start=period_start,
            period_end=period_end, version=version, snapshot=snapshot,
            opening_balance=Decimal(snapshot["opening_balance"]), period_debit=Decimal(snapshot["period_debit"]),
            period_credit=Decimal(snapshot["period_credit"]), closing_balance=Decimal(snapshot["closing_balance"]),
            bank_account=bank_account, generated_by=actor,
        )
        AuditEvent.objects.create(
            actor=actor, action="finance.customer_statement.generated", entity_type="CustomerStatement",
            entity_id=str(item.id), after={"number": item.number, "version": version},
        )
        return item

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        customer = serializer.validated_data["customer"]
        currency = serializer.validated_data["currency"]
        period_start = serializer.validated_data["period_start"]
        period_end = serializer.validated_data["period_end"]
        bank_account = serializer.validated_data.get("bank_account")
        if bank_account and (not bank_account.active or bank_account.currency != currency):
            return response.Response(
                {"bank_account": ["收款账户必须已启用且币种与对账单一致。"]}, status=400
            )
        item = self._generate_statement(
            customer=customer, currency=currency, period_start=period_start,
            period_end=period_end, actor=request.user, bank_account=bank_account,
        )
        return response.Response(self.get_serializer(item).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=False, methods=["get", "post"], url_path="bank-accounts")
    @transaction.atomic
    def bank_accounts(self, request):
        queryset = CompanyBankAccount.objects.all()
        if request.method == "GET":
            currency = request.query_params.get("currency")
            if currency:
                queryset = queryset.filter(currency=currency.upper())
            return response.Response({"count": queryset.count(), "results": CompanyBankAccountSerializer(queryset, many=True).data})
        operation = str(request.data.get("operation") or "create")
        if operation == "create":
            serializer = CompanyBankAccountSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            item = serializer.save()
            AuditEvent.objects.create(
                actor=request.user, action="finance.company_bank_account.created",
                entity_type="CompanyBankAccount", entity_id=str(item.pk),
                after=CompanyBankAccountSerializer(item).data,
            )
            return response.Response(CompanyBankAccountSerializer(item).data, status=201)
        bank_id = request.data.get("id")
        if not bank_id:
            return response.Response({"id": ["该字段不能为空。"]}, status=400)
        item = CompanyBankAccount.objects.get(pk=bank_id)
        if operation == "delete":
            if item.customer_statements.exists():
                return response.Response({"detail": "已被对账单引用的银行账户不能删除，可改为停用。"}, status=409)
            before = CompanyBankAccountSerializer(item).data
            item.delete()
            AuditEvent.objects.create(
                actor=request.user, action="finance.company_bank_account.deleted",
                entity_type="CompanyBankAccount", entity_id=str(bank_id), before=before,
            )
            return response.Response(status=204)
        if operation != "update":
            return response.Response({"operation": ["仅支持 create、update 或 delete。"]}, status=400)
        before = CompanyBankAccountSerializer(item).data
        serializer = CompanyBankAccountSerializer(item, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        item = serializer.save()
        AuditEvent.objects.create(
            actor=request.user, action="finance.company_bank_account.updated",
            entity_type="CompanyBankAccount", entity_id=str(item.pk), before=before,
            after=CompanyBankAccountSerializer(item).data,
        )
        return response.Response(CompanyBankAccountSerializer(item).data)

    @decorators.action(detail=False, methods=["post"], url_path="generate-monthly")
    @transaction.atomic
    def generate_monthly(self, request):
        raw_month = str(request.data.get("month") or timezone.localdate().strftime("%Y-%m"))
        try:
            year, month = (int(part) for part in raw_month.split("-", 1))
            period_start = date(year, month, 1)
            period_end = date(year, month, monthrange(year, month)[1])
        except (TypeError, ValueError):
            return response.Response({"month": ["月份格式必须为 YYYY-MM。"]}, status=400)
        customer_ids = request.data.get("customers") or []
        customer_filter = Q(customer_id__in=customer_ids) if customer_ids else Q()
        pairs = set()
        for model, date_field in (
            (SalesInvoice, "invoice_date"), (PaymentReceipt, "payment_date"),
            (CreditNote, "issue_date"), (PaymentRefund, "refund_date"),
        ):
            pairs.update(model.objects.filter(
                customer_filter, **{f"{date_field}__lte": period_end}
            ).values_list("customer_id", "currency"))
        created = []
        skipped = []
        for customer_id, currency in sorted(pairs):
            latest = CustomerStatement.objects.filter(
                customer_id=customer_id, currency=currency, period_start=period_start,
                period_end=period_end,
            ).order_by("-version").first()
            if latest and latest.status != CustomerStatement.Status.VOID:
                skipped.append(latest.pk)
                continue
            customer = Customer.objects.get(pk=customer_id)
            created.append(self._generate_statement(
                customer=customer, currency=currency, period_start=period_start,
                period_end=period_end, actor=request.user,
            ))
        return response.Response({
            "created": self.get_serializer(created, many=True).data,
            "created_count": len(created), "skipped_ids": skipped,
        }, status=status.HTTP_201_CREATED)

    @decorators.action(detail=False, methods=["post"], url_path="bulk-review")
    @transaction.atomic
    def bulk_review(self, request):
        ids = request.data.get("ids") or []
        rows = list(CustomerStatement.objects.select_for_update().filter(pk__in=ids))
        if len(rows) != len(set(ids)) or any(item.status != CustomerStatement.Status.DRAFT for item in rows):
            return response.Response({"detail": "所选对账单必须全部存在且处于草稿状态。"}, status=409)
        now = timezone.now()
        for item in rows:
            item.status = CustomerStatement.Status.REVIEWED
            item.reviewed_by = request.user
            item.reviewed_at = now
            item.save(update_fields=["status", "reviewed_by", "reviewed_at", "updated_at"])
            AuditEvent.objects.create(
                actor=request.user, action="finance.customer_statement.reviewed",
                entity_type="CustomerStatement", entity_id=str(item.pk), after={"status": item.status},
            )
        return response.Response({"reviewed_count": len(rows), "ids": [item.pk for item in rows]})

    @decorators.action(detail=False, methods=["post"], url_path="bulk-prepare-email")
    @transaction.atomic
    def bulk_prepare_email(self, request):
        ids = request.data.get("ids") or []
        rows = list(CustomerStatement.objects.select_for_update(of=("self",)).select_related("customer").filter(pk__in=ids))
        if len(rows) != len(set(ids)):
            return response.Response({"detail": "存在无效对账单。"}, status=400)
        jobs = []
        errors = []
        for item in rows:
            if item.status != CustomerStatement.Status.REVIEWED or not item.customer.email:
                errors.append({"id": item.pk, "detail": "对账单未复核或客户未维护邮箱。"})
                continue
            pdf = archive_statement_document(item, CustomerStatementDocument.Kind.PDF, request.user)
            xlsx = archive_statement_document(item, CustomerStatementDocument.Kind.XLSX, request.user)
            email = prepare_outbound_email(
                entity=item, user=request.user, recipient=item.customer.email,
                subject=f"Customer statement {item.number}",
                body=f"Dear {item.customer.name},\n\nPlease find attached customer statement {item.number}.\n",
                document_number=item.number, operation="send_customer_statement",
                attachments=[
                    {"archive_type": "customer_statement_document", "archive_id": pdf.pk, "label": pdf.filename, "sha256": pdf.sha256},
                    {"archive_type": "customer_statement_document", "archive_id": xlsx.pk, "label": xlsx.filename, "sha256": xlsx.sha256},
                ],
            )
            jobs.append(email.integration_job)
            item.status = CustomerStatement.Status.QUEUED
            item.queued_at = timezone.now()
            item.save(update_fields=["status", "queued_at", "updated_at"])
        return response.Response({
            "queued_count": len(jobs), "jobs": IntegrationJobSerializer(jobs, many=True).data,
            "errors": errors,
        }, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def review(self, request, pk=None):
        item = self.get_object()
        if item.status != CustomerStatement.Status.DRAFT:
            return response.Response({"detail": "只有草稿对账单可以复核。"}, status=status.HTTP_409_CONFLICT)
        item.status = CustomerStatement.Status.REVIEWED
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="finance.customer_statement.reviewed", entity_type="CustomerStatement",
            entity_id=str(item.id), after={"status": item.status},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"], url_path="prepare-email")
    def prepare_email(self, request, pk=None):
        item = self.get_object()
        if item.status != CustomerStatement.Status.REVIEWED:
            return response.Response({"detail": "只有已复核对账单可以进入邮件队列。"}, status=status.HTTP_409_CONFLICT)
        if not item.customer.email:
            return response.Response({"detail": "客户未维护邮箱。"}, status=status.HTTP_409_CONFLICT)
        pdf = archive_statement_document(item, CustomerStatementDocument.Kind.PDF, request.user)
        xlsx = archive_statement_document(item, CustomerStatementDocument.Kind.XLSX, request.user)
        email = prepare_outbound_email(
            entity=item, user=request.user, recipient=item.customer.email,
            subject=f"Customer statement {item.number}",
            body=f"Dear {item.customer.name},\n\nPlease find attached customer statement {item.number}.\n",
            document_number=item.number, operation="send_customer_statement",
            attachments=[
                {"archive_type": "customer_statement_document", "archive_id": pdf.pk, "label": pdf.filename, "sha256": pdf.sha256},
                {"archive_type": "customer_statement_document", "archive_id": xlsx.pk, "label": xlsx.filename, "sha256": xlsx.sha256},
            ],
        )
        item.status = CustomerStatement.Status.QUEUED
        item.queued_at = timezone.now()
        item.save(update_fields=["status", "queued_at", "updated_at"])
        return response.Response(IntegrationJobSerializer(email.integration_job).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def dispute(self, request, pk=None):
        item = self.get_object()
        if item.status not in [CustomerStatement.Status.REVIEWED, CustomerStatement.Status.QUEUED, CustomerStatement.Status.SENT]:
            return response.Response({"detail": "当前状态不能登记争议。"}, status=status.HTTP_409_CONFLICT)
        item.status = CustomerStatement.Status.DISPUTED
        item.dispute_note = str(request.data.get("note") or "").strip()
        if not item.dispute_note:
            return response.Response({"note": ["争议说明不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        item.save(update_fields=["status", "dispute_note", "updated_at"])
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def confirm(self, request, pk=None):
        item = CustomerStatement.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status not in [CustomerStatement.Status.SENT, CustomerStatement.Status.DISPUTED]:
            return response.Response(
                {"detail": "只有已发送或有争议的对账单可以登记客户确认。"},
                status=status.HTTP_409_CONFLICT,
            )
        reference = str(request.data.get("reference") or "").strip()
        note = str(request.data.get("note") or "").strip()
        if not reference and not note:
            return response.Response(
                {"detail": "客户确认凭证号或确认备注至少填写一项。"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        before = {"status": item.status, "dispute_note": item.dispute_note}
        item.status = CustomerStatement.Status.CONFIRMED
        item.confirmed_by = request.user
        item.confirmed_at = timezone.now()
        item.confirmation_reference = reference
        item.confirmation_note = note
        item.save(update_fields=[
            "status", "confirmed_by", "confirmed_at", "confirmation_reference",
            "confirmation_note", "updated_at",
        ])
        AuditEvent.objects.create(
            actor=request.user, action="finance.customer_statement.confirmed",
            entity_type="CustomerStatement", entity_id=str(item.pk), before=before,
            after={"status": item.status, "reference": reference, "note": note},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    def void(self, request, pk=None):
        item = self.get_object()
        if item.status in [CustomerStatement.Status.SENT, CustomerStatement.Status.CONFIRMED]:
            return response.Response({"detail": "已发送或客户已确认版本不能直接作废；请新建更正版本并保留原记录。"}, status=status.HTTP_409_CONFLICT)
        if item.status == CustomerStatement.Status.VOID:
            return response.Response({"detail": "该版本已作废。"}, status=status.HTTP_409_CONFLICT)
        item.status = CustomerStatement.Status.VOID
        item.voided_at = timezone.now()
        item.save(update_fields=["status", "voided_at", "updated_at"])
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        archive = archive_statement_document(
            self.get_object(), CustomerStatementDocument.Kind.PDF, request.user
        )
        result = HttpResponse(bytes(archive.content), content_type=archive.content_type)
        result["Content-Disposition"] = f'attachment; filename="{archive.filename}"'
        return result

    @decorators.action(detail=True, methods=["get"], url_path="download-xlsx")
    def download_xlsx(self, request, pk=None):
        archive = archive_statement_document(
            self.get_object(), CustomerStatementDocument.Kind.XLSX, request.user
        )
        result = HttpResponse(bytes(archive.content), content_type=archive.content_type)
        result["Content-Disposition"] = f'attachment; filename="{archive.filename}"'
        return result

    def destroy(self, request, *args, **kwargs):
        return response.Response({"detail": "对账单版本不可删除，只能作废。"}, status=status.HTTP_409_CONFLICT)


class FixedAssetCategoryViewSet(viewsets.ModelViewSet):
    queryset = FixedAssetCategory.objects.all()
    serializer_class = FixedAssetCategorySerializer
    search_fields = ["code", "name"]

    def destroy(self, request, *args, **kwargs):
        item = self.get_object()
        if item.assets.exists():
            return response.Response({"detail": "已有资产引用该分类，不能删除。"}, status=status.HTTP_409_CONFLICT)
        return super().destroy(request, *args, **kwargs)


class FixedAssetDepartmentViewSet(viewsets.ModelViewSet):
    queryset = FixedAssetDepartment.objects.all()
    serializer_class = FixedAssetDepartmentSerializer
    search_fields = ["code", "name"]

    def destroy(self, request, *args, **kwargs):
        if self.get_object().assets.exists():
            return response.Response({"detail": "已有资产引用该部门，不能删除。"}, status=status.HTTP_409_CONFLICT)
        return super().destroy(request, *args, **kwargs)


class FixedAssetLocationViewSet(viewsets.ModelViewSet):
    queryset = FixedAssetLocation.objects.all()
    serializer_class = FixedAssetLocationSerializer
    search_fields = ["code", "name", "address"]

    def destroy(self, request, *args, **kwargs):
        if self.get_object().assets.exists():
            return response.Response({"detail": "已有资产引用该位置，不能删除。"}, status=status.HTTP_409_CONFLICT)
        return super().destroy(request, *args, **kwargs)


class FixedAssetViewSet(viewsets.ModelViewSet):
    queryset = FixedAsset.objects.select_related(
        "asset_category", "department_master", "location_master", "supplier",
        "supplier_invoice", "custodian_user", "disposed_by"
    ).prefetch_related("depreciations", "events").order_by("code", "id")
    serializer_class = FixedAssetSerializer
    search_fields = ["code", "name", "category", "department", "custodian"]
    ordering_fields = ["acquisition_date", "original_value", "status", "code"]

    def perform_create(self, serializer):
        item = serializer.save(created_by=self.request.user)
        FixedAssetEvent.objects.create(
            asset=item, event_type=FixedAssetEvent.EventType.ACQUISITION,
            event_date=item.acquisition_date, to_department=item.department,
            to_location=item.location, to_custodian=item.custodian, amount=item.original_value,
            created_by=self.request.user,
        )
        AuditEvent.objects.create(
            actor=self.request.user, action="fixed_asset.create", entity_type="FixedAsset",
            entity_id=str(item.pk), after={"code": item.code, "original_value": str(item.original_value)},
        )

    def perform_update(self, serializer):
        before = self.get_serializer(self.get_object()).data
        item = serializer.save()
        after = self.get_serializer(item).data
        AuditEvent.objects.create(
            actor=self.request.user, action="fixed_asset.update", entity_type="FixedAsset",
            entity_id=str(item.pk), before=before, after=after,
        )

    def destroy(self, request, *args, **kwargs):
        return response.Response(
            {"detail": "固定资产不能删除，请通过处置流程关闭。"}, status=status.HTTP_405_METHOD_NOT_ALLOWED
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def approve(self, request, pk=None):
        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.DRAFT:
            return response.Response({"detail": "只有待审核资产可以批准。"}, status=status.HTTP_409_CONFLICT)
        if asset.created_by_id == request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "固定资产制单人不能审核本人创建的资产。"}, status=status.HTTP_403_FORBIDDEN)
        if AccountingPeriod.objects.filter(
            start_date__lte=asset.acquisition_date, end_date__gte=asset.acquisition_date, is_locked=True
        ).exists():
            return response.Response({"detail": "购置日期所属会计期间已锁定。"}, status=status.HTTP_409_CONFLICT)
        asset.approval_status = FixedAsset.ApprovalStatus.APPROVED
        asset.approved_by = request.user
        asset.approved_at = timezone.now()
        asset.approval_note = str(request.data.get("note", "")).strip()
        asset.save(update_fields=["approval_status", "approved_by", "approved_at", "approval_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.approve", entity_type="FixedAsset",
            entity_id=str(asset.pk), after={"status": asset.approval_status, "note": asset.approval_note},
        )
        return response.Response(self.get_serializer(asset).data)


    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reject(self, request, pk=None):
        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.DRAFT:
            return response.Response({"detail": "只有待审核资产可以驳回。"}, status=status.HTTP_409_CONFLICT)
        if asset.created_by_id == request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "固定资产制单人不能审核本人创建的资产。"}, status=status.HTTP_403_FORBIDDEN)
        note = str(request.data.get("note", "")).strip()
        if not note:
            return response.Response({"note": ["驳回原因不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        asset.approval_status = FixedAsset.ApprovalStatus.REJECTED
        asset.approved_by = request.user
        asset.approved_at = timezone.now()
        asset.approval_note = note
        asset.save(update_fields=["approval_status", "approved_by", "approved_at", "approval_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.reject", entity_type="FixedAsset",
            entity_id=str(asset.pk), after={"status": asset.approval_status, "note": note},
        )
        return response.Response(self.get_serializer(asset).data)

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        rows = self.get_queryset()
        totals = rows.aggregate(
            original=Sum("original_value"), accumulated=Sum("accumulated_depreciation"),
            impairment=Sum("accumulated_impairment"),
        )
        original = totals["original"] or Decimal("0")
        accumulated = totals["accumulated"] or Decimal("0")
        impairment = totals["impairment"] or Decimal("0")
        return response.Response({
            "asset_count": rows.count(), "active_count": rows.filter(status=FixedAsset.Status.ACTIVE).count(),
            "idle_count": rows.filter(status=FixedAsset.Status.IDLE).count(),
            "disposed_count": rows.filter(status=FixedAsset.Status.DISPOSED).count(),
            "original_value": original, "accumulated_depreciation": accumulated,
            "accumulated_impairment": impairment, "net_book_value": original - accumulated - impairment,
        })

    @decorators.action(detail=True, methods=["post"], url_path="post-acquisition")
    @transaction.atomic
    def post_acquisition(self, request, pk=None):
        from .accounting import post_asset_acquisition

        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED:
            return response.Response({"detail": "资产尚未审核，不能购置过账。"}, status=status.HTTP_409_CONFLICT)
        if asset.approved_by_id == request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "固定资产审核人不能执行同一资产的购置过账。"}, status=status.HTTP_403_FORBIDDEN)
        try:
            journal = post_asset_acquisition(asset, request.user)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        asset.acquisition_posted_by = request.user
        asset.acquisition_posted_at = timezone.now()
        asset.save(update_fields=["acquisition_posted_by", "acquisition_posted_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.acquisition.post", entity_type="FixedAsset",
            entity_id=str(asset.pk), after={"journal": journal.number, "amount": str(asset.original_value)},
        )
        return response.Response({"journal": journal.number, "asset": self.get_serializer(asset).data})

    @decorators.action(detail=True, methods=["post"], url_path="generate-depreciation")
    @transaction.atomic
    def generate_depreciation(self, request, pk=None):
        from .fixed_asset_depreciation import generate_asset_depreciation

        asset = self.get_object()
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED:
            return response.Response({"detail": "资产尚未审核，不能生成折旧。"}, status=status.HTTP_409_CONFLICT)
        if asset.status == FixedAsset.Status.DISPOSED:
            return response.Response({"detail": "已处置资产不能继续生成折旧。"}, status=409)
        raw_through = request.data.get("through_date")
        through = date.fromisoformat(raw_through) if raw_through else timezone.localdate()
        created = generate_asset_depreciation(asset, through)
        return response.Response({"created": created, "count": len(created)})

    @decorators.action(detail=True, methods=["post"], url_path="post-depreciation")
    @transaction.atomic
    def post_depreciation(self, request, pk=None):
        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED:
            return response.Response({"detail": "资产尚未审核，不能过账折旧。"}, status=status.HTTP_409_CONFLICT)
        row = FixedAssetDepreciation.objects.select_for_update().filter(
            pk=request.data.get("depreciation_id"), asset=asset
        ).first()
        if not row:
            return response.Response({"detail": "折旧记录不存在。"}, status=404)
        if row.status != FixedAssetDepreciation.Status.DRAFT:
            return response.Response({"detail": "只有草稿折旧可以过账。"}, status=409)
        if AccountingPeriod.objects.filter(start_date__lte=row.period_date, end_date__gte=row.period_date, is_locked=True).exists():
            return response.Response({"detail": "折旧期间已锁定。"}, status=409)
        remaining = asset.original_value - asset.residual_value - asset.accumulated_depreciation
        amount = min(row.amount, max(remaining, Decimal("0")))
        if amount <= 0:
            return response.Response({"detail": "资产已折旧完毕。"}, status=409)
        row.amount = amount
        row.status = FixedAssetDepreciation.Status.POSTED
        row.posted_at = timezone.now(); row.posted_by = request.user
        row.save(update_fields=["amount", "status", "posted_at", "posted_by", "updated_at"])
        from .accounting import post_asset_depreciation
        try:
            journal = post_asset_depreciation(row, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        asset.accumulated_depreciation += amount
        asset.save(update_fields=["accumulated_depreciation", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.depreciation.post", entity_type="FixedAssetDepreciation",
            entity_id=str(row.pk), after={
                "asset": asset.code, "period": str(row.period_date), "amount": str(amount), "journal": journal.number,
            },
        )
        return response.Response(self.get_serializer(asset).data)

    @decorators.action(detail=True, methods=["post"], url_path="reverse-depreciation")
    @transaction.atomic
    def reverse_depreciation(self, request, pk=None):
        from .accounting import reverse_source_journal

        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        row = FixedAssetDepreciation.objects.select_for_update().filter(
            pk=request.data.get("depreciation_id"), asset=asset
        ).first()
        if not row or row.status != FixedAssetDepreciation.Status.POSTED:
            return response.Response({"detail": "只有已过账折旧可以冲销。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        try:
            journal = reverse_source_journal("FixedAssetDepreciation", row.pk, request.user, reason)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        row.status = FixedAssetDepreciation.Status.REVERSED
        row.reversed_at = timezone.now(); row.reversed_by = request.user; row.note = reason
        row.save(update_fields=["status", "reversed_at", "reversed_by", "note", "updated_at"])
        asset.accumulated_depreciation -= row.amount
        asset.save(update_fields=["accumulated_depreciation", "updated_at"])
        return response.Response({"journal": journal.number, "asset": self.get_serializer(asset).data})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def event(self, request, pk=None):
        asset = self.get_object()
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED:
            return response.Response({"detail": "资产尚未审核，不能登记正式事件。"}, status=status.HTTP_409_CONFLICT)
        payload = {**request.data, "asset": asset.pk}
        department_master_id = payload.pop("to_department_master", None)
        location_master_id = payload.pop("to_location_master", None)
        custodian_user_id = payload.pop("to_custodian_user", None)
        if department_master_id:
            department_master = FixedAssetDepartment.objects.filter(pk=department_master_id, active=True).first()
            if not department_master:
                return response.Response({"to_department_master": ["资产部门不存在或已停用。"]}, status=400)
            payload["to_department"] = department_master.name
        else:
            department_master = None
        if location_master_id:
            location_master = FixedAssetLocation.objects.filter(pk=location_master_id, active=True).first()
            if not location_master:
                return response.Response({"to_location_master": ["资产位置不存在或已停用。"]}, status=400)
            payload["to_location"] = location_master.name
        else:
            location_master = None
        custodian_user = None
        if custodian_user_id:
            from django.contrib.auth import get_user_model
            custodian_user = get_user_model().objects.filter(pk=custodian_user_id, is_active=True).first()
            if not custodian_user:
                return response.Response({"to_custodian_user": ["保管人不存在或已停用。"]}, status=400)
            payload["to_custodian"] = custodian_user.get_full_name() or custodian_user.get_username()
        serializer = FixedAssetEventSerializer(data=payload, context={"request": request})
        serializer.is_valid(raise_exception=True)
        row = serializer.save(created_by=request.user)
        if row.event_type in {FixedAssetEvent.EventType.ASSIGNMENT, FixedAssetEvent.EventType.RETURN, FixedAssetEvent.EventType.TRANSFER}:
            if department_master:
                asset.department_master = department_master
            if location_master:
                asset.location_master = location_master
            if row.event_type == FixedAssetEvent.EventType.RETURN:
                asset.custodian_user = None
                asset.custodian = ""
            elif custodian_user:
                asset.custodian_user = custodian_user
            asset.save(update_fields=[
                "department_master", "department", "location_master", "location",
                "custodian_user", "custodian", "updated_at",
            ])
        if row.event_type == FixedAssetEvent.EventType.IMPAIRMENT:
            if row.amount <= 0 or row.amount > asset.net_book_value - asset.residual_value:
                transaction.set_rollback(True)
                return response.Response({"amount": ["减值金额必须大于零且不能使净值低于残值。"]}, status=400)
            from .accounting import post_asset_impairment
            try:
                journal = post_asset_impairment(row, request.user)
            except ValueError as exc:
                transaction.set_rollback(True)
                return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
            asset.accumulated_impairment += row.amount
            asset.save(update_fields=["accumulated_impairment", "updated_at"])
            AuditEvent.objects.create(
                actor=request.user, action="fixed_asset.impairment.post", entity_type="FixedAssetEvent",
                entity_id=str(row.pk), after={"amount": str(row.amount), "journal": journal.number},
            )
        return response.Response(FixedAssetEventSerializer(row).data, status=201)

    @decorators.action(detail=True, methods=["post"], url_path="value-adjustment")
    @transaction.atomic
    def value_adjustment(self, request, pk=None):
        from .accounting import post_asset_value_adjustment

        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED or asset.status == FixedAsset.Status.DISPOSED:
            return response.Response({"detail": "只有已审核且未处置资产可以调整价值。"}, status=409)
        try:
            event_date = date.fromisoformat(str(request.data.get("event_date")))
            amount = Decimal(str(request.data.get("amount")))
        except (TypeError, ValueError):
            return response.Response({"detail": "必须填写有效的调整日期和金额。"}, status=400)
        reason = str(request.data.get("reason", "")).strip()
        if not reason or amount == 0:
            return response.Response({"detail": "调整原因不能为空且金额不能为零。"}, status=400)
        if AccountingPeriod.objects.filter(
            start_date__lte=event_date, end_date__gte=event_date, is_locked=True
        ).exists():
            return response.Response({"detail": "调整日期所属会计期间已锁定。"}, status=409)
        new_original = asset.original_value + amount
        floor = asset.residual_value + asset.accumulated_depreciation + asset.accumulated_impairment
        if new_original < floor:
            return response.Response({"detail": "调减后原值不能低于残值、累计折旧和累计减值之和。"}, status=400)
        event = FixedAssetEvent.objects.create(
            asset=asset, event_type=FixedAssetEvent.EventType.VALUE_ADJUSTMENT,
            event_date=event_date, amount=amount, reason=reason,
            metadata={"before_original_value": str(asset.original_value), "after_original_value": str(new_original)},
            created_by=request.user,
        )
        try:
            journal = post_asset_value_adjustment(event, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=409)
        asset.original_value = new_original
        asset.save(update_fields=["original_value", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.value_adjustment", entity_type="FixedAsset",
            entity_id=str(asset.pk), after={"amount": str(amount), "journal": journal.number, "reason": reason},
        )
        return response.Response(self.get_serializer(asset).data)

    @decorators.action(detail=True, methods=["post"], url_path="partial-disposal")
    @transaction.atomic
    def partial_disposal(self, request, pk=None):
        from .accounting import post_asset_partial_disposal

        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED or asset.status == FixedAsset.Status.DISPOSED:
            return response.Response({"detail": "只有已审核且未处置资产可以部分报废。"}, status=409)
        try:
            event_date = date.fromisoformat(str(request.data.get("event_date")))
            portion = Decimal(str(request.data.get("original_value_portion")))
            proceeds = Decimal(str(request.data.get("proceeds", 0)))
            cost = Decimal(str(request.data.get("cost", 0)))
        except (TypeError, ValueError):
            return response.Response({"detail": "日期、原值份额、收入或费用格式无效。"}, status=400)
        reason = str(request.data.get("reason", "")).strip()
        if not reason or portion <= 0 or portion >= asset.original_value or proceeds < 0 or cost < 0:
            return response.Response({"detail": "部分报废须填写原因，原值份额必须大于零且小于资产原值。"}, status=400)
        if AccountingPeriod.objects.filter(
            start_date__lte=event_date, end_date__gte=event_date, is_locked=True
        ).exists():
            return response.Response({"detail": "报废日期所属会计期间已锁定。"}, status=409)
        ratio = portion / asset.original_value
        depreciation = (asset.accumulated_depreciation * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        impairment = (asset.accumulated_impairment * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        residual = (asset.residual_value * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        event = FixedAssetEvent.objects.create(
            asset=asset, event_type=FixedAssetEvent.EventType.PARTIAL_DISPOSAL,
            event_date=event_date, amount=portion, reason=reason, created_by=request.user,
            metadata={
                "original_value_portion": str(portion),
                "accumulated_depreciation_portion": str(depreciation),
                "accumulated_impairment_portion": str(impairment),
                "residual_value_portion": str(residual), "proceeds": str(proceeds), "cost": str(cost),
            },
        )
        try:
            journal = post_asset_partial_disposal(event, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=409)
        asset.original_value -= portion
        asset.accumulated_depreciation -= depreciation
        asset.accumulated_impairment -= impairment
        asset.residual_value -= residual
        asset.save(update_fields=[
            "original_value", "accumulated_depreciation", "accumulated_impairment", "residual_value", "updated_at"
        ])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.partial_disposal", entity_type="FixedAsset",
            entity_id=str(asset.pk), after={"portion": str(portion), "journal": journal.number, "reason": reason},
        )
        return response.Response(self.get_serializer(asset).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def split(self, request, pk=None):
        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED or asset.status == FixedAsset.Status.DISPOSED:
            return response.Response({"detail": "只有已审核且未处置资产可以拆分。"}, status=409)
        if asset.depreciations.filter(status=FixedAssetDepreciation.Status.DRAFT).exists():
            return response.Response({"detail": "请先处理未过账折旧计划再拆分资产。"}, status=409)
        try:
            event_date = date.fromisoformat(str(request.data.get("event_date")))
            portion = Decimal(str(request.data.get("original_value_portion")))
        except (TypeError, ValueError):
            return response.Response({"detail": "必须填写有效的拆分日期和原值份额。"}, status=400)
        child_code = str(request.data.get("child_code", "")).strip()
        child_name = str(request.data.get("child_name", "")).strip() or asset.name
        reason = str(request.data.get("reason", "")).strip()
        if not child_code or not reason or portion <= 0 or portion >= asset.original_value:
            return response.Response({"detail": "子资产编码、原因和有效原值份额均为必填。"}, status=400)
        if FixedAsset.objects.filter(code=child_code).exists():
            return response.Response({"child_code": ["资产编码已存在。"]}, status=400)
        if AccountingPeriod.objects.filter(
            start_date__lte=event_date, end_date__gte=event_date, is_locked=True
        ).exists():
            return response.Response({"detail": "拆分日期所属会计期间已锁定。"}, status=409)
        ratio = portion / asset.original_value
        original_currency_portion = (
            (asset.original_currency_value or asset.original_value) * ratio
        ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        depreciation = (asset.accumulated_depreciation * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        impairment = (asset.accumulated_impairment * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        residual = (asset.residual_value * ratio).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        child = FixedAsset.objects.create(
            code=child_code, name=child_name, asset_category=asset.asset_category,
            acquisition_date=asset.acquisition_date, depreciation_start_date=asset.depreciation_start_date,
            depreciation_method=asset.depreciation_method, currency=asset.currency,
            original_currency_value=original_currency_portion, exchange_rate_to_eur=asset.exchange_rate_to_eur,
            original_value=portion, residual_value=residual, useful_life_months=asset.useful_life_months,
            accumulated_depreciation=depreciation, accumulated_impairment=impairment,
            department=asset.department, department_master=asset.department_master,
            custodian=asset.custodian, custodian_user=asset.custodian_user,
            location=asset.location, location_master=asset.location_master, supplier=asset.supplier,
            serial_number=str(request.data.get("serial_number", "")).strip(), status=asset.status,
            approval_status=FixedAsset.ApprovalStatus.APPROVED, approved_by=request.user,
            approved_at=timezone.now(), approval_note=f"由 {asset.code} 拆分", parent_asset=asset,
            notes=reason,
        )
        asset.original_value -= portion
        asset.original_currency_value = (asset.original_currency_value or asset.original_value) - original_currency_portion
        asset.residual_value -= residual
        asset.accumulated_depreciation -= depreciation
        asset.accumulated_impairment -= impairment
        asset.save(update_fields=[
            "original_value", "original_currency_value", "residual_value", "accumulated_depreciation",
            "accumulated_impairment", "updated_at"
        ])
        metadata = {"child_id": child.pk, "child_code": child.code, "original_value_portion": str(portion)}
        FixedAssetEvent.objects.create(
            asset=asset, event_type=FixedAssetEvent.EventType.SPLIT, event_date=event_date,
            amount=portion, reason=reason, metadata=metadata, created_by=request.user,
        )
        FixedAssetEvent.objects.create(
            asset=child, event_type=FixedAssetEvent.EventType.SPLIT, event_date=event_date,
            amount=portion, reason=f"由 {asset.code} 拆分：{reason}",
            metadata={"parent_id": asset.pk, "parent_code": asset.code}, created_by=request.user,
        )
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.split", entity_type="FixedAsset",
            entity_id=str(asset.pk), after=metadata,
        )
        return response.Response({"parent": self.get_serializer(asset).data, "child": self.get_serializer(child).data}, status=201)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def merge(self, request, pk=None):
        source = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        target_id = request.data.get("target_asset")
        target = FixedAsset.objects.select_for_update().filter(pk=target_id).first()
        if not target or target.pk == source.pk:
            return response.Response({"target_asset": ["必须选择另一项有效目标资产。"]}, status=400)
        if any(item.status == FixedAsset.Status.DISPOSED for item in (source, target)):
            return response.Response({"detail": "已处置资产不能参与合并。"}, status=409)
        if any(item.approval_status != FixedAsset.ApprovalStatus.APPROVED for item in (source, target)):
            return response.Response({"detail": "只有已审核资产可以合并。"}, status=409)
        if source.currency != target.currency:
            return response.Response({"detail": "不同原币资产不能直接合并。"}, status=400)
        if source.depreciations.filter(status=FixedAssetDepreciation.Status.DRAFT).exists():
            return response.Response({"detail": "请先处理来源资产未过账折旧计划。"}, status=409)
        try:
            event_date = date.fromisoformat(str(request.data.get("event_date")))
        except (TypeError, ValueError):
            return response.Response({"detail": "合并日期无效。"}, status=400)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"reason": ["合并原因不能为空。"]}, status=400)
        if AccountingPeriod.objects.filter(
            start_date__lte=event_date, end_date__gte=event_date, is_locked=True
        ).exists():
            return response.Response({"detail": "合并日期所属会计期间已锁定。"}, status=409)
        transferred = {
            "source_id": source.pk, "source_code": source.code, "target_id": target.pk,
            "target_code": target.code, "original_value": str(source.original_value),
        }
        target.original_value += source.original_value
        target.original_currency_value = (target.original_currency_value or Decimal("0")) + (source.original_currency_value or Decimal("0"))
        target.residual_value += source.residual_value
        target.accumulated_depreciation += source.accumulated_depreciation
        target.accumulated_impairment += source.accumulated_impairment
        target.save(update_fields=[
            "original_value", "original_currency_value", "residual_value", "accumulated_depreciation",
            "accumulated_impairment", "updated_at"
        ])
        source.original_value = Decimal("0")
        source.original_currency_value = Decimal("0")
        source.residual_value = Decimal("0")
        source.accumulated_depreciation = Decimal("0")
        source.accumulated_impairment = Decimal("0")
        source.status = FixedAsset.Status.DISPOSED
        source.disposal_date = event_date
        source.disposal_reason = f"合并至 {target.code}：{reason}"
        source.disposed_by = request.user
        source.merged_into = target
        source.save()
        for item, metadata in ((source, transferred), (target, transferred)):
            FixedAssetEvent.objects.create(
                asset=item, event_type=FixedAssetEvent.EventType.MERGE, event_date=event_date,
                amount=Decimal(transferred["original_value"]), reason=reason,
                metadata=metadata, created_by=request.user,
            )
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.merge", entity_type="FixedAsset",
            entity_id=str(source.pk), after=transferred,
        )
        return response.Response({"source": self.get_serializer(source).data, "target": self.get_serializer(target).data})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def dispose(self, request, pk=None):
        asset = FixedAsset.objects.select_for_update().get(pk=self.get_object().pk)
        if asset.approval_status != FixedAsset.ApprovalStatus.APPROVED:
            return response.Response({"detail": "资产尚未审核，不能处置。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser and request.user.id in {
            asset.created_by_id, asset.approved_by_id, asset.acquisition_posted_by_id,
        }:
            return response.Response(
                {"detail": "固定资产制单、审核或购置过账参与人不能执行同一资产的处置。"},
                status=status.HTTP_403_FORBIDDEN,
            )
        if asset.status == FixedAsset.Status.DISPOSED:
            return response.Response({"detail": "资产已经处置。"}, status=409)
        disposal_date = date.fromisoformat(str(request.data.get("disposal_date")))
        if AccountingPeriod.objects.filter(start_date__lte=disposal_date, end_date__gte=disposal_date, is_locked=True).exists():
            return response.Response({"detail": "处置日期所属会计期间已锁定。"}, status=409)
        asset.status = FixedAsset.Status.DISPOSED
        asset.disposal_date = disposal_date
        asset.disposal_reason = str(request.data.get("reason", "")).strip()
        asset.disposal_proceeds = Decimal(str(request.data.get("proceeds", "0")))
        asset.disposal_cost = Decimal(str(request.data.get("cost", "0")))
        asset.disposed_by = request.user
        asset.save()
        FixedAssetEvent.objects.create(
            asset=asset, event_type=FixedAssetEvent.EventType.DISPOSAL, event_date=disposal_date,
            amount=asset.disposal_proceeds, reason=asset.disposal_reason, created_by=request.user,
        )
        from .accounting import post_asset_disposal
        try:
            journal = post_asset_disposal(asset, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset.dispose", entity_type="FixedAsset", entity_id=str(asset.pk),
            after={"date": str(disposal_date), "proceeds": str(asset.disposal_proceeds),
                   "cost": str(asset.disposal_cost), "gain_loss": str(asset.disposal_gain_loss),
                   "journal": journal.number},
        )
        return response.Response(self.get_serializer(asset).data)


class CommissionSettlementViewSet(viewsets.ModelViewSet):
    queryset = CommissionSettlement.objects.select_related(
        "salesperson", "approved_by", "paid_by", "reversed_by", "payment_request", "carry_forward_from"
    ).prefetch_related(
        "lines__payment_allocation__receipt", "lines__invoice_line__invoice__customer",
        "lines__invoice_line__invoice__order", "lines__invoice_line__product"
    )
    serializer_class = CommissionSettlementSerializer

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        """Serialize period validation per salesperson to prevent concurrent overlap."""
        salesperson_id = request.data.get("salesperson")
        try:
            salesperson_id = int(salesperson_id)
        except (TypeError, ValueError):
            salesperson_id = None
        if salesperson_id is not None:
            # On databases with row-level locking, simultaneous settlement creates for
            # the same salesperson wait here before the serializer checks overlap.
            get_user_model().objects.select_for_update().filter(pk=salesperson_id).exists()

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        headers = self.get_success_headers(serializer.data)
        return response.Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)

    @decorators.action(detail=False, methods=["get"])
    def analysis(self, request):
        lines = CommissionSettlementLine.objects.exclude(
            settlement__status=CommissionSettlement.Status.REVERSED
        ).select_related(
            "settlement__salesperson", "invoice_line__invoice__customer",
            "invoice_line__invoice__order", "invoice_line__product",
        )
        start = request.query_params.get("start")
        end = request.query_params.get("end")
        if start:
            lines = lines.filter(settlement__period_end__gte=start)
        if end:
            lines = lines.filter(settlement__period_start__lte=end)

        def grouped(key_fn, label_fn):
            buckets = {}
            for line in lines:
                base_key = key_fn(line)
                currency = line.settlement.currency
                key = (base_key, currency)
                row = buckets.setdefault(key, {
                    "key": f"{base_key}:{currency}", "label": label_fn(line), "currency": currency,
                    "sales_amount": Decimal("0"),
                    "commission_amount": Decimal("0"), "line_count": 0,
                })
                row["sales_amount"] += line.sales_amount
                row["commission_amount"] += line.commission_amount
                row["line_count"] += 1
            return [
                {**row, "sales_amount": str(row["sales_amount"]), "commission_amount": str(row["commission_amount"])}
                for row in sorted(buckets.values(), key=lambda item: item["commission_amount"], reverse=True)
            ]

        source_lines = lines.exclude(invoice_line__isnull=True)
        return response.Response({
            "by_salesperson": grouped(
                lambda line: line.settlement.salesperson_id,
                lambda line: line.settlement.salesperson.get_username(),
            ),
            "by_customer": self._group_commission_lines(
                source_lines,
                lambda line: line.invoice_line.invoice.customer_id,
                lambda line: line.invoice_line.invoice.customer.name,
            ),
            "by_product": self._group_commission_lines(
                source_lines,
                lambda line: line.invoice_line.product_id,
                lambda line: f"{line.invoice_line.product.sku} · {line.invoice_line.product.name_zh}",
            ),
            "by_order": self._group_commission_lines(
                source_lines,
                lambda line: line.invoice_line.invoice.order_id,
                lambda line: line.invoice_line.invoice.order.number,
            ),
        })

    @staticmethod
    def _group_commission_lines(lines, key_fn, label_fn):
        buckets = {}
        for line in lines:
            base_key = key_fn(line)
            currency = line.settlement.currency
            key = (base_key, currency)
            row = buckets.setdefault(key, {
                "key": f"{base_key}:{currency}", "label": label_fn(line), "currency": currency,
                "sales_amount": Decimal("0"), "commission_amount": Decimal("0"), "line_count": 0,
            })
            row["sales_amount"] += line.sales_amount
            row["commission_amount"] += line.commission_amount
            row["line_count"] += 1
        return [
            {**row, "sales_amount": str(row["sales_amount"]), "commission_amount": str(row["commission_amount"])}
            for row in sorted(buckets.values(), key=lambda item: item["commission_amount"], reverse=True)
        ]

    @decorators.action(detail=True, methods=["post"])
    def calculate(self, request, pk=None):
        try:
            item = calculate_commission_settlement(self.get_object(), request.user)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(item).data)
    @decorators.action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        try:
            item = approve_commission_settlement(self.get_object(), request.user)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"], url_path="create-payment-request")
    @transaction.atomic
    def create_payment_request(self, request, pk=None):
        item = CommissionSettlement.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != CommissionSettlement.Status.APPROVED:
            return response.Response({"detail": "只有已审核佣金结算可以发起付款申请。"}, status=status.HTTP_409_CONFLICT)
        if item.commission_amount <= 0:
            return response.Response(
                {"detail": "零额或负额为待追回佣金，只能结转抵扣，不能发起付款申请。"},
                status=status.HTTP_409_CONFLICT,
            )
        existing = PaymentRequest.objects.filter(commission_settlement=item).first()
        if existing:
            return response.Response(PaymentRequestSerializer(existing).data, status=status.HTTP_200_OK)
        payment_request = PaymentRequest.objects.create(
            number=f"PR-{item.number}", commission_settlement=item,
            requested_amount=item.commission_amount, requested_date=timezone.localdate(),
            planned_payment_date=request.data.get("planned_payment_date") or None,
            reason=str(request.data.get("reason", "销售佣金结算")).strip(), requested_by=request.user,
        )
        AuditEvent.objects.create(
            actor=request.user, action="commission_settlement.payment_request_created",
            entity_type="CommissionSettlement", entity_id=str(item.pk),
            after={"payment_request": payment_request.number, "amount": str(payment_request.requested_amount)},
        )
        return response.Response(PaymentRequestSerializer(payment_request).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def pay(self, request, pk=None):
        try:
            item = pay_commission_settlement(
                self.get_object(), request.user,
                reference=request.data.get("payment_reference", ""),
                payment_account=request.data.get("payment_account", ""),
                actual_amount=request.data.get("actual_payment_amount"),
                payment_rate=request.data.get("payment_exchange_rate_to_eur"),
            )
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    def reverse(self, request, pk=None):
        try:
            item = reverse_commission_settlement(
                self.get_object(), request.user, request.data.get("reason", "")
            )
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(item).data)


class CommissionRecalculationTaskViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = CommissionRecalculationTask.objects.select_related(
        "source_settlement", "result_settlement", "salesperson", "created_by", "completed_by"
    )
    serializer_class = CommissionRecalculationTaskSerializer

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def complete(self, request, pk=None):
        task = CommissionRecalculationTask.objects.select_for_update().get(pk=self.get_object().pk)
        if task.status != CommissionRecalculationTask.Status.PENDING:
            return response.Response({"detail": "只有待重算任务可以完成。"}, status=status.HTTP_409_CONFLICT)
        try:
            result = CommissionSettlement.objects.get(pk=request.data.get("result_settlement"))
        except (CommissionSettlement.DoesNotExist, TypeError, ValueError):
            return response.Response({"detail": "必须选择有效的重算结算单。"}, status=status.HTTP_400_BAD_REQUEST)
        if result.pk == task.source_settlement_id or result.status == CommissionSettlement.Status.REVERSED:
            return response.Response({"detail": "重算结果必须是另一张有效结算单。"}, status=status.HTTP_409_CONFLICT)
        if result.salesperson_id != task.salesperson_id or result.currency != task.currency:
            return response.Response({"detail": "重算结果的业务员和币种必须与任务一致。"}, status=status.HTTP_409_CONFLICT)
        task.status = CommissionRecalculationTask.Status.COMPLETED
        task.result_settlement = result
        task.completed_by = request.user
        task.completed_at = timezone.now()
        task.save(update_fields=["status", "result_settlement", "completed_by", "completed_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="commission_recalculation.completed",
            entity_type="CommissionRecalculationTask", entity_id=str(task.pk),
            after={"result_settlement": result.number},
        )
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        task = CommissionRecalculationTask.objects.select_for_update().get(pk=self.get_object().pk)
        if task.status != CommissionRecalculationTask.Status.PENDING:
            return response.Response({"detail": "只有待重算任务可以取消。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"detail": "取消原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        task.status = CommissionRecalculationTask.Status.CANCELLED
        task.cancellation_reason = reason
        task.completed_by = request.user
        task.completed_at = timezone.now()
        task.save(update_fields=[
            "status", "cancellation_reason", "completed_by", "completed_at", "updated_at",
        ])
        AuditEvent.objects.create(
            actor=request.user, action="commission_recalculation.cancelled",
            entity_type="CommissionRecalculationTask", entity_id=str(task.pk),
            after={"reason": reason},
        )
        return response.Response(self.get_serializer(task).data)
