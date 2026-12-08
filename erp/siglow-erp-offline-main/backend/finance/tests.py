from decimal import Decimal
from datetime import date
from pathlib import Path
import tempfile
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.permissions import ADMIN_OFFICE, FINANCE
from accounts.services import ensure_erp_roles
from catalog.models import Customer, Product, Supplier
from core.models import AccountingPeriod, AuditEvent
from inventory.models import InventoryLocation, SalesReturn, SalesReturnLine
from integrations.models import OutboundEmail
from integrations.mailbox_connector import _attachment_content
from sales.models import (
    CreditNote, CreditNoteLine, PaymentAllocation, PaymentReceipt, PaymentRefund,
    SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine,
)

from .exchange_rates import (
    EcbDailyRates, ExchangeRateSyncError, fetch_ecb_daily_rates,
    parse_ecb_daily_xml, sync_ecb_reference_rates,
)
from .models import (
    BankStatement, BankStatementLine, CashbookEntry, ChartOfAccount, CommissionRecalculationTask, CommissionSettlement,
    CompanyBankAccount, CustomerStatement, CustomerStatementDocument, ExchangeRate, FixedAsset, FixedAssetCount, FixedAssetDepartment,
    FixedAssetDepreciation, FixedAssetLocation, JournalEntry, PaymentRequest,
    ReconciliationMatch, SupplierInvoice,
)


class FinanceModelTests(TestCase):
    def test_exchange_rate_can_be_recorded(self):
        rate = ExchangeRate.objects.create(rate_date="2026-10-10", source_currency="USD", rate="0.860000")
        self.assertEqual(rate.target_currency, "EUR")

    def test_ecb_xml_is_inverted_to_source_currency_per_eur(self):
        payload = b'''<?xml version="1.0" encoding="UTF-8"?>
        <Envelope><Cube><Cube time="2026-11-20">
          <Cube currency="USD" rate="1.1000"/><Cube currency="CNY" rate="8.0000"/>
        </Cube></Cube></Envelope>'''
        parsed = parse_ecb_daily_xml(payload)
        self.assertEqual(str(parsed.rate_date), "2026-11-20")
        self.assertEqual(parsed.eur_quotes["USD"], Decimal("1.1000"))

    @override_settings(ERP_OFFLINE_MODE=True)
    @patch("finance.exchange_rates.urlopen")
    def test_offline_runtime_blocks_ecb_network_before_urlopen(self, urlopen):
        with self.assertRaisesRegex(ExchangeRateSyncError, "单机离线版已关闭外部网络连接"):
            fetch_ecb_daily_rates()
        urlopen.assert_not_called()

    @patch("finance.exchange_rates.fetch_ecb_daily_rates")
    def test_ecb_sync_is_idempotent_and_does_not_overwrite_approved_rate(self, fetch):
        fetch.return_value = EcbDailyRates(
            rate_date=date(2026, 11, 20), eur_quotes={"USD": Decimal("1.1"), "CNY": Decimal("8")}
        )
        first = sync_ecb_reference_rates()
        self.assertEqual(first[0].rate, Decimal("0.909091"))
        first[0].status = ExchangeRate.Status.APPROVED
        first[0].rate = Decimal("0.900000")
        first[0].save()
        second = sync_ecb_reference_rates()
        self.assertEqual(ExchangeRate.objects.count(), 2)
        self.assertEqual(second[0].rate, Decimal("0.900000"))


class ExchangeRateApiTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("fx-admin", password="test-password")
        self.client.force_authenticate(self.user)

    def test_latest_and_approval_workflow(self):
        row = ExchangeRate.objects.create(
            rate_date="2026-11-20", source_currency="USD", target_currency="EUR",
            rate="0.909091", source="ECB",
        )
        latest = self.client.get("/api/v1/exchange-rates/latest/")
        self.assertEqual(latest.status_code, 200, latest.data)
        self.assertEqual(latest.data["results"][0]["source_currency"], "USD")
        self.assertEqual(Decimal(latest.data["results"][0]["eur_to_currency"]), Decimal("1.100000"))
        approved = self.client.post(f"/api/v1/exchange-rates/{row.pk}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        self.assertEqual(approved.data["status"], ExchangeRate.Status.APPROVED)
        self.assertEqual(approved.data["approved_by"], self.user.pk)

    @override_settings(ERP_OFFLINE_MODE=True)
    @patch("finance.views.sync_ecb_reference_rates")
    def test_offline_runtime_rejects_ecb_sync_api(self, sync_ecb):
        result = self.client.post("/api/v1/exchange-rates/sync-ecb/", {}, format="json")
        self.assertEqual(result.status_code, 409, result.data)
        self.assertIn("单机离线版已关闭外部网络连接", result.data["detail"])
        sync_ecb.assert_not_called()


class FinancePostingControlTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("finance-admin", password="test-password")
        self.client.force_authenticate(self.user)

    def test_bank_suggestion_only_posts_after_confirmation(self):
        customer = Customer.objects.create(code="BANK-C", name="Bank Customer")
        product = Product.objects.create(sku="BANK-P", name_zh="Bank product")
        invoice = SalesInvoice.objects.create(
            number="BANK-INV-1", customer=customer, invoice_date="2026-11-01",
            currency="EUR", status=SalesInvoice.Status.ISSUED,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=product, description="Item", quantity=1, unit_price=100, vat_rate=0,
        )
        statement = BankStatement.objects.create(
            reference="BANK-STMT-1", bank_name="Test Bank", account_name="Main",
            currency="EUR", period_start="2026-11-01", period_end="2026-11-30",
        )
        line = BankStatementLine.objects.create(
            statement=statement, transaction_date="2026-11-10", description="BANK-INV-1",
            counterparty=customer.name, bank_reference=invoice.number, amount=100,
        )
        suggested = self.client.post(f"/api/v1/bank-statements/{statement.pk}/auto-match/", {}, format="json")
        self.assertEqual(suggested.status_code, 200, suggested.data)
        line.refresh_from_db()
        self.assertFalse(line.matched)
        match_id = suggested.data["matched"][0]
        confirmed = self.client.post(f"/api/v1/reconciliation-matches/{match_id}/confirm/", {}, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(confirmed.data["status"], "confirmed")
        line.refresh_from_db(); invoice.refresh_from_db()
        self.assertTrue(line.matched)
        self.assertEqual(invoice.status, SalesInvoice.Status.PAID)
        self.assertTrue(CashbookEntry.objects.filter(reference_type="PaymentReceipt").exists())

    def test_bank_import_rejects_duplicate_transactions(self):
        payload = {
            "reference": "IMPORT-1", "bank_name": "Test Bank", "account_name": "Main", "currency": "EUR",
            "period_start": "2026-11-01", "period_end": "2026-11-30",
            "opening_balance": "0", "closing_balance": "10",
            "lines": [{"transaction_date": "2026-11-10", "description": "Transfer", "counterparty": "A", "bank_reference": "REF-1", "amount": "10"}],
        }
        first = self.client.post("/api/v1/bank-statements/", payload, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        payload["reference"] = "IMPORT-2"
        duplicate = self.client.post("/api/v1/bank-statements/", payload, format="json")
        self.assertEqual(duplicate.status_code, 400, duplicate.data)

    def test_cross_currency_bank_match_records_rate_fee_and_posts_balanced_journal(self):
        customer = Customer.objects.create(code="FX-C", name="FX Customer")
        product = Product.objects.create(sku="FX-P", name_zh="FX product")
        invoice = SalesInvoice.objects.create(
            number="FX-INV-1", customer=customer, invoice_date="2026-11-01",
            currency="USD", status=SalesInvoice.Status.ISSUED,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=product, description="Item", quantity=1, unit_price=100, vat_rate=0,
        )
        ExchangeRate.objects.create(
            rate_date="2026-11-01", source_currency="USD", target_currency="EUR", rate="0.900000",
            source="bank", status=ExchangeRate.Status.APPROVED, approved_by=self.user,
        )
        statement = BankStatement.objects.create(
            reference="FX-STMT-1", bank_name="Test Bank", account_name="EUR Main",
            currency="EUR", period_start="2026-11-01", period_end="2026-11-30",
        )
        line = BankStatementLine.objects.create(
            statement=statement, transaction_date="2026-11-10", description="FX receipt",
            counterparty=customer.name, bank_reference=invoice.number, amount=90,
        )
        created = self.client.post("/api/v1/reconciliation-matches/", {
            "statement_line": line.pk, "invoice": invoice.pk, "customer": customer.pk,
            "amount": "90", "invoice_amount": "100", "exchange_rate": "1.11111111",
            "fee_amount": "0", "tolerance_amount": "0", "rate_source": "Bank deal slip",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        confirmed = self.client.post(
            f"/api/v1/reconciliation-matches/{created.data['id']}/confirm/", {}, format="json"
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        receipt = PaymentReceipt.objects.get(pk=confirmed.data["receipt"])
        self.assertEqual(receipt.currency, "USD")
        self.assertEqual(receipt.amount, Decimal("100"))
        journal = JournalEntry.objects.get(source_type="PaymentReceipt", source_id=str(receipt.pk))
        self.assertEqual(journal.total_debit, journal.total_credit)
        self.assertEqual(CashbookEntry.objects.get(reference_id=str(receipt.pk)).currency, "EUR")

    def test_posted_cashbook_is_immutable_and_can_be_reversed_once(self):
        entry = CashbookEntry.objects.create(
            number="CB-IMM-1", entry_date="2026-11-21", entry_type=CashbookEntry.EntryType.RECEIPT,
            account_name="bank", amount=10, currency="EUR", posted=True, created_by=self.user,
        )
        changed = self.client.patch(f"/api/v1/cashbook-entries/{entry.pk}/", {"amount": "20"}, format="json")
        self.assertEqual(changed.status_code, 405)
        deleted = self.client.delete(f"/api/v1/cashbook-entries/{entry.pk}/")
        self.assertEqual(deleted.status_code, 405)
        reversed_entry = self.client.post(
            f"/api/v1/cashbook-entries/{entry.pk}/reverse/", {"reason": "Bank returned"}, format="json"
        )
        self.assertEqual(reversed_entry.status_code, 201, reversed_entry.data)
        duplicate = self.client.post(
            f"/api/v1/cashbook-entries/{entry.pk}/reverse/", {"reason": "Again"}, format="json"
        )
        self.assertEqual(duplicate.status_code, 409)

    def test_supplier_payment_requires_reference_and_exact_allocations(self):
        supplier = Supplier.objects.create(code="SUP-PAY", name="Supplier")
        invoice = SupplierInvoice.objects.create(
            number="SUP-INV-1", supplier=supplier, invoice_date="2026-11-01", currency="EUR",
            total_amount=100, status=SupplierInvoice.Status.APPROVED,
        )
        request = PaymentRequest.objects.create(
            number="PAY-REQ-1", supplier_invoice=invoice, requested_amount=100,
            requested_date="2026-11-20", status=PaymentRequest.Status.APPROVED,
        )
        payload = {
            "number": "SUP-PAY-1", "supplier": supplier.pk, "payment_request": request.pk,
            "payment_date": "2026-11-21", "amount": "100", "currency": "EUR", "reference": "",
            "allocations": [{"supplier_invoice": invoice.pk, "amount": "100"}],
        }
        missing = self.client.post("/api/v1/supplier-payments/", payload, format="json")
        self.assertEqual(missing.status_code, 400)
        payload["reference"] = "BANK-TRANSFER-1"
        created = self.client.post("/api/v1/supplier-payments/", payload, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        invoice.refresh_from_db(); request.refresh_from_db()
        self.assertEqual(invoice.status, SupplierInvoice.Status.PAID)
        self.assertEqual(request.status, PaymentRequest.Status.PAID)


    def test_payment_request_supports_multiple_actual_payments(self):
        supplier = Supplier.objects.create(code="SUP-PARTIAL", name="Partial Supplier")
        invoice = SupplierInvoice.objects.create(
            number="SUP-INV-PARTIAL", supplier=supplier, invoice_date="2026-11-01", currency="EUR",
            net_amount=100, vat_amount=0, total_amount=100, status=SupplierInvoice.Status.APPROVED,
        )
        request = PaymentRequest.objects.create(
            number="PAY-REQ-PARTIAL", supplier_invoice=invoice, requested_amount=100,
            requested_date="2026-11-20", status=PaymentRequest.Status.APPROVED,
        )
        for index, amount in enumerate(["40", "60"], start=1):
            created = self.client.post("/api/v1/supplier-payments/", {
                "number": f"SUP-PAY-PARTIAL-{index}", "supplier": supplier.pk,
                "payment_request": request.pk, "payment_date": "2026-11-21",
                "amount": amount, "currency": "EUR", "method": "bank",
                "reference": f"BANK-PARTIAL-{index}",
            }, format="json")
            self.assertEqual(created.status_code, 201, created.data)
            request.refresh_from_db(); invoice.refresh_from_db()
            self.assertEqual(request.status, PaymentRequest.Status.APPROVED if index == 1 else PaymentRequest.Status.PAID)
        self.assertEqual(request.payments.count(), 2)
        self.assertEqual(request.paid_amount, Decimal("100"))
        self.assertEqual(invoice.status, SupplierInvoice.Status.PAID)


class GeneralLedgerWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("ledger-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.bank = ChartOfAccount.objects.create(code="1000", name="Bank", account_type="asset")
        self.revenue = ChartOfAccount.objects.create(code="4000", name="Sales", account_type="revenue")

    def _create_entry(self):
        return self.client.post("/api/v1/journal-entries/", {
            "number": "JE-1", "entry_date": "2026-11-21", "description": "Sale", "currency": "EUR",
            "exchange_rate_to_eur": "1",
            "lines": [
                {"account": self.bank.pk, "description": "Receipt", "debit": "100", "credit": "0"},
                {"account": self.revenue.pk, "description": "Revenue", "debit": "0", "credit": "100"},
            ],
        }, format="json")

    def test_balanced_entry_posts_reports_and_reverses(self):
        created = self._create_entry()
        self.assertEqual(created.status_code, 201, created.data)
        entry_id = created.data["id"]
        posted = self.client.post(f"/api/v1/journal-entries/{entry_id}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        trial = self.client.get("/api/v1/general-ledger-reports/trial-balance/?start=2026-11-01&end=2026-11-30")
        self.assertEqual(trial.status_code, 200, trial.data)
        self.assertEqual(len(trial.data["rows"]), 2)
        profit = self.client.get("/api/v1/general-ledger-reports/profit-loss/?start=2026-11-01&end=2026-11-30")
        self.assertEqual(profit.status_code, 200, profit.data)
        self.assertEqual(Decimal(profit.data["profit"]), Decimal("100"))
        balance = self.client.get("/api/v1/general-ledger-reports/balance-sheet/?end=2026-11-30")
        self.assertEqual(balance.status_code, 200, balance.data)
        self.assertEqual(Decimal(balance.data["rows"][0]["balance"]), Decimal("100"))
        cash_flow = self.client.get("/api/v1/general-ledger-reports/cash-flow/?start=2026-11-01&end=2026-11-30")
        self.assertEqual(cash_flow.status_code, 200, cash_flow.data)
        self.assertEqual(Decimal(cash_flow.data["operating"]), Decimal("100"))
        self.assertEqual(Decimal(cash_flow.data["net_change"]), Decimal("100"))
        reversed_entry = self.client.post(
            f"/api/v1/journal-entries/{entry_id}/reverse/",
            {"reason": "Wrong date", "entry_date": "2026-11-21"}, format="json",
        )
        self.assertEqual(reversed_entry.status_code, 201, reversed_entry.data)
        self.assertEqual(JournalEntry.objects.get(pk=entry_id).status, JournalEntry.Status.REVERSED)

    def test_unbalanced_entry_and_locked_period_are_blocked(self):
        invalid = self.client.post("/api/v1/journal-entries/", {
            "number": "JE-BAD", "entry_date": "2026-11-21", "description": "Bad",
            "lines": [
                {"account": self.bank.pk, "debit": "100", "credit": "0"},
                {"account": self.revenue.pk, "debit": "0", "credit": "90"},
            ],
        }, format="json")
        self.assertEqual(invalid.status_code, 400)
        created = self._create_entry()
        AccountingPeriod.objects.create(
            name="2026-11", start_date="2026-11-01", end_date="2026-11-30", is_locked=True,
        )
        blocked = self.client.post(f"/api/v1/journal-entries/{created.data['id']}/post/", {}, format="json")
        self.assertEqual(blocked.status_code, 409)


class FixedAssetWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("asset-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.temp_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_directory.cleanup)
        self.media_settings = override_settings(MEDIA_ROOT=Path(self.temp_directory.name) / "media")
        self.media_settings.enable()
        self.addCleanup(self.media_settings.disable)

    def test_asset_validates_values_generates_and_posts_depreciation(self):
        bad = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-BAD", "name": "Bad", "acquisition_date": "2026-01-01",
            "original_value": "100", "residual_value": "120", "useful_life_months": 12,
        }, format="json")
        self.assertEqual(bad.status_code, 400)
        created = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-1", "name": "Laptop", "acquisition_date": "2026-01-01",
            "original_value": "1200", "residual_value": "0", "useful_life_months": 12,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        asset_id = created.data["id"]
        approved = self.client.post(
            f"/api/v1/fixed-assets/{asset_id}/approve/", {"note": "checked"}, format="json"
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        generated = self.client.post(
            f"/api/v1/fixed-assets/{asset_id}/generate-depreciation/",
            {"through_date": "2026-02-28"}, format="json",
        )
        self.assertEqual(generated.status_code, 200, generated.data)
        self.assertEqual(generated.data["count"], 2)
        row = FixedAssetDepreciation.objects.filter(asset_id=asset_id).order_by("period_date").first()
        posted = self.client.post(
            f"/api/v1/fixed-assets/{asset_id}/post-depreciation/",
            {"depreciation_id": row.pk}, format="json",
        )
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(Decimal(posted.data["accumulated_depreciation"]), Decimal("100.00"))

    def test_asset_maker_checker_poster_and_disposer_are_separated(self):
        maker = get_user_model().objects.create_user("asset-maker", password="test-password")
        checker = get_user_model().objects.create_user("asset-checker", password="test-password")
        poster = get_user_model().objects.create_user("asset-poster", password="test-password")
        disposer = get_user_model().objects.create_user("asset-disposer", password="test-password")
        roles = ensure_erp_roles()
        maker.groups.add(roles[ADMIN_OFFICE])
        for operator in (checker, poster, disposer):
            operator.groups.add(roles[FINANCE])

        self.client.force_authenticate(maker)
        created = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-SOD", "name": "Controlled asset", "acquisition_date": "2026-01-01",
            "original_value": "1200", "residual_value": "0", "useful_life_months": 12,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        asset_id = created.data["id"]
        self.assertEqual(created.data["created_by"], maker.pk)
        self.assertEqual(
            self.client.post(f"/api/v1/fixed-assets/{asset_id}/approve/", {}, format="json").status_code,
            403,
        )

        self.client.force_authenticate(checker)
        approved = self.client.post(f"/api/v1/fixed-assets/{asset_id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        self.assertEqual(
            self.client.post(f"/api/v1/fixed-assets/{asset_id}/post-acquisition/", {}, format="json").status_code,
            403,
        )

        self.client.force_authenticate(poster)
        posted = self.client.post(f"/api/v1/fixed-assets/{asset_id}/post-acquisition/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(posted.data["asset"]["acquisition_posted_by"], poster.pk)
        self.assertEqual(
            self.client.post(
                f"/api/v1/fixed-assets/{asset_id}/dispose/",
                {"disposal_date": "2026-11-21", "reason": "Retired", "proceeds": "0", "cost": "0"},
                format="json",
            ).status_code,
            403,
        )

        self.client.force_authenticate(disposer)
        disposed = self.client.post(
            f"/api/v1/fixed-assets/{asset_id}/dispose/",
            {"disposal_date": "2026-11-21", "reason": "Retired", "proceeds": "0", "cost": "0"},
            format="json",
        )
        self.assertEqual(disposed.status_code, 200, disposed.data)
        self.assertEqual(disposed.data["disposed_by"], disposer.pk)

    def test_scheduler_generates_idempotent_depreciation_drafts_without_posting(self):
        asset = FixedAsset.objects.create(
            code="FA-SCHEDULED", name="Scheduled asset", acquisition_date="2026-01-01",
            original_value="1200", residual_value="0", useful_life_months=12,
            approval_status=FixedAsset.ApprovalStatus.APPROVED,
        )
        with patch("django.utils.timezone.localdate", return_value=date(2026, 2, 28)):
            call_command("run_erp_schedules")
            call_command("run_erp_schedules")
        rows = FixedAssetDepreciation.objects.filter(asset=asset).order_by("period_date")
        self.assertEqual(rows.count(), 2)
        self.assertTrue(all(row.status == FixedAssetDepreciation.Status.DRAFT for row in rows))

    def test_asset_cannot_be_deleted_and_disposal_is_audited(self):
        asset = FixedAsset.objects.create(
            code="FA-2", name="Printer", acquisition_date="2026-01-01",
            original_value="500", residual_value="50", useful_life_months=60,
            approval_status=FixedAsset.ApprovalStatus.APPROVED,
        )
        deleted = self.client.delete(f"/api/v1/fixed-assets/{asset.pk}/")
        self.assertEqual(deleted.status_code, 405)
        disposed = self.client.post(
            f"/api/v1/fixed-assets/{asset.pk}/dispose/",
            {"disposal_date": "2026-11-21", "reason": "Broken", "proceeds": "20", "cost": "5"},
            format="json",
        )
        self.assertEqual(disposed.status_code, 200, disposed.data)
        self.assertEqual(disposed.data["status"], FixedAsset.Status.DISPOSED)

    def test_asset_count_requires_complete_observation_and_applies_reviewed_difference(self):
        asset = FixedAsset.objects.create(
            code="FA-COUNT", name="Scanner", acquisition_date="2026-01-01",
            original_value="300", residual_value="0", useful_life_months=36,
            approval_status=FixedAsset.ApprovalStatus.APPROVED, location="A-01", custodian="Alice",
        )
        created = self.client.post("/api/v1/fixed-asset-counts/", {
            "number": "FAC-1", "count_date": "2026-11-21", "location": "A-01",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        count_id = created.data["id"]
        started = self.client.post(f"/api/v1/fixed-asset-counts/{count_id}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        line = started.data["lines"][0]
        blocked = self.client.post(f"/api/v1/fixed-asset-counts/{count_id}/submit/", {}, format="json")
        self.assertEqual(blocked.status_code, 409)
        recorded = self.client.post(f"/api/v1/fixed-asset-counts/{count_id}/record/", {
            "lines": [{
                "id": line["id"], "observed": True, "observed_location": "B-02",
                "observed_custodian": "Bob", "observed_department": "", "observed_status": "active",
            }],
        }, format="json")
        self.assertEqual(recorded.status_code, 200, recorded.data)
        submitted = self.client.post(f"/api/v1/fixed-asset-counts/{count_id}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        approved = self.client.post(f"/api/v1/fixed-asset-counts/{count_id}/approve/", {
            "apply_differences": True,
        }, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        asset.refresh_from_db()
        self.assertEqual(asset.location, "B-02")
        self.assertEqual(asset.custodian, "Bob")
        self.assertEqual(FixedAssetCount.objects.get(pk=count_id).status, FixedAssetCount.Status.APPROVED)

    def test_asset_uses_controlled_department_location_and_custodian_master_data(self):
        department = FixedAssetDepartment.objects.create(code="OPS", name="Operations")
        location = FixedAssetLocation.objects.create(code="MIL-01", name="Milan office")
        custodian = get_user_model().objects.create_user(
            "asset-custodian", first_name="Asset", last_name="Owner"
        )
        created = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-MASTER", "name": "Tablet", "acquisition_date": "2026-01-01",
            "original_value": "600", "residual_value": "0", "useful_life_months": 36,
            "department_master": department.pk, "location_master": location.pk,
            "custodian_user": custodian.pk,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        asset = FixedAsset.objects.get(pk=created.data["id"])
        self.assertEqual(asset.department, "Operations")
        self.assertEqual(asset.location, "Milan office")
        self.assertEqual(asset.custodian, "Asset Owner")
        self.assertEqual(created.data["department_name"], "Operations")
        self.assertEqual(created.data["location_name"], "Milan office")
        protected = self.client.delete(f"/api/v1/fixed-asset-departments/{department.pk}/")
        self.assertEqual(protected.status_code, 409)

    def test_asset_image_and_controlled_assignment_transfer_return_workflow(self):
        source_department = FixedAssetDepartment.objects.create(code="SRC", name="Source")
        target_department = FixedAssetDepartment.objects.create(code="DST", name="Destination")
        source_location = FixedAssetLocation.objects.create(code="SRC-LOC", name="Source location")
        target_location = FixedAssetLocation.objects.create(code="DST-LOC", name="Destination location")
        custodian = get_user_model().objects.create_user("asset-user", first_name="Asset", last_name="User")
        image = SimpleUploadedFile("asset.png", b"fake-image-content", content_type="image/png")
        created = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-MOVE", "name": "Movable asset", "acquisition_date": "2026-01-01",
            "original_value": "600", "residual_value": "0", "useful_life_months": 36,
            "department_master": source_department.pk, "location_master": source_location.pk,
            "image": image,
        }, format="multipart")
        self.assertEqual(created.status_code, 201, created.data)
        asset_id = created.data["id"]
        self.client.post(f"/api/v1/fixed-assets/{asset_id}/approve/", {}, format="json")
        assigned = self.client.post(f"/api/v1/fixed-assets/{asset_id}/event/", {
            "event_type": "assignment", "event_date": "2026-11-21",
            "to_custodian_user": custodian.pk, "reason": "Issued to employee",
        }, format="json")
        self.assertEqual(assigned.status_code, 201, assigned.data)
        transferred = self.client.post(f"/api/v1/fixed-assets/{asset_id}/event/", {
            "event_type": "transfer", "event_date": "2026-11-21",
            "to_department_master": target_department.pk, "to_location_master": target_location.pk,
            "to_custodian_user": custodian.pk, "reason": "Office transfer",
        }, format="json")
        self.assertEqual(transferred.status_code, 201, transferred.data)
        asset = FixedAsset.objects.get(pk=asset_id)
        self.assertTrue(bool(asset.image))
        self.assertEqual(asset.department_master_id, target_department.pk)
        self.assertEqual(asset.location_master_id, target_location.pk)
        self.assertEqual(asset.custodian_user_id, custodian.pk)
        returned = self.client.post(f"/api/v1/fixed-assets/{asset_id}/event/", {
            "event_type": "return", "event_date": "2026-11-21", "reason": "Returned to pool",
        }, format="json")
        self.assertEqual(returned.status_code, 201, returned.data)
        asset.refresh_from_db()
        self.assertIsNone(asset.custodian_user_id)
        self.assertEqual(asset.custodian, "")

    def test_asset_value_adjustment_partial_disposal_split_and_merge(self):
        asset = FixedAsset.objects.create(
            code="FA-STRUCT", name="Production line", acquisition_date="2026-01-01",
            original_value="1000", original_currency_value="1000", residual_value="100",
            accumulated_depreciation="200", useful_life_months=60,
            approval_status=FixedAsset.ApprovalStatus.APPROVED,
        )
        adjusted = self.client.post(f"/api/v1/fixed-assets/{asset.pk}/value-adjustment/", {
            "event_date": "2026-11-21", "amount": "100", "reason": "Capital improvement",
        }, format="json")
        self.assertEqual(adjusted.status_code, 200, adjusted.data)
        self.assertEqual(Decimal(adjusted.data["original_value"]), Decimal("1100"))
        self.assertTrue(JournalEntry.objects.filter(source_type="FixedAssetValueAdjustment").exists())

        partial = self.client.post(f"/api/v1/fixed-assets/{asset.pk}/partial-disposal/", {
            "event_date": "2026-11-21", "original_value_portion": "110",
            "proceeds": "20", "cost": "5", "reason": "Damaged module",
        }, format="json")
        self.assertEqual(partial.status_code, 200, partial.data)
        self.assertEqual(Decimal(partial.data["original_value"]), Decimal("990"))
        self.assertTrue(JournalEntry.objects.filter(source_type="FixedAssetPartialDisposal").exists())

        split = self.client.post(f"/api/v1/fixed-assets/{asset.pk}/split/", {
            "event_date": "2026-11-21", "original_value_portion": "198",
            "child_code": "FA-STRUCT-B", "child_name": "Production line module",
            "reason": "Independent asset component",
        }, format="json")
        self.assertEqual(split.status_code, 201, split.data)
        child = FixedAsset.objects.get(code="FA-STRUCT-B")
        self.assertEqual(child.parent_asset_id, asset.pk)
        self.assertEqual(child.original_value, Decimal("198"))

        target = FixedAsset.objects.create(
            code="FA-TARGET", name="Combined production line", acquisition_date="2026-01-01",
            original_value="300", original_currency_value="300", residual_value="0",
            useful_life_months=60, approval_status=FixedAsset.ApprovalStatus.APPROVED,
        )
        merged = self.client.post(f"/api/v1/fixed-assets/{child.pk}/merge/", {
            "target_asset": target.pk, "event_date": "2026-11-21", "reason": "Recombine component",
        }, format="json")
        self.assertEqual(merged.status_code, 200, merged.data)
        child.refresh_from_db(); target.refresh_from_db()
        self.assertEqual(child.status, FixedAsset.Status.DISPOSED)
        self.assertEqual(child.merged_into_id, target.pk)
        self.assertEqual(target.original_value, Decimal("498"))


class CommissionSettlementWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("commission-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(code="COMM-C", name="Commission customer")
        self.product = Product.objects.create(sku="COMM-P", name_zh="Commission product", commission_rate="5")
        self.order = SalesOrder.objects.create(
            number="COMM-SO", customer=self.customer, order_date="2026-11-01", sales_owner=self.user,
        )
        self.order_line = SalesOrderLine.objects.create(
            order=self.order, product=self.product, quantity="1", unit_price="100", vat_rate="22", commission_rate="7",
        )
        self.invoice = SalesInvoice.objects.create(
            number="COMM-INV", customer=self.customer, order=self.order, invoice_date="2026-11-02",
            status=SalesInvoice.Status.PAID,
        )
        self.invoice_line = SalesInvoiceLine.objects.create(
            invoice=self.invoice, product=self.product, order_line=self.order_line, description="Product",
            quantity="1", unit_price="100", vat_rate="22",
        )
        receipt = PaymentReceipt.objects.create(
            number="COMM-RCPT", customer=self.customer, payment_date="2026-11-05", amount="122",
            status=PaymentReceipt.Status.POSTED,
        )
        self.allocation = PaymentAllocation.objects.create(receipt=receipt, invoice=self.invoice, amount="122")
        self.receipt = receipt

    def test_promotion_snapshot_survives_expiry_and_master_commission_change(self):
        from sales.models import Promotion, PromotionItem, Quotation

        self.product.retail_price = Decimal("100")
        self.product.commission_rate = Decimal("5")
        self.product.discount_type_code = 1
        self.product.save(update_fields=["retail_price", "commission_rate", "discount_type_code", "updated_at"])
        promotion = Promotion.objects.create(
            code="COMM-PROMO-SNAPSHOT", name="November promotion",
            start_date="2026-11-01", end_date="2026-11-30",
            commission_rate="8", status=Promotion.Status.ACTIVE,
        )
        PromotionItem.objects.create(
            promotion=promotion, product=self.product, promotional_price="80", commission_rate="9",
        )
        created_quote = self.client.post("/api/v1/quotations/", {
            "number": "COMM-QT-SNAPSHOT", "customer": self.customer.pk,
            "issue_date": "2026-11-10", "valid_until": "2026-11-30", "currency": "EUR",
            "lines": [{
                "product": self.product.pk, "description": "Promoted product",
                "quantity": "1", "unit_price": "80", "discount_percent": "0", "vat_rate": "22",
            }],
        }, format="json")
        self.assertEqual(created_quote.status_code, 201, created_quote.data)
        quote = Quotation.objects.get(number="COMM-QT-SNAPSHOT")
        quote_line = quote.lines.get()
        self.assertEqual(quote_line.applied_promotion_id, promotion.pk)
        self.assertEqual(quote_line.unit_price, Decimal("80"))
        self.assertEqual(quote_line.commission_rate, Decimal("9"))

        quote.status = Quotation.Status.ACCEPTED
        quote.save(update_fields=["status", "updated_at"])
        converted = self.client.post(
            f"/api/v1/quotations/{quote.pk}/convert-to-order/",
            {"number": "COMM-SO-SNAPSHOT", "order_date": "2026-11-12"}, format="json",
        )
        self.assertEqual(converted.status_code, 201, converted.data)
        order = SalesOrder.objects.get(number="COMM-SO-SNAPSHOT")
        order_line = order.lines.get()
        self.assertEqual(order_line.applied_promotion_id, promotion.pk)
        self.assertEqual(order_line.unit_price, Decimal("80"))
        self.assertEqual(order_line.commission_rate, Decimal("9"))

        promotion.status = Promotion.Status.ENDED
        promotion.save(update_fields=["status", "updated_at"])
        self.product.commission_rate = Decimal("1")
        self.product.save(update_fields=["commission_rate", "updated_at"])
        invoice = SalesInvoice.objects.create(
            number="COMM-INV-SNAPSHOT", customer=self.customer, order=order,
            invoice_date="2026-11-15", status=SalesInvoice.Status.PAID,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, order_line=order_line, description="Promoted product",
            quantity="1", unit_price="80", vat_rate="22",
        )
        receipt = PaymentReceipt.objects.create(
            number="COMM-RCPT-SNAPSHOT", customer=self.customer, payment_date="2026-12-05",
            amount="97.60", status=PaymentReceipt.Status.POSTED,
        )
        PaymentAllocation.objects.create(receipt=receipt, invoice=invoice, amount="97.60")
        settlement = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-2026-12-SNAPSHOT", "salesperson": self.user.pk,
            "period_start": "2026-12-01", "period_end": "2026-12-31",
        }, format="json")
        self.assertEqual(settlement.status_code, 201, settlement.data)
        calculated = self.client.post(
            f"/api/v1/commission-settlements/{settlement.data['id']}/calculate/", {}, format="json",
        )
        self.assertEqual(calculated.status_code, 200, calculated.data)
        self.assertEqual(Decimal(calculated.data["sales_amount"]), Decimal("80.00"))
        self.assertEqual(Decimal(calculated.data["commission_rate"]), Decimal("9.00"))
        self.assertEqual(Decimal(calculated.data["commission_amount"]), Decimal("7.20"))
        self.assertEqual(calculated.data["lines"][0]["order_number"], "COMM-SO-SNAPSHOT")

    def test_calculate_approve_pay_and_reverse(self):
        created = self.client.post(
            "/api/v1/commission-settlements/",
            {
                "number": "COMM-2026-11", "salesperson": self.user.id,
                "period_start": "2026-11-01", "period_end": "2026-11-30", "notes": "",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        item_id = created.data["id"]

        calculated = self.client.post(f"/api/v1/commission-settlements/{item_id}/calculate/", {}, format="json")
        self.assertEqual(calculated.status_code, 200, calculated.data)
        self.assertEqual(Decimal(calculated.data["sales_amount"]), Decimal("100.00"))
        self.assertEqual(Decimal(calculated.data["commission_amount"]), Decimal("7.00"))
        self.assertEqual(Decimal(calculated.data["commission_rate"]), Decimal("7.00"))
        self.assertEqual(calculated.data["line_count"], 1)
        self.assertEqual(calculated.data["lines"][0]["invoice_number"], "COMM-INV")
        self.assertEqual(calculated.data["lines"][0]["customer_name"], "Commission customer")
        self.assertEqual(calculated.data["lines"][0]["order_number"], "COMM-SO")
        self.assertEqual(Decimal(calculated.data["commission_amount_eur"]), Decimal("7.00"))
        analysis = self.client.get("/api/v1/commission-settlements/analysis/")
        self.assertEqual(analysis.status_code, 200, analysis.data)
        self.assertEqual(analysis.data["by_customer"][0]["label"], "Commission customer")
        self.assertEqual(analysis.data["by_customer"][0]["currency"], "EUR")
        self.assertEqual(analysis.data["by_order"][0]["label"], "COMM-SO")

        approved = self.client.post(f"/api/v1/commission-settlements/{item_id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        self.assertEqual(approved.data["status"], CommissionSettlement.Status.APPROVED)
        blocked = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/pay/",
            {
                "payment_reference": "BANK-0", "payment_account": "EUR bank",
                "actual_payment_amount": "7", "payment_exchange_rate_to_eur": "1",
            },
            format="json",
        )
        self.assertEqual(blocked.status_code, 409, blocked.data)
        payment_request = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/create-payment-request/", {}, format="json"
        )
        self.assertEqual(payment_request.status_code, 201, payment_request.data)
        self.assertEqual(payment_request.data["source_type"], "commission_settlement")
        request_id = payment_request.data["id"]
        submitted = self.client.post(f"/api/v1/payment-requests/{request_id}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        approved_request = self.client.post(
            f"/api/v1/payment-requests/{request_id}/approve/", {}, format="json"
        )
        self.assertEqual(approved_request.status_code, 200, approved_request.data)
        self.assertEqual(approved_request.data["status"], PaymentRequest.Status.APPROVED)
        paid = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/pay/",
            {
                "payment_reference": "BANK-1", "payment_account": "EUR bank",
                "actual_payment_amount": "7", "payment_exchange_rate_to_eur": "1",
            },
            format="json",
        )
        self.assertEqual(paid.status_code, 200, paid.data)
        self.assertEqual(paid.data["status"], CommissionSettlement.Status.PAID)
        self.assertEqual(paid.data["payment_reference"], "BANK-1")
        self.assertEqual(paid.data["payment_account"], "EUR bank")
        self.assertEqual(Decimal(paid.data["actual_payment_amount"]), Decimal("7.00"))
        self.assertEqual(Decimal(paid.data["paid_amount_eur"]), Decimal("7.00"))
        self.assertEqual(Decimal(paid.data["exchange_difference_eur"]), Decimal("0.00"))
        self.assertEqual(
            PaymentRequest.objects.get(pk=request_id).status, PaymentRequest.Status.PAID
        )
        reversed_item = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/reverse/", {"reason": "Payment returned"}, format="json"
        )
        self.assertEqual(reversed_item.status_code, 200, reversed_item.data)
        self.assertEqual(reversed_item.data["status"], CommissionSettlement.Status.REVERSED)
        task = CommissionRecalculationTask.objects.get(source_settlement_id=item_id)
        self.assertEqual(task.status, CommissionRecalculationTask.Status.PENDING)
        replacement = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-2026-11-RECALC", "salesperson": self.user.id,
            "period_start": "2026-11-01", "period_end": "2026-11-30", "notes": "recalculated",
        }, format="json")
        self.assertEqual(replacement.status_code, 201, replacement.data)
        calculated_replacement = self.client.post(
            f"/api/v1/commission-settlements/{replacement.data['id']}/calculate/", {}, format="json"
        )
        self.assertEqual(calculated_replacement.status_code, 200, calculated_replacement.data)
        completed_task = self.client.post(
            f"/api/v1/commission-recalculation-tasks/{task.pk}/complete/",
            {"result_settlement": replacement.data["id"]}, format="json",
        )
        self.assertEqual(completed_task.status_code, 200, completed_task.data)
        self.assertEqual(completed_task.data["status"], CommissionRecalculationTask.Status.COMPLETED)
        self.assertEqual(completed_task.data["result_settlement"], replacement.data["id"])

    def test_commission_can_be_shared_between_multiple_salespeople(self):
        colleague = get_user_model().objects.create_user("commission-colleague", password="test-password")
        first = self.client.post("/api/v1/sales-commission-assignments/", {
            "order": self.order.pk, "salesperson": self.user.pk, "share_percent": "60", "role": "owner",
        }, format="json")
        second = self.client.post("/api/v1/sales-commission-assignments/", {
            "order": self.order.pk, "salesperson": colleague.pk, "share_percent": "40", "role": "support",
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(second.status_code, 201, second.data)
        overflow = self.client.post("/api/v1/sales-commission-assignments/", {
            "order": self.order.pk, "salesperson": get_user_model().objects.create_user("extra").pk,
            "share_percent": "1",
        }, format="json")
        self.assertEqual(overflow.status_code, 400, overflow.data)
        created = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-SHARED", "salesperson": colleague.pk,
            "period_start": "2026-11-01", "period_end": "2026-11-30",
        }, format="json")
        calculated = self.client.post(
            f"/api/v1/commission-settlements/{created.data['id']}/calculate/", {}, format="json"
        )
        self.assertEqual(calculated.status_code, 200, calculated.data)
        self.assertEqual(Decimal(calculated.data["sales_amount"]), Decimal("40.00"))
        self.assertEqual(Decimal(calculated.data["commission_amount"]), Decimal("2.80"))
        self.assertEqual(calculated.data["lines"][0]["policy_snapshot"]["share_percent"], "40.00")

    def test_overlapping_active_settlement_period_is_blocked(self):
        first = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-OVERLAP-1", "salesperson": self.user.pk,
            "period_start": "2026-11-01", "period_end": "2026-11-30",
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)

        overlap = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-OVERLAP-2", "salesperson": self.user.pk,
            "period_start": "2026-11-15", "period_end": "2026-12-15",
        }, format="json")
        self.assertEqual(overlap.status_code, 400, overlap.data)
        self.assertIn("同一业务员不能创建日期重叠", str(overlap.data))

    def test_unallocation_releases_draft_commission_but_blocks_approved_settlement(self):
        created = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-UNALLOC", "salesperson": self.user.pk,
            "period_start": "2026-11-01", "period_end": "2026-11-30",
        }, format="json")
        item_id = created.data["id"]
        calculated = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/calculate/", {}, format="json"
        )
        self.assertEqual(calculated.status_code, 200, calculated.data)
        released = self.client.post(
            f"/api/v1/payment-receipts/{self.receipt.pk}/unallocate/",
            {"allocation": self.allocation.pk}, format="json",
        )
        self.assertEqual(released.status_code, 200, released.data)
        self.assertFalse(CommissionSettlement.objects.get(pk=item_id).lines.exists())

        invoice = SalesInvoice.objects.get(number="COMM-INV")
        invoice.status = SalesInvoice.Status.ISSUED
        invoice.save(update_fields=["status", "updated_at"])
        allocated = self.client.post(
            f"/api/v1/payment-receipts/{self.receipt.pk}/allocate/",
            {"allocations": [{"invoice": invoice.pk, "amount": "122"}]}, format="json",
        )
        self.assertEqual(allocated.status_code, 200, allocated.data)
        self.allocation = PaymentAllocation.objects.get(receipt=self.receipt, invoice=invoice)
        calculated = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/calculate/", {}, format="json"
        )
        self.assertEqual(calculated.status_code, 200, calculated.data)
        approved = self.client.post(
            f"/api/v1/commission-settlements/{item_id}/approve/", {}, format="json"
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        blocked = self.client.post(
            f"/api/v1/payment-receipts/{self.receipt.pk}/unallocate/",
            {"allocation": self.allocation.pk}, format="json",
        )
        self.assertEqual(blocked.status_code, 409, blocked.data)

    def test_credit_refund_commission_is_carried_forward_and_never_paid_again(self):
        november = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-NOV-PAID", "salesperson": self.user.pk,
            "period_start": "2026-11-01", "period_end": "2026-11-30",
        }, format="json")
        november_id = november.data["id"]
        self.client.post(f"/api/v1/commission-settlements/{november_id}/calculate/", {}, format="json")
        self.client.post(f"/api/v1/commission-settlements/{november_id}/approve/", {}, format="json")
        payment_request = self.client.post(
            f"/api/v1/commission-settlements/{november_id}/create-payment-request/", {}, format="json"
        )
        self.client.post(f"/api/v1/payment-requests/{payment_request.data['id']}/submit/", {}, format="json")
        self.client.post(f"/api/v1/payment-requests/{payment_request.data['id']}/approve/", {}, format="json")
        paid = self.client.post(f"/api/v1/commission-settlements/{november_id}/pay/", {
            "payment_reference": "BANK-COMM-NOV", "payment_account": "EUR bank",
            "actual_payment_amount": "7", "payment_exchange_rate_to_eur": "1",
        }, format="json")
        self.assertEqual(paid.status_code, 200, paid.data)

        sales_return = SalesReturn.objects.create(
            number="SR-COMM-DEC", customer=self.customer, sales_order=self.order,
            sales_invoice=self.invoice, return_mode=SalesReturn.ReturnMode.REFUND_ONLY,
            status=SalesReturn.Status.COMPLETED, reason="Customer refund", created_by=self.user,
        )
        return_line = SalesReturnLine.objects.create(
            sales_return=sales_return, product=self.product, invoice_line=self.invoice_line,
            quantity="1", scrap_quantity="1",
        )
        credit_note = CreditNote.objects.create(
            number="CN-COMM-DEC", customer=self.customer, sales_return=sales_return,
            invoice=self.invoice, order=self.order, issue_date="2026-12-10", currency="EUR",
            status=CreditNote.Status.ISSUED, reason="Refund", created_by=self.user,
        )
        CreditNoteLine.objects.create(
            credit_note=credit_note, return_line=return_line, invoice_line=self.invoice_line,
            product=self.product, description="Returned product", quantity="1", unit_price="100", vat_rate="22",
        )
        PaymentRefund.objects.create(
            number="RF-COMM-DEC", customer=self.customer, receipt=self.receipt, credit_note=credit_note,
            refund_date="2026-12-12", amount="122", currency="EUR", reason="Customer refund",
            status=PaymentRefund.Status.PAID,
        )

        december = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-DEC-RECOVERY", "salesperson": self.user.pk,
            "period_start": "2026-12-01", "period_end": "2026-12-31",
        }, format="json")
        december_id = december.data["id"]
        december_calc = self.client.post(
            f"/api/v1/commission-settlements/{december_id}/calculate/", {}, format="json"
        )
        self.assertEqual(december_calc.status_code, 200, december_calc.data)
        self.assertEqual(Decimal(december_calc.data["commission_amount"]), Decimal("-7.00"))
        self.assertEqual(december_calc.data["lines"][0]["line_kind"], "credit_clawback")
        december_approved = self.client.post(
            f"/api/v1/commission-settlements/{december_id}/approve/", {}, format="json"
        )
        self.assertEqual(december_approved.status_code, 200, december_approved.data)
        blocked = self.client.post(
            f"/api/v1/commission-settlements/{december_id}/create-payment-request/", {}, format="json"
        )
        self.assertEqual(blocked.status_code, 409, blocked.data)

        january_invoice = SalesInvoice.objects.create(
            number="COMM-INV-JAN", customer=self.customer, order=self.order,
            invoice_date="2027-01-02", status=SalesInvoice.Status.PAID,
        )
        SalesInvoiceLine.objects.create(
            invoice=january_invoice, product=self.product, order_line=self.order_line,
            description="Product", quantity="2", unit_price="100", vat_rate="22",
        )
        january_receipt = PaymentReceipt.objects.create(
            number="COMM-RCPT-JAN", customer=self.customer, payment_date="2027-01-05",
            amount="244", status=PaymentReceipt.Status.POSTED,
        )
        PaymentAllocation.objects.create(receipt=january_receipt, invoice=january_invoice, amount="244")
        january = self.client.post("/api/v1/commission-settlements/", {
            "number": "COMM-JAN-NET", "salesperson": self.user.pk,
            "period_start": "2027-01-01", "period_end": "2027-01-31",
        }, format="json")
        january_id = january.data["id"]
        january_calc = self.client.post(
            f"/api/v1/commission-settlements/{january_id}/calculate/", {}, format="json"
        )
        self.assertEqual(january_calc.status_code, 200, january_calc.data)
        self.assertEqual(Decimal(january_calc.data["commission_amount"]), Decimal("7.00"))
        self.assertEqual(january_calc.data["carry_forward_from_number"], "COMM-DEC-RECOVERY")
        self.assertEqual(
            [line["line_kind"] for line in january_calc.data["lines"]].count("recovery_carryforward"), 1
        )
        january_approved = self.client.post(
            f"/api/v1/commission-settlements/{january_id}/approve/", {}, format="json"
        )
        self.assertEqual(january_approved.status_code, 200, january_approved.data)
        reversed_january = self.client.post(
            f"/api/v1/commission-settlements/{january_id}/reverse/", {"reason": "Recalculate period"},
            format="json",
        )
        self.assertEqual(reversed_january.status_code, 200, reversed_january.data)
        self.assertFalse(
            CommissionSettlement.objects.filter(pk=december_id, carried_into__isnull=False).exists()
        )


class CustomerStatementWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("statement-finance", password="test-pass", is_superuser=True)
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(
            code="STMT-C", name="Statement Customer", email="finance@example.com",
            vat_number="IT12345678901", billing_address="Via Roma 1",
        )
        product = Product.objects.create(sku="STMT-P", name_zh="Statement product")
        invoice = SalesInvoice.objects.create(
            number="STMT-INV", customer=self.customer, invoice_date="2026-10-10",
            currency="EUR", status=SalesInvoice.Status.ISSUED, created_by=self.user,
        )
        SalesInvoiceLine.objects.create(invoice=invoice, product=product, description="Item", quantity=1, unit_price=100, vat_rate=22)
        PaymentReceipt.objects.create(
            number="STMT-RCPT", customer=self.customer, payment_date="2026-10-20",
            currency="EUR", amount=50, status=PaymentReceipt.Status.POSTED, created_by=self.user,
        )

    def test_bank_master_and_immutable_aging_snapshot(self):
        account = self.client.post("/api/v1/customer-statements/bank-accounts/", {
            "code": "EUR-MAIN", "beneficiary_name": "SIGLOW SRL", "bank_name": "Test Bank",
            "iban": "IT60X0542811101000000123456", "bic_swift": "TESTITMM",
            "currency": "EUR", "active": True, "is_default": True,
        }, format="json")
        self.assertEqual(account.status_code, 201, account.data)
        listed = self.client.get("/api/v1/customer-statements/bank-accounts/?currency=EUR")
        self.assertEqual(listed.status_code, 200, listed.data)
        self.assertEqual(listed.data["count"], 1)
        self.assertEqual(listed.data["results"][0]["id"], account.data["id"])
        invoice = SalesInvoice.objects.get(number="STMT-INV")
        invoice.due_date = date(2026, 10, 15)
        invoice.save(update_fields=["due_date"])
        created = self.client.post("/api/v1/customer-statements/", {
            "customer": self.customer.id, "currency": "EUR", "bank_account": account.data["id"],
            "period_start": "2026-10-01", "period_end": "2026-10-31",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        snapshot = created.data["snapshot"]
        self.assertEqual(snapshot["bank_account"]["iban"], "IT60X0542811101000000123456")
        self.assertEqual(Decimal(snapshot["aging"]["buckets"]["days_1_30"]), Decimal("122"))
        self.assertEqual(snapshot["aging"]["details"][0]["overdue_days"], 16)
        changed = self.client.post(
            "/api/v1/customer-statements/bank-accounts/",
            {"operation": "update", "id": account.data["id"], "iban": "IT00CHANGED"}, format="json",
        )
        self.assertEqual(changed.status_code, 200, changed.data)
        item = CustomerStatement.objects.get(pk=created.data["id"])
        self.assertEqual(item.snapshot["bank_account"]["iban"], "IT60X0542811101000000123456")
        blocked_delete = self.client.post(
            "/api/v1/customer-statements/bank-accounts/",
            {"operation": "delete", "id": account.data["id"]}, format="json",
        )
        self.assertEqual(blocked_delete.status_code, 409, blocked_delete.data)

    def test_generate_version_review_export_queue_and_void(self):
        created = self.client.post("/api/v1/customer-statements/", {
            "customer": self.customer.id, "currency": "EUR",
            "period_start": "2026-10-01", "period_end": "2026-10-31",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(Decimal(created.data["closing_balance"]), Decimal("72"))
        item_id = created.data["id"]
        pdf = self.client.get(f"/api/v1/customer-statements/{item_id}/download-pdf/")
        self.assertEqual(pdf.status_code, 200); self.assertEqual(pdf.content[:4], b"%PDF")
        xlsx = self.client.get(f"/api/v1/customer-statements/{item_id}/download-xlsx/")
        self.assertEqual(xlsx.status_code, 200); self.assertEqual(xlsx.content[:2], b"PK")
        self.assertEqual(CustomerStatementDocument.objects.filter(statement_id=item_id).count(), 2)
        reviewed = self.client.post(f"/api/v1/customer-statements/{item_id}/review/", {}, format="json")
        self.assertEqual(reviewed.status_code, 200, reviewed.data)
        queued = self.client.post(f"/api/v1/customer-statements/{item_id}/prepare-email/", {}, format="json")
        self.assertEqual(queued.status_code, 201, queued.data)
        self.assertEqual(len(queued.data["request_payload"]["attachments"]), 2)
        self.assertTrue(all(row.get("archive_id") and row.get("sha256") for row in queued.data["request_payload"]["attachments"]))
        outbound = OutboundEmail.objects.get(entity_type="CustomerStatement", entity_id=str(item_id))
        self.assertEqual(outbound.status, OutboundEmail.Status.READY)
        payload, filename, content_type = _attachment_content(outbound.attachments[0])
        self.assertEqual(payload[:4], b"%PDF")
        self.assertTrue(filename.endswith(".pdf"))
        self.assertEqual(content_type, "application/pdf")
        self.assertEqual(CustomerStatementDocument.objects.filter(statement_id=item_id).count(), 2)
        item = CustomerStatement.objects.get(pk=item_id)
        self.assertEqual(item.status, CustomerStatement.Status.QUEUED)
        blocked_delete = self.client.delete(f"/api/v1/customer-statements/{item_id}/")
        self.assertEqual(blocked_delete.status_code, 405)
        voided = self.client.post(f"/api/v1/customer-statements/{item_id}/void/", {}, format="json")
        self.assertEqual(voided.status_code, 200, voided.data)
        second = self.client.post("/api/v1/customer-statements/", {
            "customer": self.customer.id, "currency": "EUR",
            "period_start": "2026-10-01", "period_end": "2026-10-31",
        }, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(second.data["version"], 2)

    def test_statement_counts_only_paid_refunds_and_records_customer_confirmation(self):
        receipt = PaymentReceipt.objects.get(number="STMT-RCPT")
        for number, status_value in [
            ("STMT-REF-REQUESTED", PaymentRefund.Status.REQUESTED),
            ("STMT-REF-REJECTED", PaymentRefund.Status.REJECTED),
            ("STMT-REF-FAILED", PaymentRefund.Status.FAILED),
            ("STMT-REF-REVERSED", PaymentRefund.Status.REVERSED),
            ("STMT-REF-PAID", PaymentRefund.Status.PAID),
        ]:
            PaymentRefund.objects.create(
                number=number, customer=self.customer, receipt=receipt, refund_date="2026-10-25",
                amount=10, currency="EUR", reason="test", status=status_value, created_by=self.user,
            )
        created = self.client.post("/api/v1/customer-statements/", {
            "customer": self.customer.id, "currency": "EUR",
            "period_start": "2026-10-01", "period_end": "2026-10-31",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(Decimal(created.data["closing_balance"]), Decimal("82"))
        refund_entries = [row for row in created.data["snapshot"]["entries"] if row["kind"] == "refund"]
        self.assertEqual([row["number"] for row in refund_entries], ["STMT-REF-PAID"])
        item = CustomerStatement.objects.get(pk=created.data["id"])
        item.status = CustomerStatement.Status.SENT
        item.sent_at = timezone.now()
        item.save(update_fields=["status", "sent_at", "updated_at"])
        missing_evidence = self.client.post(
            f"/api/v1/customer-statements/{item.pk}/confirm/", {}, format="json"
        )
        self.assertEqual(missing_evidence.status_code, 400, missing_evidence.data)
        confirmed = self.client.post(
            f"/api/v1/customer-statements/{item.pk}/confirm/",
            {"reference": "EMAIL-ACK-1", "note": "Customer confirmed balance"}, format="json",
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(confirmed.data["status"], CustomerStatement.Status.CONFIRMED)
        self.assertEqual(confirmed.data["confirmation_reference"], "EMAIL-ACK-1")
        self.assertTrue(confirmed.data["confirmed_at"])
        self.assertTrue(AuditEvent.objects.filter(
            action="finance.customer_statement.confirmed", entity_id=str(item.pk)
        ).exists())
        blocked_void = self.client.post(f"/api/v1/customer-statements/{item.pk}/void/", {}, format="json")
        self.assertEqual(blocked_void.status_code, 409, blocked_void.data)

    def test_monthly_batch_generate_review_and_queue_archived_attachments(self):
        generated = self.client.post(
            "/api/v1/customer-statements/generate-monthly/", {"month": "2026-10"}, format="json"
        )
        self.assertEqual(generated.status_code, 201, generated.data)
        self.assertEqual(generated.data["created_count"], 1)
        statement_id = generated.data["created"][0]["id"]
        duplicate = self.client.post(
            "/api/v1/customer-statements/generate-monthly/", {"month": "2026-10"}, format="json"
        )
        self.assertEqual(duplicate.data["created_count"], 0)
        reviewed = self.client.post(
            "/api/v1/customer-statements/bulk-review/", {"ids": [statement_id]}, format="json"
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.data)
        queued = self.client.post(
            "/api/v1/customer-statements/bulk-prepare-email/", {"ids": [statement_id]}, format="json"
        )
        self.assertEqual(queued.status_code, 201, queued.data)
        self.assertEqual(queued.data["queued_count"], 1)
        self.assertEqual(CustomerStatementDocument.objects.filter(statement_id=statement_id).count(), 2)
