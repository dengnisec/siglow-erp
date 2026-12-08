from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from catalog.models import Supplier
from finance.models import CashbookEntry, PaymentRequest, SupplierInvoice, SupplierPayment


class PayablesWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("finance-admin", "finance@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.supplier = Supplier.objects.create(code="PAY-S", name="Pay supplier")
        self.other_supplier = Supplier.objects.create(code="PAY-X", name="Other supplier")
        self.invoice = SupplierInvoice.objects.create(
            number="SUP-INV-1", supplier=self.supplier, invoice_date=date.today(),
            total_amount=Decimal("100.00"), status=SupplierInvoice.Status.APPROVED,
        )

    def test_approved_request_payment_closes_all_three_records_and_posts_cashbook(self):
        request_item = PaymentRequest.objects.create(
            number="PAY-REQ-1", supplier_invoice=self.invoice, requested_amount=Decimal("100.00"),
            requested_date=date.today(), status=PaymentRequest.Status.APPROVED,
        )
        result = self.client.post("/api/v1/supplier-payments/", {
            "number": "PAY-1", "supplier": self.supplier.pk, "payment_request": request_item.pk,
            "payment_date": str(date.today()), "amount": "100.00", "currency": "EUR",
            "method": "bank", "reference": "BANK-1",
            "allocations": [{"supplier_invoice": self.invoice.pk, "amount": "100.00"}],
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        self.invoice.refresh_from_db()
        request_item.refresh_from_db()
        self.assertEqual(self.invoice.status, SupplierInvoice.Status.PAID)
        self.assertEqual(request_item.status, PaymentRequest.Status.PAID)
        self.assertTrue(CashbookEntry.objects.filter(reference_type="SupplierPayment", posted=True).exists())
        self.assertEqual(SupplierPayment.objects.count(), 1)

    def test_payment_rejects_cross_supplier_and_over_allocation(self):
        other_invoice = SupplierInvoice.objects.create(
            number="SUP-INV-X", supplier=self.other_supplier, invoice_date=date.today(),
            total_amount=Decimal("40.00"), status=SupplierInvoice.Status.APPROVED,
        )
        cross = self.client.post("/api/v1/supplier-payments/", {
            "number": "PAY-X", "supplier": self.supplier.pk, "payment_date": str(date.today()),
            "amount": "40.00", "currency": "EUR", "method": "bank",
            "allocations": [{"supplier_invoice": other_invoice.pk, "amount": "40.00"}],
        }, format="json")
        self.assertEqual(cross.status_code, 400, cross.data)

        excessive = self.client.post("/api/v1/supplier-payments/", {
            "number": "PAY-OVER", "supplier": self.supplier.pk, "payment_date": str(date.today()),
            "amount": "120.00", "currency": "EUR", "method": "bank",
            "allocations": [{"supplier_invoice": self.invoice.pk, "amount": "120.00"}],
        }, format="json")
        self.assertEqual(excessive.status_code, 400, excessive.data)

    def test_large_payment_request_requires_two_distinct_approvals(self):
        requester = get_user_model().objects.create_superuser("requester", password="pass")
        approver_one = get_user_model().objects.create_superuser("approver-one", password="pass")
        approver_two = get_user_model().objects.create_superuser("approver-two", password="pass")
        invoice = SupplierInvoice.objects.create(
            number="SUP-INV-LARGE", supplier=self.supplier, invoice_date=date.today(),
            total_amount=Decimal("15000.00"), currency="EUR", status=SupplierInvoice.Status.APPROVED,
        )
        request_item = PaymentRequest.objects.create(
            number="PAY-REQ-LARGE", supplier_invoice=invoice, requested_amount=Decimal("15000.00"),
            requested_date=date.today(), requested_by=requester,
        )
        self.client.force_authenticate(requester)
        submitted = self.client.post(f"/api/v1/payment-requests/{request_item.pk}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        self.assertEqual(submitted.data["required_approvals"], 2)
        self.client.force_authenticate(approver_one)
        first = self.client.post(
            f"/api/v1/payment-requests/{request_item.pk}/approve/", {"review_note": "Finance approved"}, format="json"
        )
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data["status"], PaymentRequest.Status.PENDING)
        self.assertEqual(first.data["approval_count"], 1)
        self.client.force_authenticate(approver_two)
        second = self.client.post(
            f"/api/v1/payment-requests/{request_item.pk}/approve/", {"review_note": "Director approved"}, format="json"
        )
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(second.data["status"], PaymentRequest.Status.APPROVED)
        self.assertEqual(second.data["approval_count"], 2)
