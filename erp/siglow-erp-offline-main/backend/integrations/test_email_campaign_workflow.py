from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from integrations.models import EmailCampaign, OutboundEmail


class EmailCampaignWorkflowTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("campaign-admin", "campaign@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.campaign = EmailCampaign.objects.create(
            batch_key="BULK-TEST-001", name="Test campaign", status=EmailCampaign.Status.READY,
            subject_template="Hello", body_template="Body", recipient_count=1, created_by=self.user,
        )
        self.email = OutboundEmail.objects.create(
            entity_type="manual", entity_id="manual", recipient_email="buyer@example.com",
            subject="Hello", body="Body", status=OutboundEmail.Status.READY,
            campaign=self.campaign, created_by=self.user,
        )

    def test_pause_resume_and_cancel_are_auditable_internal_state_changes(self):
        response = self.client.post(f"/api/v1/email-campaigns/{self.campaign.id}/pause/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], EmailCampaign.Status.PAUSED)
        response = self.client.post(f"/api/v1/email-campaigns/{self.campaign.id}/resume/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], EmailCampaign.Status.READY)
        response = self.client.post(f"/api/v1/email-campaigns/{self.campaign.id}/cancel/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.email.refresh_from_db()
        self.assertEqual(self.email.status, OutboundEmail.Status.CANCELLED)
