from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from core.models import AuditEvent
from integrations.models import EmailCampaign, EmailSuppression, IntegrationJob, OutboundEmail


class BulkOutboundEmailTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("bulk-admin", "bulk@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.payload = {
            "entity_type": "manual",
            "entity_id": "manual",
            "document_number": "BULK-DEMO",
            "language": "it",
            "subject": "Informazioni per {{customer_name}}",
            "body": "Gentile {{customer_name}}, codice {{recipient_code}}. Email: {{recipient_email}}",
            "body_html": "<p>Gentile <strong>{{customer_name}}</strong></p>",
            "cc": [],
            "bcc": [],
            "attachments": [],
            "context_snapshot": {"campaign": "demo"},
            "recipients": [
                {"email": "buyer-a@example.com", "name": "Buyer A", "code": "A01", "source": "customer", "source_id": 1},
                {"email": "buyer-b@example.com", "name": "Buyer B", "code": "B02", "source": "manual"},
            ],
        }

    def test_bulk_create_produces_independent_personalized_drafts(self):
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", self.payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["created_count"], 2)
        self.assertEqual(response.data["prepared_count"], 0)
        rows = list(OutboundEmail.objects.order_by("recipient_email"))
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0].recipient_email, "buyer-a@example.com")
        self.assertEqual(rows[0].subject, "Informazioni per Buyer A")
        self.assertIn("codice A01", rows[0].body)
        self.assertNotIn("buyer-b@example.com", rows[0].body)
        self.assertEqual(rows[0].context_snapshot["bulk_batch_key"], response.data["batch_key"])
        self.assertEqual(rows[0].status, OutboundEmail.Status.DRAFT)
        self.assertEqual(rows[0].body_html, "<p>Gentile <strong>Buyer A</strong></p>")
        self.assertEqual(EmailCampaign.objects.count(), 1)
        self.assertEqual(rows[0].campaign_id, EmailCampaign.objects.get().id)

    def test_prepare_creates_separate_ready_jobs_without_sending(self):
        payload = {**self.payload, "prepare": True}
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["prepared_count"], 2)
        self.assertEqual(OutboundEmail.objects.filter(status=OutboundEmail.Status.READY).count(), 2)
        self.assertEqual(IntegrationJob.objects.filter(status=IntegrationJob.Status.READY).count(), 2)
        self.assertTrue(all(job.attempt_count == 0 for job in IntegrationJob.objects.all()))
        self.assertTrue(AuditEvent.objects.filter(action="email.bulk.created", entity_id=response.data["batch_key"]).exists())

    def test_duplicate_addresses_are_removed_case_insensitively(self):
        payload = {**self.payload, "recipients": [
            self.payload["recipients"][0],
            {"email": "BUYER-A@example.com", "name": "Duplicate", "source": "manual"},
        ]}
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["created_count"], 1)
        self.assertEqual(response.data["duplicate_count"], 1)

    def test_suppressed_addresses_are_excluded_and_reported(self):
        EmailSuppression.objects.create(email="buyer-b@example.com", reason=EmailSuppression.Reason.OPT_OUT)
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", self.payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["created_count"], 1)
        self.assertEqual(response.data["suppressed_count"], 1)
        self.assertFalse(OutboundEmail.objects.filter(recipient_email="buyer-b@example.com").exists())

    def test_bulk_limit_and_invalid_address_are_rejected_without_partial_rows(self):
        too_many = {**self.payload, "recipients": [
            {"email": f"buyer-{index}@example.com", "name": str(index)} for index in range(101)
        ]}
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", too_many, format="json")
        self.assertEqual(response.status_code, 400)
        invalid = {**self.payload, "recipients": [{"email": "not-an-email", "name": "Invalid"}]}
        response = self.client.post("/api/v1/outbound-emails/bulk-create/", invalid, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(OutboundEmail.objects.count(), 0)
