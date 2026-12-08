from datetime import date

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework.test import APIClient

from catalog.models import ExternalProductIdentifier, Product, Supplier
from integrations.models import PIWorkbenchRecord, PIWorkbenchRecordRevision
from inventory.models import StockMovement
from purchasing.models import InboundShipment, InboundShipmentLine, PurchaseOrder, PurchaseOrderLine


class PIWorkbenchSyncTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            username="pi-sync-test", email="pi-sync-test@example.invalid", password="test-pass-123"
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = "/api/v1/integrations/pi/workbench-sync/"
        self.product = Product.objects.create(sku="ERP-SKU-1", ean="8050000000209", name_zh="Test")
        self.other_product = Product.objects.create(sku="ERP-SKU-2", name_zh="Other")
        self.supplier = Supplier.objects.create(code="SUP-1", name="Supplier One")
        self.order = PurchaseOrder.objects.create(
            number="PO-PI-1", supplier=self.supplier, order_date=date(2026, 12, 8)
        )
        self.order_line = PurchaseOrderLine.objects.create(
            order=self.order, product=self.product, quantity=10, unit_price=2
        )

    def test_exact_product_and_purchase_line_ids_are_linked_idempotently(self):
        payload = {"records": [
            {"entity": "product", "sourceId": "PI-PRODUCT-1",
             "erpProductId": self.product.pk, "data": {"sku": "legacy-code"}},
            {"entity": "pi", "sourceId": "PI-1", "erpSupplierId": self.supplier.pk, "data": {"piNo": "PI-1"}},
            {"entity": "pi_line", "sourceId": "PI-L1", "parentId": "PI-1",
             "erpProductId": self.product.pk, "erpPurchaseOrderLineId": self.order_line.pk,
             "data": {"quantity": 10, "sku": "legacy-code"}},
        ]}

        first = self.client.post(self.url, payload, format="json")
        retry = self.client.post(self.url, payload, format="json")

        self.assertEqual(first.status_code, 200, first.data)
        self.assertTrue(first.data["results"][2]["created"])
        self.assertEqual(retry.status_code, 200)
        self.assertFalse(retry.data["results"][2]["created"])
        self.assertFalse(retry.data["results"][2]["changed"])
        line = PIWorkbenchRecord.objects.get(entity="pi_line", source_id="PI-L1")
        self.assertEqual(line.product_id, self.product.pk)
        self.assertEqual(line.purchase_order_line_id, self.order_line.pk)
        self.assertEqual(PIWorkbenchRecordRevision.objects.filter(record=line).count(), 1)

    def test_product_name_cannot_substitute_for_erp_product_id(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-1", "data": {"productName": "Test"}
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_mismatched_purchase_line_product_is_rejected(self):
        self.client.post(self.url, {"records": [{
            "entity": "pi", "sourceId": "PI-2", "erpSupplierId": self.supplier.pk, "data": {}
        }]}, format="json")
        response = self.client.post(self.url, {"records": [{
            "entity": "pi_line", "sourceId": "PI-L2", "parentId": "PI-2",
            "erpProductId": self.other_product.pk, "erpPurchaseOrderLineId": self.order_line.pk,
            "data": {"quantity": 2},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.filter(source_id="PI-L2").exists())

    def test_exact_sea_line_links_do_not_post_inventory(self):
        self.client.post(self.url, {"records": [
            {"entity": "pi", "sourceId": "PI-SEA", "erpSupplierId": self.supplier.pk, "data": {}},
            {"entity": "pi_line", "sourceId": "PI-SEA-L1", "parentId": "PI-SEA",
             "erpProductId": self.product.pk, "data": {"quantity": 8}},
        ]}, format="json")
        shipment = InboundShipment.objects.create(reference="IN-SEA-1", container_number="CONT-1")
        shipment_line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=8
        )
        payload = {"records": [
            {"entity": "sea_shipment", "sourceId": "SEA-1", "erpInboundShipmentId": shipment.pk, "data": {"containerNo": "CONT-1"}},
            {"entity": "sea_line", "sourceId": "SEA-L1", "parentId": "SEA-1", "erpProductId": self.product.pk,
             "erpInboundShipmentLineId": shipment_line.pk, "matchedPiLineIds": ["PI-SEA-L1"],
             "data": {"quantity": 8}},
        ]}

        first = self.client.post(self.url, payload, format="json")
        retry = self.client.post(self.url, payload, format="json")

        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(retry.status_code, 200)
        sea_line = PIWorkbenchRecord.objects.get(entity="sea_line", source_id="SEA-L1")
        self.assertEqual(sea_line.matched_pi_lines.get().source_id, "PI-SEA-L1")
        self.assertEqual(sea_line.inbound_shipment_line_id, shipment_line.pk)
        self.assertEqual(StockMovement.objects.count(), 0)
        self.assertEqual(shipment_line.received_quantity, 0)

    def test_changed_source_snapshot_keeps_previous_revision(self):
        first = {"records": [{"entity": "demand", "sourceId": "D-REV",
                              "erpProductId": self.product.pk, "data": {"quantity": 1}}]}
        changed = {"records": [{"entity": "demand", "sourceId": "D-REV",
                                "erpProductId": self.product.pk, "data": {"quantity": 2}}]}
        self.client.post(self.url, first, format="json")
        response = self.client.post(self.url, changed, format="json")

        self.assertEqual(response.status_code, 200)
        record = PIWorkbenchRecord.objects.get(entity="demand", source_id="D-REV")
        self.assertEqual(record.source_payload["data"]["quantity"], 2)
        self.assertEqual(record.revisions.count(), 2)
        self.assertEqual(record.revisions.first().source_payload["data"]["quantity"], 1)

    def test_external_identifiers_are_unique_by_exact_kind_and_value(self):
        ExternalProductIdentifier.objects.create(
            product=self.product, kind="legacy_sku", value="OLD-1", source_system="pi"
        )
        with self.assertRaises(ValidationError):
            ExternalProductIdentifier.objects.create(
                product=self.other_product, kind="legacy_sku", value="OLD-1", source_system="pi"
            )

    def test_external_identifier_api_requires_supplier_for_supplier_sku(self):
        response = self.client.post("/api/v1/product-identifiers/", {
            "product": self.product.pk, "kind": "supplier_sku", "value": "SUP-ITEM-1",
        }, format="json")
        self.assertEqual(response.status_code, 400)

        response = self.client.post("/api/v1/product-identifiers/", {
            "product": self.product.pk, "supplier": self.supplier.pk,
            "kind": "supplier_sku", "value": "SUP-ITEM-1", "source_system": "pi",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["product_sku"], self.product.sku)
