from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from .models import WmsOfflineUpload


class WmsOfflineUploadSyncTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            username="wms-sync-test", email="wms-sync-test@example.invalid", password="test-pass-123"
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = "/api/v1/integrations/wms/count-uploads/"
        self.payload = {
            "uploadId": "UPLOAD-TEST-001",
            "warehouseCode": "MAIN",
            "sessionCode": "COUNT-TEST-01",
            "deviceId": "PDA-01",
            "operatorName": "Operator",
            "uploadedAt": "2026-12-08T10:00:00Z",
            "items": [{
                "barcode": "8050000000100",
                "quantityMinor": 125,
                "decimalScale": 1,
                "matchStatus": "matched",
                "productReference": "SKU-1",
                "productName": "Test product",
            }],
        }

    def test_upload_is_stored_once_and_exact_retry_is_idempotent(self):
        first = self.client.post(self.url, self.payload, format="json")
        retry = self.client.post(self.url, self.payload, format="json")

        self.assertEqual(first.status_code, 201)
        self.assertEqual(retry.status_code, 200)
        self.assertTrue(retry.data["duplicate"])
        self.assertEqual(WmsOfflineUpload.objects.count(), 1)
        self.assertEqual(WmsOfflineUpload.objects.get().payload["items"][0]["quantityMinor"], 125)

    def test_reused_upload_id_with_changed_payload_is_rejected(self):
        self.client.post(self.url, self.payload, format="json")
        changed = {**self.payload, "items": [{**self.payload["items"][0], "quantityMinor": 126}]}

        response = self.client.post(self.url, changed, format="json")

        self.assertEqual(response.status_code, 409)
        self.assertEqual(WmsOfflineUpload.objects.count(), 1)

    def test_unauthenticated_upload_is_rejected(self):
        self.client.force_authenticate(None)

        response = self.client.post(self.url, self.payload, format="json")

        self.assertEqual(response.status_code, 401)
