from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase
from inventory.models import InventoryLocation
from catalog.models import Customer, Product
from finance.models import ChartOfAccount, CommissionSettlement, FixedAsset
from sales.models import PaymentReceipt
from .permissions import (
    ADMIN, ADMIN_OFFICE, CASHIER, FINANCE, FINANCE_SUPERVISOR,
    PURCHASING, READ_ONLY, SALES, WAREHOUSE,
)
from .services import ensure_erp_roles


class RolePermissionTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("role-user", password="test-pass-123")
        self.client.force_authenticate(self.user)
        self.roles = ensure_erp_roles()

    def test_read_only_cannot_create_customer(self):
        self.user.groups.add(self.roles[READ_ONLY])
        response = self.client.post("/api/v1/customers/", {"code": "X", "name": "X", "market": "chinese"})
        self.assertEqual(response.status_code, 403)

    def test_sales_can_create_customer(self):
        self.user.groups.add(self.roles[SALES])
        response = self.client.post("/api/v1/customers/", {"code": "C-ROLE", "name": "客户", "market": "chinese"})
        self.assertEqual(response.status_code, 201, response.data)

    def test_purchasing_can_generate_replenishment_run(self):
        self.user.groups.add(self.roles[PURCHASING])
        response = self.client.post("/api/v1/replenishment-runs/generate/")
        self.assertEqual(response.status_code, 201, response.data)

    def test_warehouse_can_create_inventory_count(self):
        self.user.groups.add(self.roles[WAREHOUSE])
        location = InventoryLocation.objects.create(code="COUNT-ROLE", name="盘点权限测试仓")
        response = self.client.post(
            "/api/v1/inventory-counts/",
            {"number": "IC-ROLE-1", "location": location.pk, "notes": "权限测试"},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)

    def test_warehouse_can_read_wave_and_backorder_workbenches(self):
        self.user.groups.add(self.roles[WAREHOUSE])
        waves = self.client.get("/api/v1/picking-waves/")
        self.assertEqual(waves.status_code, 200, waves.data)
        ready = self.client.get("/api/v1/picking-backorders/ready/")
        self.assertEqual(ready.status_code, 200, ready.data)

    def test_finance_can_create_invoice_but_sales_cannot(self):
        customer = Customer.objects.create(code="FIN-C", name="财务客户", market="italian")
        payload = {"number": "FIN-INV-1", "customer": customer.pk, "invoice_date": "2026-10-09", "currency": "EUR", "lines": []}
        self.user.groups.add(self.roles[SALES])
        denied = self.client.post("/api/v1/sales-invoices/", payload, format="json")
        self.assertEqual(denied.status_code, 403)
        self.user.groups.clear()
        self.user.groups.add(self.roles[FINANCE])
        allowed = self.client.post("/api/v1/sales-invoices/", payload, format="json")
        self.assertEqual(allowed.status_code, 201, allowed.data)

    def test_finance_can_create_customer_statement_but_sales_cannot(self):
        customer = Customer.objects.create(
            code="STMT-ROLE", name="Statement role customer", email="finance@example.com",
            vat_number="IT12345678901", billing_address="Via Roma 1",
        )
        payload = {
            "customer": customer.pk, "currency": "EUR",
            "period_start": "2026-11-01", "period_end": "2026-11-30",
        }
        self.user.groups.add(self.roles[SALES])
        denied = self.client.post("/api/v1/customer-statements/", payload, format="json")
        self.assertEqual(denied.status_code, 403)
        self.user.groups.clear()
        self.user.groups.add(self.roles[FINANCE])
        allowed = self.client.post("/api/v1/customer-statements/", payload, format="json")
        self.assertEqual(allowed.status_code, 201, allowed.data)

    def test_finance_can_post_journal_and_read_reports_but_sales_cannot(self):
        self.user.groups.add(self.roles[SALES])
        denied = self.client.get("/api/v1/general-ledger-reports/trial-balance/?start=2026-11-01&end=2026-11-30")
        self.assertEqual(denied.status_code, 403)
        self.user.groups.clear()
        self.user.groups.add(self.roles[FINANCE])
        debit = ChartOfAccount.objects.create(code="ROLE-9910", name="Role debit", account_type="asset")
        credit = ChartOfAccount.objects.create(code="ROLE-9911", name="Role credit", account_type="revenue")
        created = self.client.post("/api/v1/journal-entries/", {
            "number": "ROLE-JE-1", "entry_date": "2026-11-21", "description": "Role journal",
            "currency": "EUR", "exchange_rate_to_eur": "1",
            "lines": [
                {"account": debit.pk, "description": "Debit", "debit": "100", "credit": "0"},
                {"account": credit.pk, "description": "Credit", "debit": "0", "credit": "100"},
            ],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        posted = self.client.post(f"/api/v1/journal-entries/{created.data['id']}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        report = self.client.get("/api/v1/general-ledger-reports/trial-balance/?start=2026-11-01&end=2026-11-30")
        self.assertEqual(report.status_code, 200, report.data)

    def test_asset_entry_and_finance_approval_are_separated(self):
        self.user.groups.add(self.roles[ADMIN_OFFICE])
        created = self.client.post("/api/v1/fixed-assets/", {
            "code": "FA-ROLE", "name": "Role controlled asset", "acquisition_date": "2026-11-01",
            "original_value": "100", "residual_value": "0", "useful_life_months": 12,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        denied = self.client.post(f"/api/v1/fixed-assets/{created.data['id']}/approve/", {}, format="json")
        self.assertEqual(denied.status_code, 403)
        reviewer = get_user_model().objects.create_user("asset-reviewer", password="test-pass-123")
        reviewer.groups.add(self.roles[FINANCE])
        self.client.force_authenticate(reviewer)
        approved = self.client.post(f"/api/v1/fixed-assets/{created.data['id']}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        self.assertEqual(FixedAsset.objects.get(pk=created.data["id"]).approval_status, "approved")

    def test_invoice_maker_reviewer_and_issuer_are_separated(self):
        customer = Customer.objects.create(
            code="SOD-C", name="SOD Customer", vat_number="IT12345678901",
            billing_address="Via Roma 1", payment_terms_days=30,
        )
        product = Product.objects.create(sku="SOD-P", name_zh="SOD Product")
        self.user.groups.add(self.roles[FINANCE])
        created = self.client.post("/api/v1/sales-invoices/", {
            "number": "SOD-INV", "customer": customer.pk, "invoice_date": "2026-11-01",
            "currency": "EUR", "lines": [{
                "product": product.pk, "description": "Item", "quantity": "1",
                "unit_price": "100", "vat_rate": "22",
            }],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        blocked = self.client.post(f"/api/v1/sales-invoices/{created.data['id']}/issue/", {}, format="json")
        self.assertEqual(blocked.status_code, 409)

        reviewer = get_user_model().objects.create_user("invoice-reviewer", password="test-pass-123")
        reviewer.groups.add(self.roles[FINANCE_SUPERVISOR])
        self.client.force_authenticate(reviewer)
        reviewed = self.client.post(f"/api/v1/sales-invoices/{created.data['id']}/review/", {}, format="json")
        self.assertEqual(reviewed.status_code, 200, reviewed.data)

        issuer = get_user_model().objects.create_user("invoice-issuer", password="test-pass-123")
        issuer.groups.add(self.roles[FINANCE])
        self.client.force_authenticate(issuer)
        issued = self.client.post(f"/api/v1/sales-invoices/{created.data['id']}/issue/", {}, format="json")
        self.assertEqual(issued.status_code, 200, issued.data)

    def test_receipt_review_post_and_reversal_are_separated(self):
        customer = Customer.objects.create(code="RCPT-SOD", name="Receipt SOD Customer")
        self.user.groups.add(self.roles[CASHIER])
        created = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-SOD-1", "customer": customer.pk, "currency": "EUR",
            "payment_date": "2026-11-01", "amount": "100", "method": "bank",
            "reference": "BANK-SOD", "allocations": [],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["status"], PaymentReceipt.Status.DRAFT)
        denied_post = self.client.post(
            f"/api/v1/payment-receipts/{created.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(denied_post.status_code, 409)

        reviewer = get_user_model().objects.create_user("receipt-reviewer", password="test-pass-123")
        reviewer.groups.add(self.roles[FINANCE])
        self.client.force_authenticate(reviewer)
        reviewed = self.client.post(
            f"/api/v1/payment-receipts/{created.data['id']}/review/", {}, format="json"
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.data)

        self.client.force_authenticate(self.user)
        posted = self.client.post(
            f"/api/v1/payment-receipts/{created.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(posted.status_code, 200, posted.data)
        receipt = PaymentReceipt.objects.get(pk=created.data["id"])
        self.assertEqual(receipt.posted_by_id, self.user.id)

        supervisor = get_user_model().objects.create_user("receipt-supervisor", password="test-pass-123")
        supervisor.groups.add(self.roles[FINANCE_SUPERVISOR])
        self.client.force_authenticate(supervisor)
        reversed_response = self.client.post(
            f"/api/v1/payment-receipts/{created.data['id']}/reverse/",
            {"reason": "银行退票"}, format="json",
        )
        self.assertEqual(reversed_response.status_code, 200, reversed_response.data)
        receipt.refresh_from_db()
        self.assertEqual(receipt.reversed_by_id, supervisor.id)

    def test_commission_approval_and_cashier_payment_permissions_are_separated(self):
        finance_user = get_user_model().objects.create_user("commission-finance", password="test-pass-123")
        finance_user.groups.add(self.roles[FINANCE])
        settlement = CommissionSettlement.objects.create(
            number="COMM-ROLE", salesperson=finance_user,
            period_start="2026-11-01", period_end="2026-11-30",
        )
        self.client.force_authenticate(finance_user)
        denied_approve = self.client.post(
            f"/api/v1/commission-settlements/{settlement.pk}/approve/", {}, format="json"
        )
        self.assertEqual(denied_approve.status_code, 403)

        supervisor = get_user_model().objects.create_user("commission-supervisor", password="test-pass-123")
        supervisor.groups.add(self.roles[FINANCE_SUPERVISOR])
        self.client.force_authenticate(supervisor)
        allowed_but_incomplete = self.client.post(
            f"/api/v1/commission-settlements/{settlement.pk}/approve/", {}, format="json"
        )
        self.assertEqual(allowed_but_incomplete.status_code, 409)

        settlement.status = CommissionSettlement.Status.APPROVED
        settlement.save(update_fields=["status", "updated_at"])
        self.client.force_authenticate(finance_user)
        denied_pay = self.client.post(
            f"/api/v1/commission-settlements/{settlement.pk}/pay/", {}, format="json"
        )
        self.assertEqual(denied_pay.status_code, 403)
        cashier = get_user_model().objects.create_user("commission-cashier", password="test-pass-123")
        cashier.groups.add(self.roles[CASHIER])
        self.client.force_authenticate(cashier)
        allowed_but_no_request = self.client.post(
            f"/api/v1/commission-settlements/{settlement.pk}/pay/", {}, format="json"
        )
        self.assertEqual(allowed_but_no_request.status_code, 409)


class UserRoleAdministrationTests(APITestCase):
    def setUp(self):
        self.roles = ensure_erp_roles()
        self.admin = get_user_model().objects.create_user("erp-admin", password="test-pass-123")
        self.admin.groups.add(self.roles[ADMIN])
        self.client.force_authenticate(self.admin)

    def test_admin_can_create_user_assign_role_and_reset_password(self):
        created = self.client.post("/api/v1/admin-users/", {
            "username": "sales-agent", "password": "temporary-123",
            "role_ids": [self.roles[SALES].pk], "is_active": True,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["role_names"], [SALES])
        reset = self.client.post(
            f"/api/v1/admin-users/{created.data['id']}/reset-password/",
            {"password": "replacement-123"}, format="json",
        )
        self.assertEqual(reset.status_code, 200, reset.data)
        self.assertTrue(get_user_model().objects.get(pk=created.data["id"]).check_password("replacement-123"))

    def test_non_admin_cannot_open_user_management(self):
        self.admin.groups.set([self.roles[SALES]])
        denied = self.client.get("/api/v1/admin-users/")
        self.assertEqual(denied.status_code, 403)

    def test_current_user_cannot_be_disabled(self):
        response = self.client.patch(
            f"/api/v1/admin-users/{self.admin.pk}/", {"is_active": False}, format="json"
        )
        self.assertEqual(response.status_code, 400)
