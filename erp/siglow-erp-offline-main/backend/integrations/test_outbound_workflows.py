from datetime import date
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework.test import APITestCase

from catalog.models import Customer, CustomerAddress, Product, Supplier
from finance.models import PaymentRequest, SupplierInvoice
from integrations.models import ConnectorConfig, IntegrationJob, IntegrationReceipt
from inventory.models import InventoryLocation, SalesReturn, SalesReturnLine
from purchasing.models import PurchaseOrder
from sales.models import CreditNote, CreditNoteLine, FiscalXmlArchive, SalesInvoice, SalesInvoiceLine, SalesOrder


class OutboundWorkflowTests(APITestCase):
    def setUp(self):
        self.temp_directory = TemporaryDirectory()
        self.addCleanup(self.temp_directory.cleanup)
        self.media_settings = override_settings(
            MEDIA_ROOT=Path(self.temp_directory.name) / "media",
        )
        self.media_settings.enable()
        self.addCleanup(self.media_settings.disable)
        self.user = get_user_model().objects.create_superuser("flow-admin", "flow@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(
            code="FLOW-C", name="Flow customer", market="italian", email="buyer@example.com",
            vat_number="12345678901", fiscal_code="12345678901", recipient_code="ABC1234",
        )
        CustomerAddress.objects.create(
            customer=self.customer, code="BILL", name="Billing", address_type="billing",
            address_line="Via Roma 1", postal_code="20100", city="Milano", province="MI",
            country="IT", is_default=True,
        )
        ConnectorConfig.objects.create(
            connector="sdi", display_name="SDI", mode="manual", active=True,
            settings={"issuer": {
                "country_code": "IT", "vat_number": "01234567890", "fiscal_code": "01234567890",
                "name": "SIGLOW S.R.L.", "tax_regime": "RF01", "address": "Via Test 1",
                "postal_code": "20100", "city": "Milano", "province": "MI", "country": "IT",
            }},
        )
        self.product = Product.objects.create(sku="FLOW-P", name_zh="Flow product")
        self.supplier = Supplier.objects.create(code="FLOW-S", name="Flow supplier", email="supplier@example.com")

    def test_receipt_register_is_read_only_and_live_manual_verification_requires_evidence(self):
        ConnectorConfig.objects.create(
            connector="email", display_name="Email", mode="live", active=True,
        )
        job = IntegrationJob.objects.create(
            number="JOB-LIVE-RECEIPT-1", connector="email", operation="send_email",
            direction=IntegrationJob.Direction.OUTBOUND, entity_type="OutboundEmail", entity_id="1",
            status=IntegrationJob.Status.WAITING_RECEIPT, created_by=self.user,
        )
        payload = {
            "job": job.pk, "receipt_type": "EMAIL", "status": "delivered",
            "external_reference": "SMTP-DELIVERY-1", "received_at": "2026-11-25T10:00:00+08:00",
        }

        generic_create = self.client.post("/api/v1/integration-receipts/", payload, format="json")
        self.assertEqual(generic_create.status_code, 405)

        missing_evidence = self.client.post(
            f"/api/v1/integration-jobs/{job.pk}/record-receipt/", payload, format="json",
        )
        self.assertEqual(missing_evidence.status_code, 409)

        receipt_file = SimpleUploadedFile(
            "delivery-receipt.eml", b"Message-ID: <delivery-1@example.com>\nStatus: delivered\n",
            content_type="message/rfc822",
        )
        accepted = self.client.post(
            f"/api/v1/integration-jobs/{job.pk}/record-receipt/",
            {**payload, "file": receipt_file}, format="multipart",
        )
        self.assertEqual(accepted.status_code, 201, accepted.data)
        job.refresh_from_db()
        self.assertEqual(job.status, IntegrationJob.Status.SUCCEEDED)
        receipt = IntegrationReceipt.objects.get(job=job)
        self.assertEqual(receipt.payload["receipt_source"], "manual_evidence")
        self.assertEqual(receipt.payload["verified_by"], self.user.username)
        self.assertTrue(receipt.file.name.endswith("delivery-receipt.eml"))

    def test_invoice_sdi_job_requires_issued_invoice_and_receipt_closes_job(self):
        invoice = SalesInvoice.objects.create(
            number="INV-FLOW-1", customer=self.customer, invoice_date=date.today(),
            currency="EUR", status=SalesInvoice.Status.DRAFT,
        )
        blocked = self.client.post(f"/api/v1/sales-invoices/{invoice.pk}/prepare-sdi/", {}, format="json")
        self.assertEqual(blocked.status_code, 409)

        invoice.status = SalesInvoice.Status.ISSUED
        invoice.save(update_fields=["status"])
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, description="Product", quantity=1,
            unit_price=Decimal("10.00"), vat_rate=Decimal("22.00"),
        )
        created = self.client.post(f"/api/v1/sales-invoices/{invoice.pk}/prepare-sdi/", {}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        job = IntegrationJob.objects.get(pk=created.data["id"])
        self.assertEqual(job.connector, "sdi")
        self.assertEqual(job.status, IntegrationJob.Status.DRAFT)
        archive = FiscalXmlArchive.objects.get(pk=job.request_payload["fiscal_xml"]["archive_id"])
        xml = bytes(archive.content).decode("utf-8")
        self.assertIn("TD01", xml)
        self.assertIn("FPR12", xml)
        self.assertEqual(job.request_payload["fiscal_xml"]["sha256"], archive.sha256)

        self.client.post(f"/api/v1/integration-jobs/{job.pk}/mark-ready/", {}, format="json")
        self.client.post(f"/api/v1/integration-jobs/{job.pk}/record-manual-send/", {
            "manual_reference": "SDI-UPLOAD-INV-FLOW-1",
        }, format="json")
        receipt = self.client.post(f"/api/v1/integration-jobs/{job.pk}/record-receipt/", {
            "receipt_type": "SDI", "status": "accepted", "external_reference": "SDI-INV-1",
            "received_at": "2026-11-17T10:00:00+08:00",
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        job.refresh_from_db()
        invoice.refresh_from_db()
        self.assertEqual(job.status, IntegrationJob.Status.SUCCEEDED)
        self.assertEqual(invoice.sdi_status, SalesInvoice.SdiStatus.DELIVERED)
        self.assertEqual(IntegrationReceipt.objects.filter(job=job).count(), 1)

    def test_credit_note_sdi_job_links_original_invoice_and_receipt_status(self):
        order = SalesOrder.objects.create(
            number="SO-CN-FLOW", customer=self.customer, order_date=date.today(), status=SalesOrder.Status.CONFIRMED,
        )
        invoice = SalesInvoice.objects.create(
            number="INV-CN-FLOW", customer=self.customer, order=order, invoice_date=date.today(),
            currency="EUR", status=SalesInvoice.Status.ISSUED,
        )
        invoice_line = SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, description="Returned product", quantity=1,
            unit_price=Decimal("10.00"), vat_rate=Decimal("22.00"),
        )
        sales_return = SalesReturn.objects.create(
            number="SR-CN-FLOW", customer=self.customer, sales_order=order, sales_invoice=invoice,
            destination_location=InventoryLocation.objects.create(code="CN-RETURN", name="Return", kind="internal"),
            reason="Return", status=SalesReturn.Status.INSPECTED,
        )
        credit_note = CreditNote.objects.create(
            number="CN-FLOW-1", customer=self.customer, sales_return=sales_return, invoice=invoice, order=order,
            issue_date=date.today(), currency="EUR", status=CreditNote.Status.ISSUED, reason="Return",
        )
        return_line = SalesReturnLine.objects.create(
            sales_return=sales_return, product=self.product, invoice_line=invoice_line, quantity=1,
        )
        CreditNoteLine.objects.create(
            credit_note=credit_note, return_line=return_line, invoice_line=invoice_line,
            product=self.product, description="Returned product", quantity=1,
            unit_price=Decimal("10.00"), vat_rate=Decimal("22.00"),
        )
        created = self.client.post(f"/api/v1/credit-notes/{credit_note.pk}/prepare-sdi/", {}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        job = IntegrationJob.objects.get(pk=created.data["id"])
        self.assertEqual(job.request_payload["original_invoice_number"], invoice.number)
        archive = FiscalXmlArchive.objects.get(pk=job.request_payload["fiscal_xml"]["archive_id"])
        self.assertIn("TD04", bytes(archive.content).decode("utf-8"))
        credit_note.refresh_from_db()
        self.assertEqual(credit_note.sdi_status, SalesInvoice.SdiStatus.READY)
        self.client.post(f"/api/v1/integration-jobs/{job.pk}/mark-ready/", {}, format="json")
        self.client.post(f"/api/v1/integration-jobs/{job.pk}/record-manual-send/", {
            "manual_reference": "SDI-UPLOAD-CN-FLOW-1",
        }, format="json")
        receipt = self.client.post(f"/api/v1/integration-jobs/{job.pk}/record-receipt/", {
            "receipt_type": "SDI", "status": "rejected", "message": "Invalid VAT",
            "external_reference": "SDI-CN-1", "received_at": "2026-11-21T10:00:00+08:00",
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        credit_note.refresh_from_db()
        self.assertEqual(credit_note.sdi_status, SalesInvoice.SdiStatus.REJECTED)
        self.assertEqual(credit_note.sdi_external_id, "SDI-CN-1")
        self.assertEqual(credit_note.sdi_last_error, "Invalid VAT")

    def test_purchase_order_and_payment_request_create_auditable_jobs(self):
        order = PurchaseOrder.objects.create(
            number="PO-FLOW-1", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.CONFIRMED,
        )
        po_result = self.client.post(f"/api/v1/purchase-orders/{order.pk}/prepare-supplier-email/", {}, format="json")
        self.assertEqual(po_result.status_code, 201, po_result.data)
        self.assertEqual(po_result.data["connector"], "email")

        supplier_invoice = SupplierInvoice.objects.create(
            number="SI-FLOW-1", supplier=self.supplier, invoice_date=date.today(),
            total_amount=Decimal("100.00"), status=SupplierInvoice.Status.APPROVED,
        )
        payment_request = PaymentRequest.objects.create(
            number="PR-FLOW-1", supplier_invoice=supplier_invoice,
            requested_amount=Decimal("100.00"), requested_date=date.today(),
            status=PaymentRequest.Status.PENDING,
        )
        pay_result = self.client.post(f"/api/v1/payment-requests/{payment_request.pk}/prepare-dingtalk/", {}, format="json")
        self.assertEqual(pay_result.status_code, 201, pay_result.data)
        self.assertEqual(pay_result.data["connector"], "dingtalk")
        self.assertEqual(IntegrationJob.objects.count(), 2)
