from datetime import date
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.exceptions import ValidationError
from django.db import close_old_connections, connection
from django.test import TestCase
from django.test import TransactionTestCase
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
        self.other_supplier = Supplier.objects.create(code="SUP-2", name="Supplier Two")
        for product, suffix in ((self.product, "1"), (self.other_product, "2")):
            ExternalProductIdentifier.objects.create(product=product, kind="legacy_sku", value=f"PI-SKU-{suffix}")
            ExternalProductIdentifier.objects.create(product=product, kind="legacy_ean", value=f"PI-EAN-{suffix}")
            ExternalProductIdentifier.objects.create(
                product=product, supplier=self.supplier, kind="supplier_sku", value=f"SUP-ITEM-{suffix}"
            )
        self.order = PurchaseOrder.objects.create(
            number="PO-PI-1", supplier=self.supplier, order_date=date(2026, 12, 8)
        )
        self.order_line = PurchaseOrderLine.objects.create(
            order=self.order, product=self.product, quantity=10, unit_price=2
        )

    def test_exact_product_and_purchase_line_ids_are_linked_idempotently(self):
        payload = {"records": [
            {"entity": "product", "sourceId": "PI-PRODUCT-1",
             "erpProductId": self.product.pk,
             "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
             "data": {"sku": "PI-SKU-1"}},
            {"entity": "pi", "sourceId": "PI-1", "erpSupplierId": self.supplier.pk, "data": {"piNo": "PI-1"}},
            {"entity": "pi_line", "sourceId": "PI-L1", "parentId": "PI-1",
             "erpProductId": self.product.pk, "erpPurchaseOrderLineId": self.order_line.pk,
             "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
             "data": {"quantity": 10, "sku": "PI-SKU-1"}},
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
            "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-2"}],
            "data": {"quantity": 2, "sku": "PI-SKU-2"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.filter(source_id="PI-L2").exists())

    def test_exact_sea_line_links_do_not_post_inventory(self):
        pi_response = self.client.post(self.url, {"records": [
            {"entity": "pi", "sourceId": "PI-SEA", "erpSupplierId": self.supplier.pk, "data": {}},
            {"entity": "pi_line", "sourceId": "PI-SEA-L1", "parentId": "PI-SEA",
             "erpProductId": self.product.pk,
             "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
             "data": {"quantity": 8, "sku": "PI-SKU-1"}},
        ]}, format="json")
        self.assertEqual(pi_response.status_code, 200, pi_response.data)
        shipment = InboundShipment.objects.create(reference="IN-SEA-1", container_number="CONT-1")
        shipment_line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=8
        )
        payload = {"records": [
            {"entity": "sea_shipment", "sourceId": "SEA-1", "erpInboundShipmentId": shipment.pk, "data": {"containerNo": "CONT-1"}},
            {"entity": "sea_line", "sourceId": "SEA-L1", "parentId": "SEA-1", "erpProductId": self.product.pk,
             "externalIdentifiers": [{"kind": "legacy_ean", "value": "PI-EAN-1"}],
             "erpInboundShipmentLineId": shipment_line.pk, "matchedPiLineIds": ["PI-SEA-L1"],
             "data": {"quantity": 8, "barcode": "PI-EAN-1"}},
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

    def test_sea_line_requires_parent_container_to_reference_same_inbound_shipment(self):
        shipment = InboundShipment.objects.create(reference="IN-SEA-PARENT", container_number="CONT-PARENT")
        shipment_line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=8
        )
        response = self.client.post(self.url, {"records": [
            {"entity": "sea_shipment", "sourceId": "SEA-PARENT", "data": {"containerNo": "CONT-PARENT"}},
            {"entity": "sea_line", "sourceId": "SEA-PARENT-L1", "parentId": "SEA-PARENT",
             "erpProductId": self.product.pk, "erpInboundShipmentLineId": shipment_line.pk,
             "externalIdentifiers": [{"kind": "legacy_ean", "value": "PI-EAN-1"}],
             "data": {"quantity": 8, "barcode": "PI-EAN-1"}},
        ]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_container_cannot_be_remapped_while_linked_lines_use_another_inbound_shipment(self):
        first_shipment = InboundShipment.objects.create(reference="IN-SEA-FIRST", container_number="CONT-FIRST")
        second_shipment = InboundShipment.objects.create(reference="IN-SEA-SECOND", container_number="CONT-SECOND")
        shipment_line = InboundShipmentLine.objects.create(
            shipment=first_shipment, product=self.product, quantity=8
        )
        self.client.post(self.url, {"records": [
            {"entity": "sea_shipment", "sourceId": "SEA-REMAP",
             "erpInboundShipmentId": first_shipment.pk, "data": {"containerNo": "CONT-REMAP"}},
            {"entity": "sea_line", "sourceId": "SEA-REMAP-L1", "parentId": "SEA-REMAP",
             "erpProductId": self.product.pk, "erpInboundShipmentLineId": shipment_line.pk,
             "externalIdentifiers": [{"kind": "legacy_ean", "value": "PI-EAN-1"}],
             "data": {"quantity": 8, "barcode": "PI-EAN-1"}},
        ]}, format="json")

        response = self.client.post(self.url, {"records": [{
            "entity": "sea_shipment", "sourceId": "SEA-REMAP",
            "erpInboundShipmentId": second_shipment.pk, "data": {"containerNo": "CONT-REMAP"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        container = PIWorkbenchRecord.objects.get(entity="sea_shipment", source_id="SEA-REMAP")
        self.assertEqual(container.inbound_shipment_id, first_shipment.pk)

    def test_changed_source_snapshot_keeps_previous_revision(self):
        first = {"records": [{"entity": "demand", "sourceId": "D-REV",
                              "erpProductId": self.product.pk,
                              "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
                              "data": {"quantity": 1, "sku": "PI-SKU-1"}}]}
        changed = {"records": [{"entity": "demand", "sourceId": "D-REV",
                                "erpProductId": self.product.pk,
                                "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
                                "data": {"quantity": 2, "sku": "PI-SKU-1"}}]}
        self.client.post(self.url, first, format="json")
        response = self.client.post(self.url, changed, format="json")

        self.assertEqual(response.status_code, 200)
        record = PIWorkbenchRecord.objects.get(entity="demand", source_id="D-REV")
        self.assertEqual(record.source_payload["data"]["quantity"], 2)
        self.assertEqual(record.revisions.count(), 2)
        self.assertEqual(record.revisions.first().source_payload["data"]["quantity"], 1)

    def test_exact_legacy_sku_and_ean_mappings_validate_product_id(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-IDENTIFIERS", "erpProductId": self.product.pk,
            "externalIdentifiers": [
                {"kind": "legacy_sku", "value": "PI-SKU-1"},
                {"kind": "legacy_ean", "value": "PI-EAN-1"},
            ],
            "data": {"sku": "PI-SKU-1", "productCode": "PI-EAN-1"},
        }]}, format="json")

        self.assertEqual(response.status_code, 200, response.data)

    def test_rejects_external_identifier_mapped_to_a_different_product(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-WRONG-PRODUCT", "erpProductId": self.other_product.pk,
            "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
            "data": {"sku": "PI-SKU-1"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_external_identifier_claim_must_match_source_fields(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-SPOOFED-IDENTIFIER", "erpProductId": self.product.pk,
            "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
            "data": {"sku": "PI-SKU-2"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_product_id_without_source_external_identifier_is_rejected(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-NO-IDENTIFIER", "erpProductId": self.product.pk,
            "data": {"productName": "Test"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_supplier_sku_requires_matching_supplier_and_product(self):
        matching = self.client.post(self.url, {"records": [
            {"entity": "pi", "sourceId": "PI-SUPPLIER-MATCH", "erpSupplierId": self.supplier.pk, "data": {}},
            {"entity": "pi_line", "sourceId": "PI-SUPPLIER-MATCH-L1", "parentId": "PI-SUPPLIER-MATCH",
             "erpProductId": self.product.pk,
             "externalIdentifiers": [{"kind": "supplier_sku", "value": "SUP-ITEM-1"}],
             "data": {"supplierProductNo": "SUP-ITEM-1"}},
        ]}, format="json")
        self.assertEqual(matching.status_code, 200, matching.data)

        ExternalProductIdentifier.objects.create(
            product=self.product, supplier=self.other_supplier, kind="supplier_sku", value="SUP-ITEM-X"
        )
        wrong_supplier = self.client.post(self.url, {"records": [
            {"entity": "pi", "sourceId": "PI-SUPPLIER-WRONG", "erpSupplierId": self.supplier.pk, "data": {}},
            {"entity": "pi_line", "sourceId": "PI-SUPPLIER-WRONG-L1", "parentId": "PI-SUPPLIER-WRONG",
             "erpProductId": self.product.pk,
             "externalIdentifiers": [{"kind": "supplier_sku", "value": "SUP-ITEM-X"}],
             "data": {"supplierProductNo": "SUP-ITEM-X"}},
        ]}, format="json")
        self.assertEqual(wrong_supplier.status_code, 400)

    def test_supplier_sku_without_unambiguous_supplier_is_rejected(self):
        response = self.client.post(self.url, {"records": [{
            "entity": "demand", "sourceId": "D-SUPPLIER-AMBIGUOUS", "erpProductId": self.product.pk,
            "externalIdentifiers": [{"kind": "supplier_sku", "value": "SUP-ITEM-1"}],
            "data": {"supplierProductNo": "SUP-ITEM-1"},
        }]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_invalid_record_rolls_back_whole_batch(self):
        response = self.client.post(self.url, {"records": [
            {"entity": "pi", "sourceId": "PI-ROLLBACK", "erpSupplierId": self.supplier.pk, "data": {}},
            {"entity": "demand", "sourceId": "D-ROLLBACK", "erpProductId": self.other_product.pk,
             "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
             "data": {"sku": "PI-SKU-1"}},
        ]}, format="json")

        self.assertEqual(response.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_missing_parent_and_out_of_order_batch_are_rejected(self):
        line = {"entity": "pi_line", "sourceId": "PI-ORPHAN", "parentId": "PI-MISSING",
                "erpProductId": self.product.pk,
                "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}], "data": {"sku": "PI-SKU-1"}}
        missing = self.client.post(self.url, {"records": [line]}, format="json")
        self.assertEqual(missing.status_code, 400)

        unordered = self.client.post(self.url, {"records": [line, {
            "entity": "pi", "sourceId": "PI-MISSING", "erpSupplierId": self.supplier.pk, "data": {},
        }]}, format="json")
        self.assertEqual(unordered.status_code, 400)
        self.assertFalse(PIWorkbenchRecord.objects.exists())

    def test_relationship_change_is_kept_in_previous_revision(self):
        initial = {"records": [{"entity": "demand", "sourceId": "D-LINK-AUDIT",
                                "erpProductId": self.product.pk,
                                "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-1"}],
                                "data": {"sku": "PI-SKU-1"}}]}
        changed = {"records": [{"entity": "demand", "sourceId": "D-LINK-AUDIT",
                                "erpProductId": self.other_product.pk,
                                "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-SKU-2"}],
                                "data": {"sku": "PI-SKU-2"}}]}
        self.client.post(self.url, initial, format="json")
        response = self.client.post(self.url, changed, format="json")

        self.assertEqual(response.status_code, 200, response.data)
        record = PIWorkbenchRecord.objects.get(source_id="D-LINK-AUDIT")
        previous = record.revisions.get(source_payload__erpProductId=self.product.pk)
        self.assertEqual(record.product_id, self.other_product.pk)
        self.assertEqual(previous.source_payload["externalIdentifiers"][0]["value"], "PI-SKU-1")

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
            "kind": "supplier_sku", "value": "SUP-ITEM-NEW", "source_system": "pi",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["product_sku"], self.product.sku)

    def test_duplicate_external_identifier_mapping_is_rejected(self):
        with self.assertRaises(ValidationError):
            ExternalProductIdentifier.objects.create(
                product=self.other_product, kind="legacy_sku", value="PI-SKU-1"
            )

    def test_warehouse_role_is_denied_pi_sync(self):
        user = get_user_model().objects.create_user("warehouse-pi-user", password="test-pass-123")
        user.groups.add(Group.objects.get_or_create(name="ERP Warehouse")[0])
        self.client.force_authenticate(user)

        response = self.client.post(self.url, {"records": [{
            "entity": "pi", "sourceId": "PI-WAREHOUSE-DENIED", "erpSupplierId": self.supplier.pk, "data": {},
        }]}, format="json")

        self.assertEqual(response.status_code, 403)

    def test_purchasing_and_admin_roles_are_allowed_pi_sync(self):
        for username, role in (("purchasing-pi-user", "ERP Purchasing"), ("admin-pi-user", "ERP Administrators")):
            user = get_user_model().objects.create_user(username, password="test-pass-123")
            user.groups.add(Group.objects.get_or_create(name=role)[0])
            self.client.force_authenticate(user)
            response = self.client.post(self.url, {"records": [{
                "entity": "pi", "sourceId": f"PI-{username}", "erpSupplierId": self.supplier.pk, "data": {},
            }]}, format="json")
            self.assertEqual(response.status_code, 200, response.data)


@skipUnless(connection.vendor == "postgresql", "concurrent upsert requires PostgreSQL row-level locking")
class PIWorkbenchConcurrentSyncTests(TransactionTestCase):
    reset_sequences = True

    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            username="pi-concurrent-test", email="pi-concurrent@example.invalid", password="test-pass-123"
        )
        self.product = Product.objects.create(sku="ERP-CONCURRENT", name_zh="Concurrent")
        ExternalProductIdentifier.objects.create(
            product=self.product, kind="legacy_sku", value="PI-CONCURRENT"
        )
        self.payload = {"records": [{
            "entity": "demand", "sourceId": "D-CONCURRENT", "erpProductId": self.product.pk,
            "externalIdentifiers": [{"kind": "legacy_sku", "value": "PI-CONCURRENT"}],
            "data": {"sku": "PI-CONCURRENT"},
        }]}
        self.barrier = Barrier(2)

    def _post_sync(self):
        close_old_connections()
        try:
            user = get_user_model().objects.get(pk=self.user.pk)
            client = APIClient()
            client.force_authenticate(user)
            self.barrier.wait(timeout=10)
            return client.post("/api/v1/integrations/pi/workbench-sync/", self.payload, format="json")
        finally:
            close_old_connections()

    def test_concurrent_retries_create_one_record_and_one_revision(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: self._post_sync(), range(2)))

        self.assertEqual([response.status_code for response in responses], [200, 200])
        record = PIWorkbenchRecord.objects.get(entity="demand", source_id="D-CONCURRENT")
        self.assertEqual(PIWorkbenchRecord.objects.filter(entity="demand", source_id="D-CONCURRENT").count(), 1)
        self.assertEqual(record.revisions.count(), 1)
