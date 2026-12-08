from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from integrations.models import EmailTemplate, EmailThread, InboundEmail, MailboxAccount, OutboundEmail


class InboxWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("inbox-admin", "admin@example.com", "pass")
        self.client.force_authenticate(self.user)

    def create_inbound(self):
        response = self.client.post("/api/v1/inbound-emails/", {
            "from_email": "buyer@example.com",
            "from_name": "Example Buyer",
            "to": ["sales@siglow.example"],
            "cc": [],
            "subject": "RFQ for LED lamps",
            "body_text": "Please quote 1,000 pieces.",
            "attachments": [{"label": "rfq.pdf", "kind": "customer_attachment"}],
            "received_at": "2026-11-17T10:00:00+08:00",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return InboundEmail.objects.get(pk=response.data["id"])

    def test_manual_capture_creates_real_thread_and_read_state(self):
        email = self.create_inbound()
        self.assertEqual(email.source, InboundEmail.Source.MANUAL)
        self.assertEqual(email.thread.unread_count, 1)
        read = self.client.post(f"/api/v1/inbound-emails/{email.pk}/mark-read/", {}, format="json")
        self.assertEqual(read.status_code, 200, read.data)
        email.thread.refresh_from_db()
        self.assertEqual(email.thread.unread_count, 0)
        starred = self.client.post(f"/api/v1/inbound-emails/{email.pk}/toggle-star/", {}, format="json")
        self.assertTrue(starred.data["starred"])

    def test_reply_draft_is_linked_to_thread_without_sending(self):
        email = self.create_inbound()
        response = self.client.post(f"/api/v1/inbound-emails/{email.pk}/create-reply-draft/", {
            "language": "en", "subject": "Re: RFQ for LED lamps", "body": "Thank you. We are preparing the quotation.",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        outbound = OutboundEmail.objects.get(pk=response.data["id"])
        self.assertEqual(outbound.status, OutboundEmail.Status.DRAFT)
        self.assertEqual(outbound.thread_id, email.thread_id)
        self.assertEqual(outbound.in_reply_to_id, email.id)
        self.assertIsNone(outbound.integration_job_id)

    def test_offline_mailbox_sync_does_not_create_fake_messages(self):
        mailbox = MailboxAccount.objects.create(
            code="sales", name="Sales", email_address="sales@example.com",
            provider=MailboxAccount.Provider.MANUAL, mode=MailboxAccount.Mode.OFFLINE,
        )
        response = self.client.post(f"/api/v1/mailbox-accounts/{mailbox.pk}/sync/", {}, format="json")
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(InboundEmail.objects.count(), 0)
        self.assertEqual(EmailThread.objects.count(), 0)

    def test_template_patch_updates_existing_record(self):
        template = EmailTemplate.objects.create(
            code="editable_zh", name="可编辑模板", entity_type="quotation", language="zh",
            subject_template="旧主题", body_template="旧正文",
        )
        response = self.client.patch(f"/api/v1/email-templates/{template.pk}/", {
            "subject_template": "新主题 {{document_number}}",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        template.refresh_from_db()
        self.assertEqual(template.subject_template, "新主题 {{document_number}}")
