from unittest.mock import patch

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from integrations.models import ConnectorConfig, IntegrationJob, OutboundEmail


class OutboundEmailWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("mail-admin", "admin@example.com", "pass")
        self.client.force_authenticate(self.user)

    def create_draft(self):
        result = self.client.post("/api/v1/outbound-emails/", {
            "entity_type": "quotation", "entity_id": "42", "document_number": "QT-42",
            "recipient_email": "buyer@example.com", "cc": [], "bcc": [], "language": "it",
            "subject": "Offerta QT-42", "body": "Gentile cliente, in allegato trova la nostra offerta.",
            "attachments": [{"label": "QT-42.pdf", "kind": "quotation_pdf"}],
            "context_snapshot": {"customer_name": "Example customer"},
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        return OutboundEmail.objects.get(pk=result.data["id"])

    def test_draft_prepares_auditable_job_without_external_send(self):
        email = self.create_draft()
        prepared = self.client.post(f"/api/v1/outbound-emails/{email.pk}/mark-ready/", {}, format="json")
        self.assertEqual(prepared.status_code, 200, prepared.data)
        email.refresh_from_db()
        self.assertEqual(email.status, OutboundEmail.Status.READY)
        self.assertIsNotNone(email.integration_job_id)
        self.assertEqual(email.integration_job.status, IntegrationJob.Status.READY)
        self.assertEqual(email.integration_job.request_payload["recipient"], "buyer@example.com")
        self.assertEqual(email.integration_job.attempt_count, 0)

    def test_manual_send_requires_reference_and_receipt_closes_email(self):
        email = self.create_draft()
        self.client.post(f"/api/v1/outbound-emails/{email.pk}/mark-ready/", {}, format="json")
        blocked = self.client.post(f"/api/v1/outbound-emails/{email.pk}/record-manual-send/", {}, format="json")
        self.assertEqual(blocked.status_code, 400)
        sent = self.client.post(f"/api/v1/outbound-emails/{email.pk}/record-manual-send/", {
            "manual_reference": "OUTLOOK-20261117-001",
        }, format="json")
        self.assertEqual(sent.status_code, 200, sent.data)
        email.refresh_from_db()
        self.assertEqual(email.status, OutboundEmail.Status.WAITING_RECEIPT)
        receipt = self.client.post(f"/api/v1/integration-jobs/{email.integration_job_id}/record-receipt/", {
            "receipt_type": "EMAIL", "external_reference": "DELIVERY-20261117-001",
            "status": "delivered", "received_at": "2026-11-17T10:00:00+08:00",
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        email.refresh_from_db()
        self.assertEqual(email.status, OutboundEmail.Status.SUCCEEDED)

        generic = self.client.post("/api/v1/integration-receipts/", {
            "job": email.integration_job_id, "receipt_type": "EMAIL",
            "external_reference": "FAKE", "status": "delivered",
            "received_at": "2026-11-17T10:00:00+08:00",
        }, format="json")
        self.assertEqual(generic.status_code, 405)

    def test_live_mode_cannot_be_falsely_recorded_as_manual_send(self):
        ConnectorConfig.objects.create(
            connector="email", display_name="Email", mode=ConnectorConfig.Mode.LIVE,
            endpoint="https://mail.example.com/api", credential_reference="vault/email", active=True,
        )
        email = self.create_draft()
        self.client.post(f"/api/v1/outbound-emails/{email.pk}/mark-ready/", {}, format="json")
        result = self.client.post(f"/api/v1/outbound-emails/{email.pk}/record-manual-send/", {
            "manual_reference": "SHOULD-NOT-PASS",
        }, format="json")
        self.assertEqual(result.status_code, 409)

    @patch("integrations.views.send_outbound_email", return_value={"status": "sent", "mailbox": "sales@example.com"})
    def test_smtp_submission_waits_for_delivery_receipt(self, mocked_send):
        """SMTP acceptance must not be presented as proof of delivery."""
        email = self.create_draft()
        self.client.post(f"/api/v1/outbound-emails/{email.pk}/mark-ready/", {}, format="json")
        result = self.client.post(f"/api/v1/outbound-emails/{email.pk}/send-online/", {}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        email.refresh_from_db()
        self.assertEqual(email.status, OutboundEmail.Status.WAITING_RECEIPT)
        self.assertEqual(email.integration_job.status, IntegrationJob.Status.WAITING_RECEIPT)
        self.assertEqual(email.integration_job.response_payload["submission"], "accepted_by_smtp")
        mocked_send.assert_called_once()
