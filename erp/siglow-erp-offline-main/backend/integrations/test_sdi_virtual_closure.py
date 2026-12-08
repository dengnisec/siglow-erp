from datetime import date, datetime
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from catalog.models import Customer, CustomerAddress, Product
from core.models import AuditEvent
from integrations.models import ConnectorConfig, IntegrationJob, IntegrationReceipt
from integrations.services import mark_integration_job_submitted, record_integration_receipt
from inventory.models import InventoryLocation, SalesReturn, SalesReturnLine
from sales.models import (
    CreditNote,
    CreditNoteLine,
    FiscalXmlArchive,
    SalesInvoice,
    SalesInvoiceLine,
    SalesOrder,
)


class SdiVirtualClosureTests(APITestCase):
    """Isolated future-readiness UAT; no real SDI endpoint is contacted."""

    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            "sdi-virtual-admin", "sdi-virtual@example.com", "pass"
        )
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(
            code="SDI-VIRTUAL-C",
            name="Virtual SDI customer",
            market="italian",
            email="virtual-buyer@example.invalid",
            vat_number="12345678901",
            fiscal_code="12345678901",
            recipient_code="ABC1234",
        )
        CustomerAddress.objects.create(
            customer=self.customer,
            code="BILL",
            name="Virtual billing",
            address_type="billing",
            address_line="Via Virtuale 1",
            postal_code="20100",
            city="Milano",
            province="MI",
            country="IT",
            is_default=True,
        )
        self.connector = ConnectorConfig.objects.create(
            connector="sdi",
            display_name="SDI virtual gateway",
            mode=ConnectorConfig.Mode.MANUAL,
            active=True,
            settings={
                "issuer": {
                    "country_code": "IT",
                    "vat_number": "01234567890",
                    "fiscal_code": "01234567890",
                    "name": "SIGLOW S.R.L.",
                    "tax_regime": "RF01",
                    "address": "Via Test 1",
                    "postal_code": "20100",
                    "city": "Milano",
                    "province": "MI",
                    "country": "IT",
                }
            },
        )
        self.product = Product.objects.create(sku="SDI-VIRTUAL-P", name_zh="Virtual product")

    def _invoice(self, number="INV-SDI-VIRTUAL-1"):
        invoice = SalesInvoice.objects.create(
            number=number,
            customer=self.customer,
            invoice_date=date(2026, 11, 24),
            operation_date=date(2026, 11, 24),
            currency="EUR",
            status=SalesInvoice.Status.ISSUED,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice,
            product=self.product,
            description="Virtual product",
            quantity=1,
            unit_price=Decimal("10.00"),
            vat_rate=Decimal("22.00"),
        )
        return invoice

    def _prepare_and_ready(self, invoice):
        prepared = self.client.post(
            f"/api/v1/sales-invoices/{invoice.pk}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(prepared.status_code, 201, prepared.data)
        job = IntegrationJob.objects.get(pk=prepared.data["id"])
        ready = self.client.post(
            f"/api/v1/integration-jobs/{job.pk}/mark-ready/", {}, format="json"
        )
        self.assertEqual(ready.status_code, 200, ready.data)
        job.refresh_from_db()
        return job

    def test_invoice_rejection_correction_resubmission_and_acceptance_close_loop(self):
        invoice = self._invoice()
        first_job = self._prepare_and_ready(invoice)
        first_archive = FiscalXmlArchive.objects.get(
            pk=first_job.request_payload["fiscal_xml"]["archive_id"]
        )

        submitted = self.client.post(
            f"/api/v1/integration-jobs/{first_job.pk}/record-manual-send/",
            {"manual_reference": "SDI-VIRTUAL-SUBMIT-1"},
            format="json",
        )
        self.assertEqual(submitted.status_code, 200, submitted.data)
        invoice.refresh_from_db()
        self.assertEqual(invoice.sdi_status, SalesInvoice.SdiStatus.SENT)
        self.assertIsNotNone(invoice.sdi_submitted_at)

        rejected = self.client.post(
            f"/api/v1/integration-jobs/{first_job.pk}/record-receipt/",
            {
                "receipt_type": "SDI",
                "status": "rejected",
                "message": "Virtual recipient code rejection",
                "external_reference": "SDI-VIRTUAL-RCPT-REJECT-1",
                "received_at": "2026-11-25T10:00:00+08:00",
            },
            format="json",
        )
        self.assertEqual(rejected.status_code, 201, rejected.data)
        invoice.refresh_from_db()
        self.assertEqual(invoice.sdi_status, SalesInvoice.SdiStatus.REJECTED)
        self.assertEqual(invoice.sdi_external_id, "SDI-VIRTUAL-RCPT-REJECT-1")

        self.customer.recipient_code = "XYZ9876"
        self.customer.save(update_fields=["recipient_code", "updated_at"])
        second_job = self._prepare_and_ready(invoice)
        second_archive = FiscalXmlArchive.objects.get(
            pk=second_job.request_payload["fiscal_xml"]["archive_id"]
        )
        invoice.refresh_from_db()
        self.assertEqual(second_archive.version, first_archive.version + 1)
        self.assertNotEqual(second_archive.sha256, first_archive.sha256)
        self.assertEqual(invoice.sdi_status, SalesInvoice.SdiStatus.READY)
        self.assertEqual(invoice.sdi_external_id, "")
        self.assertEqual(invoice.sdi_last_error, "")
        self.assertIsNone(invoice.sdi_receipt_at)

        duplicate_prepare = self.client.post(
            f"/api/v1/sales-invoices/{invoice.pk}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(duplicate_prepare.status_code, 409)

        mark_integration_job_submitted(
            job=second_job,
            user=self.user,
            external_reference="SDI-GATEWAY-SUBMIT-2",
            response_payload={"submission_channel": "virtual-live-worker"},
        )
        accepted = record_integration_receipt(
            job=second_job,
            user=self.user,
            receipt_type="SDI",
            status="accepted",
            external_reference="SDI-VIRTUAL-RCPT-ACCEPT-2",
            received_at=timezone.make_aware(datetime(2026, 11, 25, 10, 5)),
            payload={"source": "virtual-sdi-worker"},
        )
        invoice.refresh_from_db()
        second_job.refresh_from_db()
        self.assertEqual(accepted.status, "accepted")
        self.assertEqual(second_job.status, IntegrationJob.Status.SUCCEEDED)
        self.assertEqual(invoice.sdi_status, SalesInvoice.SdiStatus.DELIVERED)
        self.assertEqual(invoice.sdi_external_id, "SDI-VIRTUAL-RCPT-ACCEPT-2")
        self.assertEqual(IntegrationReceipt.objects.filter(job__entity_id=str(invoice.pk)).count(), 2)
        self.assertEqual(
            AuditEvent.objects.filter(
                entity_type="IntegrationJob", action="integration.job.submitted"
            ).count(),
            2,
        )
        self.assertEqual(
            AuditEvent.objects.filter(
                entity_type="IntegrationJob", action="integration.receipt.recorded"
            ).count(),
            2,
        )

    def test_credit_note_links_original_invoice_and_prevents_parallel_submission(self):
        order = SalesOrder.objects.create(
            number="SO-SDI-VIRTUAL-CN",
            customer=self.customer,
            order_date=date(2026, 11, 24),
            status=SalesOrder.Status.CONFIRMED,
        )
        invoice = self._invoice("INV-SDI-VIRTUAL-CN")
        invoice.order = order
        invoice.save(update_fields=["order", "updated_at"])
        invoice_line = invoice.lines.get()
        sales_return = SalesReturn.objects.create(
            number="SR-SDI-VIRTUAL-CN",
            customer=self.customer,
            sales_order=order,
            sales_invoice=invoice,
            destination_location=InventoryLocation.objects.create(
                code="SDI-VIRTUAL-RETURN", name="Virtual return", kind="internal"
            ),
            reason="Virtual return",
            status=SalesReturn.Status.INSPECTED,
        )
        return_line = SalesReturnLine.objects.create(
            sales_return=sales_return,
            product=self.product,
            invoice_line=invoice_line,
            quantity=1,
        )
        credit_note = CreditNote.objects.create(
            number="CN-SDI-VIRTUAL-1",
            customer=self.customer,
            sales_return=sales_return,
            invoice=invoice,
            order=order,
            issue_date=date(2026, 11, 25),
            currency="EUR",
            status=CreditNote.Status.ISSUED,
            reason="Virtual return",
        )
        CreditNoteLine.objects.create(
            credit_note=credit_note,
            return_line=return_line,
            invoice_line=invoice_line,
            product=self.product,
            description="Virtual returned product",
            quantity=1,
            unit_price=Decimal("10.00"),
            vat_rate=Decimal("22.00"),
        )

        prepared = self.client.post(
            f"/api/v1/credit-notes/{credit_note.pk}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(prepared.status_code, 201, prepared.data)
        job = IntegrationJob.objects.get(pk=prepared.data["id"])
        self.assertEqual(job.request_payload["original_invoice_number"], invoice.number)
        archive = FiscalXmlArchive.objects.get(pk=job.request_payload["fiscal_xml"]["archive_id"])
        xml = bytes(archive.content).decode("utf-8")
        self.assertIn("TD04", xml)
        self.assertIn(invoice.number, xml)

        parallel = self.client.post(
            f"/api/v1/credit-notes/{credit_note.pk}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(parallel.status_code, 409)
        self.client.post(f"/api/v1/integration-jobs/{job.pk}/mark-ready/", {}, format="json")
        mark_integration_job_submitted(
            job=job,
            user=self.user,
            external_reference="SDI-GATEWAY-CN-1",
            response_payload={"submission_channel": "virtual-live-worker"},
        )
        record_integration_receipt(
            job=job,
            user=self.user,
            receipt_type="SDI",
            status="accepted",
            external_reference="SDI-VIRTUAL-CN-ACCEPT-1",
            received_at=timezone.make_aware(datetime(2026, 11, 25, 10, 10)),
        )
        credit_note.refresh_from_db()
        self.assertEqual(credit_note.sdi_status, SalesInvoice.SdiStatus.DELIVERED)
        self.assertEqual(credit_note.sdi_external_id, "SDI-VIRTUAL-CN-ACCEPT-1")
        delivered_duplicate = self.client.post(
            f"/api/v1/credit-notes/{credit_note.pk}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(delivered_duplicate.status_code, 409)

    def test_submission_deadlines_cover_immediate_and_deferred_invoices(self):
        immediate = self._invoice("INV-SDI-DEADLINE-IMMEDIATE")
        deferred = self._invoice("INV-SDI-DEADLINE-DEFERRED")
        deferred.sdi_document_type = SalesInvoice.SdiDocumentType.DEFERRED
        deferred.save(update_fields=["sdi_document_type", "updated_at"])
        self.assertEqual(immediate.sdi_submission_deadline, date(2026, 12, 6))
        self.assertEqual(deferred.sdi_submission_deadline, date(2026, 12, 15))

    def test_live_config_health_is_truthful_without_external_probe(self):
        self.connector.mode = ConnectorConfig.Mode.LIVE
        self.connector.endpoint = "https://sdi-gateway.example.invalid/api"
        self.connector.credential_reference = "vault://sdi/production"
        self.connector.save(update_fields=["mode", "endpoint", "credential_reference", "updated_at"])
        result = self.client.post(
            f"/api/v1/connector-configs/{self.connector.pk}/check/", {}, format="json"
        )
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["last_check_status"], "not_verified")
        self.assertIn("未授权", result.data["last_check_message"])
