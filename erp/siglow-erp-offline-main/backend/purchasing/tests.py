from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from openpyxl import Workbook
from rest_framework.test import APIClient

from catalog.models import Customer, Product, Supplier
from inventory.models import (
    InventoryLocation, InventoryReservation, SafetyStockRule, StockMovement, StorageBin,
    WarehouseExecutionTask, WarehouseZone,
)
from inventory.services import create_movement, quantity_at, quantity_at_bin
from sales.models import SalesOrder, SalesOrderLine
from accounts.permissions import WAREHOUSE
from finance.models import SupplierInvoice
from core.models import AuditEvent

from .imports import convert_inbound_batch, validate_inbound_workbook
from .models import (
    InboundImportBatch,
    InboundReceipt,
    InboundShipment,
    InboundShipmentLine,
    FactoryInventoryDocument,
    FactoryInventorySnapshot,
    FactoryInventoryVerification,
    FactoryProductionTask,
    FactoryProductionUpdate,
    SupplierFactorySite,
    FactoryInventoryMovement,
    InventoryValuationLayer,
    LandedCost,
    LandedCostAllocation,
    LandedCostComponent,
    PurchaseOrder,
    PurchaseOrderLine,
    ReplenishmentLine,
    ReplenishmentRun,
)
from .serializers import InboundShipmentLineSerializer, PurchaseOrderLineSerializer


class PurchasingQuantityPrecisionTests(TestCase):
    def setUp(self):
        self.piece = Product.objects.create(sku="PO-QTY-PCS", name_zh="整数采购商品", base_uom="PCS")
        self.weight = Product.objects.create(sku="PO-QTY-KG", name_zh="称重采购商品", base_uom="KG")

    def test_purchase_and_inbound_reject_piece_fraction(self):
        purchase = PurchaseOrderLineSerializer(data={
            "product": self.piece.pk, "quantity": "1.500", "unit_price": "1.00",
        })
        self.assertFalse(purchase.is_valid())
        self.assertIn("quantity", purchase.errors)
        inbound = InboundShipmentLineSerializer(data={
            "product": self.piece.pk, "quantity": "1.500",
        })
        self.assertFalse(inbound.is_valid())
        self.assertIn("quantity", inbound.errors)

    def test_purchase_allows_weight_fraction(self):
        serializer = PurchaseOrderLineSerializer(data={
            "product": self.weight.pk, "quantity": "1.500", "unit_price": "1.00",
        })
        self.assertTrue(serializer.is_valid(), serializer.errors)
from .services import (
    approve_replenishment_run,
    create_inbound_from_purchase_order,
    current_replenishment_run,
    generate_replenishment_run,
    replenishment_run_is_stale,
    receive_inbound_shipment,
    review_replenishment_lines,
    transition_purchase_order,
    transition_inbound_shipment,
)


class PurchasingWorkflowTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("buyer", password="test-pass-123")
        self.supplier = Supplier.objects.create(code="SUP-1", name="Supplier")
        self.product = Product.objects.create(
            sku="SKU-1", ean="800000000001", name_zh="商品", supplier=self.supplier,
            units_per_case=4, purchase_price=Decimal("2.50"),
        )
        self.source = InventoryLocation.objects.create(code="SOURCE", name="Source", kind="supplier")
        self.main = InventoryLocation.objects.create(code="MAIN", name="Main", kind="internal")
        self.receiving_zone = WarehouseZone.objects.create(location=self.main, code="RECV", name="Receiving")
        self.receiving_bin = StorageBin.objects.create(
            zone=self.receiving_zone, code="RECV-STAGE", barcode="BIN-RECV-STAGE",
            bin_type=StorageBin.BinType.BUFFER,
        )
        self.warehouse_user = get_user_model().objects.create_user("warehouse", password="test-pass-123")
        self.warehouse_user.groups.add(Group.objects.get_or_create(name=WAREHOUSE)[0])
        SafetyStockRule.objects.create(
            product=self.product, location=self.main, minimum_quantity=5, target_quantity=10,
        )
        create_movement(
            product=self.product, source_location=self.source, destination_location=self.main,
            quantity=2, reference="OPEN-1", movement_type=StockMovement.MovementType.RECEIPT,
            received_date=date.today(), user=self.user,
        )

    def test_replenishment_is_rounded_to_case_and_converts_once(self):
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        self.assertEqual(line.projected_quantity, Decimal("2"))
        self.assertEqual(line.recommended_quantity, Decimal("8"))
        self.assertEqual(line.status, ReplenishmentLine.Status.SUGGESTED)
        review_replenishment_lines(run, [{"id": line.pk, "selected_for_purchase": True}], self.user)
        orders = approve_replenishment_run(run, self.user)
        self.assertEqual(len(orders), 1)
        self.assertEqual(orders[0].lines.get().quantity, Decimal("8"))
        line.refresh_from_db()
        self.assertEqual(line.purchase_allocations.count(), 1)
        self.assertEqual(line.purchase_allocations.get().quantity, Decimal("8"))
        repeated = approve_replenishment_run(run, self.user)
        self.assertEqual(repeated[0].pk, orders[0].pk)
        self.assertEqual(PurchaseOrder.objects.count(), 1)

    def test_replenishment_uses_sales_forecast_and_supplier_lead_time(self):
        rule = SafetyStockRule.objects.get(product=self.product, location=self.main)
        rule.lead_time_days = 10
        rule.save(update_fields=["lead_time_days", "updated_at"])
        create_movement(product=self.product, source_location=self.source, destination_location=self.main, quantity=Decimal("30"), reference="FORECAST-RECEIPT", movement_type=StockMovement.MovementType.RECEIPT, user=self.user)
        movement = create_movement(product=self.product, source_location=self.main, destination_location=self.source, quantity=Decimal("30"), reference="FORECAST-SHIP-30D", movement_type=StockMovement.MovementType.SHIPMENT, user=self.user)
        StockMovement.objects.filter(pk=movement.pk).update(created_at=timezone.now() - timedelta(days=5))
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        self.assertEqual(line.average_daily_sales, Decimal("1.000"))
        self.assertEqual(line.forecast_days, 10)
        self.assertEqual(line.forecast_demand, Decimal("10.000"))
        self.assertEqual(line.reorder_point, Decimal("10.000"))
        self.assertEqual(line.effective_target_quantity, Decimal("15.000"))
        self.assertEqual(line.recommended_quantity, Decimal("16.000"))

    def test_receipt_creates_idempotent_payable_per_purchase_order(self):
        self.supplier.payment_terms_days = 30
        self.supplier.save(update_fields=["payment_terms_days", "updated_at"])
        order = PurchaseOrder.objects.create(
            number="PO-AP-1", supplier=self.supplier, order_date=date.today(),
            currency="USD", exchange_rate_to_eur=Decimal("0.920000"),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=Decimal("5"), unit_price=Decimal("3.25"),
        )
        shipment = create_inbound_from_purchase_order(order, {
            "reference": "SHIP-AP-1",
            "target_location": self.main.pk,
            "receiving_bin": self.receiving_bin.pk,
            "lines": [{"id": po_line.pk, "quantity": "5"}],
        }, self.user)
        shipment.status = InboundShipment.Status.ARRIVED
        shipment.save(update_fields=["status", "updated_at"])

        receive_inbound_shipment(shipment, self.user)

        invoice = SupplierInvoice.objects.get(inbound_receipt__shipment=shipment, purchase_order=order)
        self.assertEqual(invoice.number, f"AP-R{invoice.inbound_receipt_id}-PO{order.pk}")
        self.assertEqual(invoice.supplier, self.supplier)
        self.assertEqual(invoice.currency, "USD")
        self.assertEqual(invoice.net_amount, Decimal("16.25"))
        self.assertEqual(invoice.total_amount, Decimal("16.25"))
        self.assertEqual(invoice.due_date, invoice.invoice_date + timedelta(days=30))
        self.assertEqual(invoice.status, SupplierInvoice.Status.DRAFT)
        self.assertEqual(SupplierInvoice.objects.filter(inbound_receipt=invoice.inbound_receipt, purchase_order=order).count(), 1)

    def test_replenishment_excludes_inactive_product_rules(self):
        inactive = Product.objects.create(
            sku="SKU-INACTIVE", name_zh="Inactive", supplier=self.supplier, active=False,
        )
        SafetyStockRule.objects.create(
            product=inactive, location=self.main, minimum_quantity=5, target_quantity=10,
        )
        run = generate_replenishment_run(self.user)
        self.assertFalse(run.lines.filter(product=inactive).exists())

    def test_open_purchase_hides_item_but_new_demand_creates_incremental_suggestion(self):
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        review_replenishment_lines(run, [{"id": line.pk, "selected_for_purchase": True}], self.user)
        approve_replenishment_run(run, self.user)
        covered = generate_replenishment_run(self.user)
        self.assertFalse(covered.lines.filter(product=self.product).exists())

        customer = Customer.objects.create(code="CUS-1", name="Customer")
        sales_order = SalesOrder.objects.create(
            number="SO-AFTER-PO", customer=customer, order_date=date.today(), created_by=self.user,
        )
        sales_line = SalesOrderLine.objects.create(
            order=sales_order, product=self.product, quantity=6, unit_price=Decimal("5.00"),
        )
        InventoryReservation.objects.create(order_line=sales_line, location=self.main, quantity=6)
        self.assertEqual(current_replenishment_run(self.user).pk, covered.pk)
        self.assertTrue(replenishment_run_is_stale(covered))
        refreshed = generate_replenishment_run(self.user)
        self.assertNotEqual(refreshed.pk, covered.pk)
        suggestion = refreshed.lines.get(product=self.product)
        self.assertEqual(suggestion.incoming_quantity, Decimal("8"))
        self.assertEqual(suggestion.recommended_quantity, Decimal("8"))

    def test_purchase_order_can_create_inbound_and_track_partial_receipt(self):
        order = PurchaseOrder.objects.create(
            number="PO-LIVE", supplier=self.supplier, order_date=date.today(), status=PurchaseOrder.Status.DRAFT
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=Decimal("8"), unit_price=Decimal("2.50")
        )
        transition_purchase_order(order, PurchaseOrder.Status.CONFIRMED, self.user)
        shipment = create_inbound_from_purchase_order(order, {
            "reference": "IN-PO-LIVE", "target_location": self.main.pk,
            "receiving_bin": self.receiving_bin.pk, "eta": date.today(),
        }, self.user)
        inbound_line = shipment.lines.get()
        self.assertEqual(inbound_line.purchase_order_line_id, po_line.pk)
        self.assertEqual(inbound_line.quantity, Decimal("8"))
        inbound_line.quantity = Decimal("3")
        inbound_line.save(update_fields=["quantity"])
        shipment.status = InboundShipment.Status.ARRIVED
        shipment.save(update_fields=["status"])
        receive_inbound_shipment(shipment, self.user)
        po_line.refresh_from_db(); order.refresh_from_db()
        self.assertEqual(po_line.received_quantity, Decimal("3"))
        self.assertEqual(order.status, PurchaseOrder.Status.PARTIALLY_RECEIVED)

        refreshed = generate_replenishment_run(self.user)
        self.assertFalse(refreshed.lines.filter(product=self.product).exists())

    def test_receipt_creates_po_based_valuation_layer(self):
        order = PurchaseOrder.objects.create(
            number="PO-COST-BASE", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED, currency="USD",
            exchange_rate_to_eur=Decimal("0.900000"),
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=Decimal("5"), unit_price=Decimal("2.00")
        )
        shipment = InboundShipment.objects.create(
            reference="IN-COST-BASE", target_location=self.main,
            inventory_posting_enabled=True, status=InboundShipment.Status.ARRIVED,
        )
        shipment.purchase_orders.add(order)
        line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, purchase_order_line=po_line, quantity=Decimal("5")
        )

        receive_inbound_shipment(shipment, self.user)

        layer = InventoryValuationLayer.objects.get(shipment_line=line)
        self.assertEqual(layer.cost_status, InventoryValuationLayer.CostStatus.BASE)
        self.assertIsNone(layer.landed_cost_id)
        self.assertEqual(layer.quantity, Decimal("5"))
        self.assertEqual(layer.base_unit_cost_eur, Decimal("1.800000"))
        self.assertEqual(layer.total_unit_cost_eur, Decimal("1.800000"))

    def test_modern_receipt_posts_to_staging_and_generates_scannable_putaway(self):
        zone = WarehouseZone.objects.create(location=self.main, code="R", name="Receiving")
        receiving = StorageBin.objects.create(
            zone=zone, code="R-STAGE", barcode="BIN-R-STAGE", bin_type=StorageBin.BinType.BUFFER,
        )
        destination = StorageBin.objects.create(
            zone=zone, code="R-01", barcode="BIN-R-01", capacity_quantity=Decimal("100"),
        )
        shipment = InboundShipment.objects.create(
            reference="IN-PUTAWAY", target_location=self.main, receiving_bin=receiving,
            legacy_direct_posting=False, inventory_posting_enabled=True,
            status=InboundShipment.Status.ARRIVED,
        )
        line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=Decimal("5"),
        )

        receive_inbound_shipment(shipment, self.user)

        self.assertEqual(quantity_at_bin(self.product.pk, receiving.pk), Decimal("5"))
        task = WarehouseExecutionTask.objects.get(suggestion__source_reference__startswith="INBOUND-RECEIPT-")
        self.assertEqual(task.suggestion.source_bin, receiving)
        self.assertEqual(task.suggestion.destination_bin, destination)
        client = APIClient(); client.force_authenticate(self.warehouse_user)
        for step, token, quantity in [
            ("source_bin", receiving.barcode, "1"),
            ("product", self.product.sku, "5"),
            ("destination_bin", destination.barcode, "1"),
        ]:
            scanned = client.post(
                f"/api/v1/warehouse-execution-tasks/{task.pk}/scan/",
                {"step": step, "token": token, "quantity": quantity}, format="json",
            )
            self.assertEqual(scanned.status_code, 200, scanned.data)
        completed = client.post(
            f"/api/v1/warehouse-execution-tasks/{task.pk}/complete/", {}, format="json",
        )
        self.assertEqual(completed.status_code, 200, completed.data)
        self.assertEqual(quantity_at_bin(self.product.pk, receiving.pk), Decimal("0"))
        self.assertEqual(quantity_at_bin(self.product.pk, destination.pk), Decimal("5"))

    def test_landed_cost_uses_separate_po_and_fee_exchange_rates(self):
        order = PurchaseOrder.objects.create(
            number="PO-COST-LANDED", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED, currency="USD",
            exchange_rate_to_eur=Decimal("0.900000"),
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=Decimal("10"), unit_price=Decimal("2.00")
        )
        shipment = InboundShipment.objects.create(
            reference="IN-COST-LANDED", target_location=self.main,
            inventory_posting_enabled=True, status=InboundShipment.Status.ARRIVED,
        )
        shipment.purchase_orders.add(order)
        line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, purchase_order_line=po_line, quantity=Decimal("10")
        )
        receive_inbound_shipment(shipment, self.user)
        cost = LandedCost.objects.create(
            number="LC-COST-LANDED", shipment=shipment, currency="USD",
            exchange_rate_to_eur=Decimal("0.800000"), allocation_method="quantity", created_by=self.user,
        )
        LandedCostComponent.objects.create(
            landed_cost=cost, component_type="freight", amount=Decimal("100"),
            currency="USD", exchange_rate_to_eur=Decimal("0.800000"),
        )
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        client = APIClient(); client.force_authenticate(user=self.user)

        allocated = client.post(f"/api/v1/landed-costs/{cost.pk}/allocate/", {}, format="json")
        self.assertEqual(allocated.status_code, 200)
        posted = client.post(f"/api/v1/landed-costs/{cost.pk}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200)

        base_layer = InventoryValuationLayer.objects.get(
            shipment_line=line, cost_status=InventoryValuationLayer.CostStatus.BASE
        )
        layer = InventoryValuationLayer.objects.get(
            shipment_line=line, cost_status=InventoryValuationLayer.CostStatus.LANDED
        )
        self.assertEqual(base_layer.total_unit_cost_eur, Decimal("1.800000"))
        self.assertEqual(layer.base_unit_cost_eur, Decimal("0"))
        self.assertEqual(layer.landed_unit_cost_eur, Decimal("8.000000"))
        self.assertEqual(layer.total_unit_cost_eur, Decimal("8.000000"))
        self.assertTrue(AuditEvent.objects.filter(
            action="purchasing.landed_cost.allocated", entity_id=str(cost.pk),
        ).exists())
        self.assertTrue(AuditEvent.objects.filter(
            action="purchasing.landed_cost.posted", entity_id=str(cost.pk),
        ).exists())

    def test_empty_received_shipment_cannot_allocate_landed_cost(self):
        shipment = InboundShipment.objects.create(
            reference="IN-COST-EMPTY", target_location=self.main,
            inventory_posting_enabled=True, status=InboundShipment.Status.RECEIVED,
        )
        cost = LandedCost.objects.create(
            number="LC-COST-EMPTY", shipment=shipment, currency="EUR",
            exchange_rate_to_eur=1, allocation_method="quantity", created_by=self.user,
        )
        LandedCostComponent.objects.create(landed_cost=cost, component_type="freight", amount=10)
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        client = APIClient(); client.force_authenticate(user=self.user)
        response = client.post(f"/api/v1/landed-costs/{cost.pk}/allocate/", {}, format="json")
        self.assertEqual(response.status_code, 409)
        self.assertIn("缺少可用于分摊", str(response.data))

    def test_approval_requires_explicit_selection(self):
        run = generate_replenishment_run(self.user)
        with self.assertRaisesMessage(Exception, "请先明确勾选需要采购的商品"):
            approve_replenishment_run(run, self.user)

    def test_review_adjusts_quantity_and_approval_uses_adjusted_quantity(self):
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        review_replenishment_lines(
            run,
            [{
                "id": line.pk,
                "selected_for_purchase": True,
                "adjusted_quantity": "12",
                "review_note": "销售活动备货",
            }],
            self.user,
        )
        line.refresh_from_db()
        self.assertEqual(line.adjusted_quantity, Decimal("12"))
        self.assertTrue(line.selected_for_purchase)
        self.assertEqual(line.review_note, "销售活动备货")
        order = approve_replenishment_run(run, self.user)[0]
        self.assertEqual(order.lines.get().quantity, Decimal("12"))

    def test_exception_line_cannot_be_selected(self):
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        line.status = ReplenishmentLine.Status.EXCEPTION
        line.reason = "待人工处理"
        line.save(update_fields=["status", "reason"])
        with self.assertRaisesMessage(Exception, "不是可采购建议"):
            review_replenishment_lines(run, [{"id": line.pk, "selected_for_purchase": True}], self.user)

    def test_new_generation_supersedes_previous_draft(self):
        first = generate_replenishment_run(self.user)
        second = generate_replenishment_run(self.user)
        first.refresh_from_db()
        self.assertEqual(first.status, ReplenishmentRun.Status.SUPERSEDED)
        self.assertEqual(second.status, ReplenishmentRun.Status.DRAFT)

    def test_current_replenishment_run_reuses_unchanged_draft(self):
        self.assertIsNone(current_replenishment_run(self.user))
        first = generate_replenishment_run(self.user)
        second = current_replenishment_run(self.user)
        self.assertEqual(second.pk, first.pk)
        self.assertEqual(
            ReplenishmentRun.objects.filter(status=ReplenishmentRun.Status.DRAFT).count(),
            1,
        )

    def test_current_endpoint_is_read_only_and_reports_stale_draft(self):
        client = APIClient()
        admin = get_user_model().objects.create_superuser("replenishment-admin", password="test-pass-123")
        client.force_authenticate(admin)

        empty = client.get("/api/v1/replenishment-runs/current/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(empty.status_code, 204)
        self.assertEqual(ReplenishmentRun.objects.count(), 0)

        run = generate_replenishment_run(self.user)
        run_count = ReplenishmentRun.objects.count()
        line_count = ReplenishmentLine.objects.count()
        current = client.get("/api/v1/replenishment-runs/current/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(current.status_code, 200)
        self.assertEqual(current.data["id"], run.pk)
        self.assertFalse(current.data["is_stale"])

        rule = SafetyStockRule.objects.get(product=self.product, location=self.main)
        rule.target_quantity = 12
        rule.save(update_fields=["target_quantity", "updated_at"])
        stale = client.get("/api/v1/replenishment-runs/current/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(stale.status_code, 200)
        self.assertEqual(stale.data["id"], run.pk)
        self.assertTrue(stale.data["is_stale"])
        self.assertEqual(ReplenishmentRun.objects.count(), run_count)
        self.assertEqual(ReplenishmentLine.objects.count(), line_count)

        post = client.post("/api/v1/replenishment-runs/current/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(post.status_code, 405)
        self.assertEqual(ReplenishmentRun.objects.count(), run_count)

    def test_legacy_draft_with_newer_run_cannot_be_reviewed(self):
        first = generate_replenishment_run(self.user)
        line = first.lines.get(product=self.product)
        ReplenishmentRun.objects.create(created_by=self.user)
        first.status = ReplenishmentRun.Status.DRAFT
        first.save(update_fields=["status"])
        with self.assertRaisesMessage(Exception, "已被更新方案替代"):
            review_replenishment_lines(first, [{"id": line.pk, "selected_for_purchase": True}], self.user)

    def test_missing_purchase_price_blocks_approval(self):
        self.product.purchase_price = 0
        self.product.save(update_fields=["purchase_price"])
        run = generate_replenishment_run(self.user)
        line = run.lines.get(product=self.product)
        review_replenishment_lines(run, [{"id": line.pk, "selected_for_purchase": True}], self.user)
        with self.assertRaisesMessage(Exception, "缺少有效采购价"):
            approve_replenishment_run(run, self.user)

    def test_replenishment_list_supports_more_than_one_thousand_product_lines(self):
        run = ReplenishmentRun.objects.create(created_by=self.user)
        products = Product.objects.bulk_create([
            Product(sku=f"BULK-{index:04d}", name_zh=f"Bulk product {index}", supplier=self.supplier)
            for index in range(1001)
        ])
        ReplenishmentLine.objects.bulk_create([
            ReplenishmentLine(
                run=run, product=product, location=self.main, supplier=self.supplier,
                on_hand_quantity=0, reserved_quantity=0, incoming_quantity=0, projected_quantity=0,
                minimum_quantity=1, target_quantity=1, pack_quantity=1, recommended_quantity=1,
                status=ReplenishmentLine.Status.SUGGESTED,
            )
            for product in products
        ])
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        client = APIClient()
        client.force_authenticate(user=self.user)
        result = client.get("/api/v1/replenishment-runs/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(result.status_code, 200)
        serialized = next(item for item in result.data["results"] if item["id"] == run.pk)
        self.assertEqual(serialized["line_count"], 1001)
        self.assertNotIn("lines", serialized)
        detail = client.get(f"/api/v1/replenishment-runs/{run.pk}/", HTTP_HOST="127.0.0.1:8000")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(len(detail.data["lines"]), 1001)

    def test_inbound_receipt_posts_inventory_once(self):
        shipment = InboundShipment.objects.create(
            reference="IN-1", container_number="ABCD1234567", target_location=self.main,
            inventory_posting_enabled=True,
        )
        InboundShipmentLine.objects.create(shipment=shipment, product=self.product, quantity=5, lot_code="LOT-1")
        shipment = transition_inbound_shipment(shipment, InboundShipment.Status.DEPARTED, self.user)
        shipment = receive_inbound_shipment(shipment, self.user)
        self.assertEqual(shipment.status, InboundShipment.Status.RECEIVED)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("7"))
        receive_inbound_shipment(shipment, self.user)
        self.assertEqual(StockMovement.objects.filter(reference__startswith="INBOUND-RECEIPT-").count(), 1)

    def test_same_shipment_can_be_received_in_multiple_steps(self):
        shipment = InboundShipment.objects.create(
            reference="IN-PARTIAL", target_location=self.main, inventory_posting_enabled=True,
            status=InboundShipment.Status.ARRIVED,
        )
        line = InboundShipmentLine.objects.create(shipment=shipment, product=self.product, quantity=5)

        shipment = receive_inbound_shipment(shipment, self.user, {
            "complete": False,
            "receipt_date": date.today(),
            "lines": [{"id": line.pk, "received_quantity": Decimal("2"), "damaged_quantity": 0}],
        })
        line.refresh_from_db()
        self.assertEqual(shipment.status, InboundShipment.Status.PARTIALLY_RECEIVED)
        self.assertEqual(line.received_quantity, Decimal("2"))
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("4"))

        shipment = receive_inbound_shipment(shipment, self.user, {
            "complete": True,
            "receipt_date": date.today(),
            "lines": [{"id": line.pk, "received_quantity": Decimal("3"), "damaged_quantity": 0}],
        })
        line.refresh_from_db()
        self.assertEqual(shipment.status, InboundShipment.Status.RECEIVED)
        self.assertEqual(line.received_quantity, Decimal("5"))
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("7"))
        self.assertEqual(InboundReceipt.objects.filter(shipment=shipment).count(), 2)

    def test_completed_receipt_records_damage_and_shortage_without_available_stock(self):
        order = PurchaseOrder.objects.create(
            number="PO-VARIANCE", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=5, unit_price=Decimal("2.50")
        )
        shipment = InboundShipment.objects.create(
            reference="IN-VARIANCE", target_location=self.main, inventory_posting_enabled=True,
            status=InboundShipment.Status.ARRIVED,
        )
        shipment.purchase_orders.add(order)
        line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, purchase_order_line=po_line, quantity=5
        )

        shipment = receive_inbound_shipment(shipment, self.user, {
            "complete": True,
            "receipt_date": date.today(),
            "lines": [{
                "id": line.pk, "received_quantity": Decimal("2"), "damaged_quantity": Decimal("1"),
                "variance_reason": "外箱破损并短少",
            }],
        })
        line.refresh_from_db()
        po_line.refresh_from_db()
        order.refresh_from_db()
        self.assertEqual(shipment.status, InboundShipment.Status.RECEIVED)
        self.assertEqual(line.received_quantity, Decimal("2"))
        self.assertEqual(line.damaged_quantity, Decimal("1"))
        self.assertEqual(line.shortage_quantity, Decimal("2"))
        self.assertEqual(po_line.received_quantity, Decimal("2"))
        self.assertEqual(order.status, PurchaseOrder.Status.PARTIALLY_RECEIVED)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("4"))
        self.assertEqual(quantity_at(self.product.pk, InventoryLocation.objects.get(code="INBOUND-DAMAGED").pk), Decimal("1"))
        self.assertEqual(quantity_at(self.product.pk, InventoryLocation.objects.get(code="INBOUND-VARIANCE").pk), Decimal("2"))

    def test_reference_only_inbound_does_not_change_stock(self):
        shipment = InboundShipment.objects.create(
            reference="ARCH-1", target_location=self.main, inventory_posting_enabled=False,
            status=InboundShipment.Status.ARRIVED,
        )
        InboundShipmentLine.objects.create(shipment=shipment, product=self.product, quantity=9)
        before = quantity_at(self.product.pk, self.main.pk)
        receive_inbound_shipment(shipment, self.user)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), before)

    def test_purchase_order_is_received_only_after_all_shipments_are_received(self):
        purchase_order = PurchaseOrder.objects.create(
            number="PO-SPLIT", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        po_line = PurchaseOrderLine.objects.create(
            order=purchase_order, product=self.product, quantity=2, unit_price=Decimal("2.50")
        )
        shipments = []
        for index in (1, 2):
            shipment = InboundShipment.objects.create(
                reference=f"IN-SPLIT-{index}", target_location=self.main,
                inventory_posting_enabled=True, status=InboundShipment.Status.ARRIVED,
            )
            shipment.purchase_orders.add(purchase_order)
            InboundShipmentLine.objects.create(
                shipment=shipment, product=self.product, purchase_order_line=po_line, quantity=1
            )
            shipments.append(shipment)

        receive_inbound_shipment(shipments[0], self.user)
        purchase_order.refresh_from_db()
        self.assertEqual(purchase_order.status, PurchaseOrder.Status.PARTIALLY_RECEIVED)

        receive_inbound_shipment(shipments[1], self.user)
        purchase_order.refresh_from_db()
        self.assertEqual(purchase_order.status, PurchaseOrder.Status.RECEIVED)

    def test_purchase_order_to_multiple_shipments_partial_receipts_and_completion(self):
        purchase_order = PurchaseOrder.objects.create(
            number="PO-END-TO-END", supplier=self.supplier, order_date=date.today()
        )
        po_line = PurchaseOrderLine.objects.create(
            order=purchase_order, product=self.product, quantity=10, unit_price=Decimal("2.50")
        )
        for target in [
            PurchaseOrder.Status.CONFIRMED,
            PurchaseOrder.Status.SENT,
            PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        ]:
            purchase_order = transition_purchase_order(purchase_order, target, self.user)

        first = create_inbound_from_purchase_order(purchase_order, {
            "reference": "IN-END-1", "target_location": self.main.pk,
            "receiving_bin": self.receiving_bin.pk,
            "lines": [{"id": po_line.pk, "quantity": "6"}],
        }, self.user)
        second = create_inbound_from_purchase_order(purchase_order, {
            "reference": "IN-END-2", "target_location": self.main.pk,
            "receiving_bin": self.receiving_bin.pk,
            "lines": [{"id": po_line.pk, "quantity": "4"}],
        }, self.user)
        first = transition_inbound_shipment(first, InboundShipment.Status.DEPARTED, self.user)
        second = transition_inbound_shipment(second, InboundShipment.Status.DEPARTED, self.user)
        first_line = first.lines.get()
        second_line = second.lines.get()

        first = receive_inbound_shipment(first, self.user, {
            "complete": False, "receipt_date": date.today(),
            "lines": [{"id": first_line.pk, "received_quantity": "2", "damaged_quantity": "0"}],
        })
        purchase_order.refresh_from_db()
        self.assertEqual(first.status, InboundShipment.Status.PARTIALLY_RECEIVED)
        self.assertEqual(purchase_order.status, PurchaseOrder.Status.PARTIALLY_RECEIVED)
        self.assertEqual(po_line.__class__.objects.get(pk=po_line.pk).received_quantity, Decimal("2"))

        first = receive_inbound_shipment(first, self.user, {
            "complete": True, "receipt_date": date.today(),
            "lines": [{"id": first_line.pk, "received_quantity": "4", "damaged_quantity": "0"}],
        })
        purchase_order.refresh_from_db()
        self.assertEqual(first.status, InboundShipment.Status.RECEIVED)
        self.assertEqual(purchase_order.status, PurchaseOrder.Status.PARTIALLY_RECEIVED)

        second = receive_inbound_shipment(second, self.user, {
            "complete": True, "receipt_date": date.today(),
            "lines": [{"id": second_line.pk, "received_quantity": "4", "damaged_quantity": "0"}],
        })
        purchase_order.refresh_from_db()
        po_line.refresh_from_db()
        self.assertEqual(second.status, InboundShipment.Status.RECEIVED)
        self.assertEqual(purchase_order.status, PurchaseOrder.Status.RECEIVED)
        self.assertEqual(po_line.received_quantity, Decimal("10"))
        self.assertEqual(InboundReceipt.objects.filter(shipment__purchase_orders=purchase_order).count(), 3)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("12"))

    def test_inbound_excel_stages_then_converts(self):
        order = PurchaseOrder.objects.create(
            number="PO-EXCEL-1", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=Decimal("12"), unit_price=Decimal("2.50"),
        )
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["reference", "container", "supplier code", "purchase order", "sku", "quantity", "cartons", "ETD", "ETA"])
        sheet.append(["SHIP-1", "EFGH1234567", "SUP-1", "PO-EXCEL-1", "SKU-1", 12, 3, "2026-10-01", "2026-11-01"])
        stream = BytesIO()
        workbook.save(stream)
        batch = InboundImportBatch.objects.create(
            original_filename="packing.xlsx",
            file=SimpleUploadedFile("packing.xlsx", stream.getvalue()),
            uploaded_by=self.user,
        )
        validate_inbound_workbook(batch)
        batch.refresh_from_db()
        self.assertEqual(batch.status, InboundImportBatch.Status.READY)
        shipments = convert_inbound_batch(batch)
        self.assertEqual(shipments[0].lines.get().quantity, Decimal("12"))
        self.assertEqual(shipments[0].lines.get().carton_count, 3)
        self.assertEqual(shipments[0].lines.get().purchase_order_line_id, po_line.pk)
        self.assertEqual(list(shipments[0].purchase_orders.values_list("number", flat=True)), ["PO-EXCEL-1"])

    def test_inbound_excel_one_shipment_can_match_multiple_purchase_orders(self):
        orders = []
        for number, quantity in [("PO-EXCEL-2", "4"), ("PO-EXCEL-3", "6")]:
            order = PurchaseOrder.objects.create(
                number=number, supplier=self.supplier, order_date=date.today(),
                status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
            )
            line = PurchaseOrderLine.objects.create(
                order=order, product=self.product, quantity=Decimal(quantity), unit_price=Decimal("2.50"),
            )
            orders.append((order, line))
        workbook = Workbook(); sheet = workbook.active
        sheet.append(["reference", "container", "supplier code", "purchase order", "sku", "quantity"])
        sheet.append(["SHIP-MULTI", "MULTI123", "SUP-1", "PO-EXCEL-2", "SKU-1", 4])
        sheet.append(["SHIP-MULTI", "MULTI123", "SUP-1", "PO-EXCEL-3", "SKU-1", 6])
        stream = BytesIO(); workbook.save(stream)
        batch = InboundImportBatch.objects.create(
            original_filename="multi.xlsx", file=SimpleUploadedFile("multi.xlsx", stream.getvalue()), uploaded_by=self.user,
        )
        validate_inbound_workbook(batch); batch.refresh_from_db()
        self.assertEqual(batch.status, InboundImportBatch.Status.READY)
        shipment = convert_inbound_batch(batch)[0]
        self.assertEqual(set(shipment.purchase_orders.values_list("number", flat=True)), {"PO-EXCEL-2", "PO-EXCEL-3"})
        self.assertEqual(set(shipment.lines.values_list("purchase_order_line_id", flat=True)), {orders[0][1].pk, orders[1][1].pk})

    def test_inbound_excel_requires_review_when_multiple_purchase_orders_are_ambiguous(self):
        for number in ["PO-AMB-1", "PO-AMB-2"]:
            order = PurchaseOrder.objects.create(
                number=number, supplier=self.supplier, order_date=date.today(),
                status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
            )
            PurchaseOrderLine.objects.create(order=order, product=self.product, quantity=10, unit_price="2.50")
        workbook = Workbook(); sheet = workbook.active
        sheet.append(["reference", "supplier code", "sku", "quantity"])
        sheet.append(["SHIP-AMB", "SUP-1", "SKU-1", 3])
        stream = BytesIO(); workbook.save(stream)
        batch = InboundImportBatch.objects.create(
            original_filename="ambiguous.xlsx", file=SimpleUploadedFile("ambiguous.xlsx", stream.getvalue()), uploaded_by=self.user,
        )
        validate_inbound_workbook(batch); batch.refresh_from_db()
        self.assertEqual(batch.status, InboundImportBatch.Status.FAILED)
        self.assertIn("多个候选采购单", batch.rows.get().errors[0])

    def test_procurement_workbench_tracks_pi_price_and_shipment_stage(self):
        order = PurchaseOrder.objects.create(
            number="PO-WORKBENCH", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.CONFIRMED,
        )
        PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=10, unit_price=Decimal("3.00"),
            target_unit_price=Decimal("2.50"), price_tolerance_percent=Decimal("5"),
        )
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        client = APIClient(); client.force_authenticate(self.user)

        before = client.get("/api/v1/purchase-orders/workbench/")
        self.assertEqual(before.status_code, 200)
        self.assertEqual(before.data["summary"]["pi_missing"], 1)
        self.assertEqual(before.data["summary"]["price_exceptions"], 1)
        self.assertEqual(before.data["orders"][0]["stage"], "待确认供应商 PI")

        confirmed = client.post(
            f"/api/v1/purchase-orders/{order.pk}/confirm-supplier-pi/",
            {"supplier_pi_number": "PI-2026-001", "supplier_pi_date": str(date.today())}, format="json",
        )
        self.assertEqual(confirmed.status_code, 200)
        self.assertTrue(confirmed.data["supplier_pi_confirmed"])
        after = client.get("/api/v1/purchase-orders/workbench/")
        self.assertEqual(after.data["orders"][0]["stage"], "待安排发运")

    def test_landed_cost_simulation_compares_sales_prices_and_target_margin(self):
        self.product.wholesale_price = Decimal("15.00")
        self.product.retail_price = Decimal("20.00")
        self.product.save(update_fields=["wholesale_price", "retail_price"])
        order = PurchaseOrder.objects.create(
            number="PO-SIM", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        po_line = PurchaseOrderLine.objects.create(
            order=order, product=self.product, quantity=10, unit_price=Decimal("5.00")
        )
        shipment = InboundShipment.objects.create(
            reference="IN-SIM", target_location=self.main,
            status=InboundShipment.Status.RECEIVED,
        )
        line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, purchase_order_line=po_line,
            quantity=10, received_quantity=10,
        )
        cost = LandedCost.objects.create(number="LC-SIM", shipment=shipment, created_by=self.user)
        LandedCostAllocation.objects.create(
            landed_cost=cost, shipment_line=line, allocated_amount=Decimal("50"),
            unit_landed_cost=Decimal("5"),
        )
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        client = APIClient(); client.force_authenticate(self.user)
        result = client.get(f"/api/v1/landed-costs/{cost.pk}/simulation/?target_margin=40")
        self.assertEqual(result.status_code, 200)
        row = result.data["lines"][0]
        self.assertEqual(Decimal(row["total_unit_cost_eur"]), Decimal("10"))
        self.assertEqual(Decimal(row["wholesale_margin_percent"]), Decimal("33.33"))
        self.assertEqual(Decimal(row["suggested_price"]), Decimal("16.67"))


    def test_supplier_pi_keeps_multiple_versions_and_supersedes_previous(self):
        order = PurchaseOrder.objects.create(
            number="PO-PI-VERSIONS", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.CONFIRMED,
        )
        PurchaseOrderLine.objects.create(order=order, product=self.product, quantity=10, unit_price=Decimal("2.50"))
        self.user.is_superuser = True; self.user.save(update_fields=["is_superuser"])
        client = APIClient(); client.force_authenticate(self.user)
        for number in ["PI-A", "PI-B"]:
            result = client.post(
                f"/api/v1/purchase-orders/{order.pk}/confirm-supplier-pi/",
                {"supplier_pi_number": number, "supplier_pi_date": str(date.today())}, format="json",
            )
            self.assertEqual(result.status_code, 200, result.data)
        order.refresh_from_db()
        self.assertEqual(order.supplier_proformas.count(), 2)
        self.assertEqual(order.supplier_proformas.get(number="PI-A").status, "superseded")
        self.assertEqual(order.supplier_proformas.get(number="PI-B").status, "confirmed")
        self.assertEqual(order.supplier_proformas.get(number="PI-B").lines.count(), 1)

    def test_landed_cost_can_span_shipments_and_mixed_component_currencies(self):
        self.user.is_superuser = True; self.user.save(update_fields=["is_superuser"])
        shipments = []
        for index in [1, 2]:
            order = PurchaseOrder.objects.create(
                number=f"PO-MULTI-LC-{index}", supplier=self.supplier, order_date=date.today(),
                status=PurchaseOrder.Status.SUPPLIER_CONFIRMED, currency="EUR", exchange_rate_to_eur=1,
            )
            po_line = PurchaseOrderLine.objects.create(
                order=order, product=self.product, quantity=5, unit_price=Decimal("2.00")
            )
            shipment = InboundShipment.objects.create(
                reference=f"IN-MULTI-LC-{index}", target_location=self.main,
                status=InboundShipment.Status.RECEIVED, inventory_posting_enabled=True,
            )
            shipment.purchase_orders.add(order)
            InboundShipmentLine.objects.create(
                shipment=shipment, product=self.product, purchase_order_line=po_line,
                quantity=5, received_quantity=5,
            )
            shipments.append(shipment)
        client = APIClient(); client.force_authenticate(self.user)
        created = client.post("/api/v1/landed-costs/", {
            "number": "LC-MULTI-CURRENCY", "shipment": shipments[0].pk,
            "shipments": [item.pk for item in shipments], "currency": "EUR",
            "exchange_rate_to_eur": "1", "allocation_method": "quantity",
            "components": [
                {"component_type": "freight", "amount": "100", "currency": "USD", "exchange_rate_to_eur": "0.8"},
                {"component_type": "duty", "amount": "20", "currency": "EUR", "exchange_rate_to_eur": "1"},
            ],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        cost = LandedCost.objects.get(pk=created.data["id"])
        self.assertEqual(cost.shipments.count(), 2)
        self.assertEqual(Decimal(created.data["total_cost_eur"]), Decimal("100"))
        allocated = client.post(f"/api/v1/landed-costs/{cost.pk}/allocate/", {}, format="json")
        self.assertEqual(allocated.status_code, 200, allocated.data)
        posted = client.post(f"/api/v1/landed-costs/{cost.pk}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(cost.valuation_layers.count(), 2)

    def test_factory_receipt_can_reference_multiple_pos_with_same_product(self):
        self.user.is_superuser = True; self.user.save(update_fields=["is_superuser"])
        orders, lines = [], []
        for index in [1, 2]:
            order = PurchaseOrder.objects.create(
                number=f"PO-FACTORY-MULTI-{index}", supplier=self.supplier,
                order_date=date.today(), status=PurchaseOrder.Status.CONFIRMED,
            )
            line = PurchaseOrderLine.objects.create(
                order=order, product=self.product, quantity=5, unit_price=Decimal("2.50")
            )
            orders.append(order); lines.append(line)
        client = APIClient(); client.force_authenticate(self.user)
        created = client.post("/api/v1/factory-inventory-documents/", {
            "number": "FI-MULTI-PO", "document_type": "receipt", "supplier": self.supplier.pk,
            "purchase_order": orders[0].pk, "purchase_orders": [o.pk for o in orders],
            "document_date": str(date.today()), "ownership_status": "company_owned",
            "title_transfer_date": str(date.today()), "title_evidence_reference": "TITLE-MULTI-1",
            "lines": [
                {"product": self.product.pk, "purchase_order_line": line.pk, "inventory_type": "finished", "quantity_delta": "2"}
                for line in lines
            ],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        document = FactoryInventoryDocument.objects.get(pk=created.data["id"])
        self.assertEqual(document.purchase_orders.count(), 2)
        self.assertEqual(document.lines.count(), 2)


class FactoryProductionTaskFlowTests(TestCase):
    def test_confirmed_purchase_order_creates_tracking_task_without_inventory(self):
        user = get_user_model().objects.create_user("production-buyer")
        supplier = Supplier.objects.create(code="PROD-SUP", name="Production supplier")
        product = Product.objects.create(sku="PROD-SKU", name_zh="Production item", supplier=supplier)
        order = PurchaseOrder.objects.create(number="PO-PROD-1", supplier=supplier, order_date=date.today())
        line = PurchaseOrderLine.objects.create(order=order, product=product, quantity=Decimal("12"), unit_price=Decimal("1"))
        transition_purchase_order(order, PurchaseOrder.Status.CONFIRMED, user)
        task = FactoryProductionTask.objects.get(purchase_order_line=line, batch_code="MAIN")
        self.assertEqual(task.planned_quantity, Decimal("12"))
        self.assertEqual(task.status, FactoryProductionTask.Status.PENDING)
        self.assertFalse(FactoryInventorySnapshot.objects.exists())



class FactoryInventoryDocumentApiTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            "factory-controller", "factory@example.com", "test-pass-123"
        )
        self.supplier = Supplier.objects.create(code="FACTORY-1", name="Factory One")
        self.other_supplier = Supplier.objects.create(code="FACTORY-2", name="Factory Two")
        self.product = Product.objects.create(
            sku="FACTORY-SKU-1", name_zh="Factory product", supplier=self.supplier,
            purchase_price=Decimal("3.50"),
        )
        self.order = PurchaseOrder.objects.create(
            number="PO-FACTORY-1", supplier=self.supplier, order_date=date.today(),
            status=PurchaseOrder.Status.SUPPLIER_CONFIRMED,
        )
        self.order_line = PurchaseOrderLine.objects.create(
            order=self.order, product=self.product, quantity=Decimal("10"), unit_price=Decimal("3.50"),
        )
        self.production_task = FactoryProductionTask.objects.create(
            purchase_order_line=self.order_line, planned_quantity=Decimal("10"), staged_quantity=Decimal("10"),
            status=FactoryProductionTask.Status.STAGED, ownership_status=FactoryProductionTask.OwnershipStatus.COMPANY_OWNED,
            title_transfer_date=date.today(), title_evidence_reference="TITLE-TEST-1", created_by=self.user,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def payload(self, *, number, quantity="6", inventory_type="finished", document_type="receipt"):
        return {
            "number": number,
            "document_type": document_type,
            "supplier": self.supplier.pk,
            "purchase_order": self.order.pk if document_type == "receipt" else None,
            "document_date": str(date.today()),
            "notes": "factory inventory test",
            "ownership_status": "company_owned",
            "title_transfer_date": str(date.today()),
            "title_evidence_reference": "TITLE-TEST-1",
            "lines": [{
                "product": self.product.pk,
                "purchase_order_line": self.order_line.pk if document_type == "receipt" else None,
                "production_task": self.production_task.pk if document_type == "receipt" else None,
                "inventory_type": inventory_type,
                "quantity_delta": quantity,
                "notes": "line",
            }],
        }

    def create_and_post(self, payload):
        created = self.client.post("/api/v1/factory-inventory-documents/", payload, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        posted = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/post/", {}, format="json"
        )
        return created, posted

    def test_receipt_posts_po_linked_finished_balance(self):
        created, posted = self.create_and_post(self.payload(number="FI-RECEIPT-1"))
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(posted.data["status"], FactoryInventoryDocument.Status.POSTED)
        balance = FactoryInventorySnapshot.objects.get(
            product=self.product, supplier=self.supplier,
            inventory_type=FactoryInventorySnapshot.InventoryType.FINISHED,
        )
        self.assertEqual(balance.quantity, Decimal("6"))
        self.assertEqual(balance.source_reference, "FI-RECEIPT-1")
        movement = FactoryInventoryMovement.objects.get(document_line__document__number="FI-RECEIPT-1")
        self.assertEqual(movement.balance_after, Decimal("6"))
        readback = self.client.get("/api/v1/factory-inventory-documents/balances/")
        self.assertEqual(readback.status_code, 200)
        self.assertEqual(Decimal(readback.data[0]["quantity"]), Decimal("6"))

    def test_receipt_rejects_supplier_mismatch_and_po_over_receipt(self):
        mismatch = self.payload(number="FI-BAD-SUPPLIER")
        mismatch["supplier"] = self.other_supplier.pk
        rejected = self.client.post("/api/v1/factory-inventory-documents/", mismatch, format="json")
        self.assertEqual(rejected.status_code, 400)

        _, first = self.create_and_post(self.payload(number="FI-RECEIPT-6", quantity="6"))
        self.assertEqual(first.status_code, 200, first.data)
        second_created = self.client.post(
            "/api/v1/factory-inventory-documents/",
            self.payload(number="FI-RECEIPT-5", quantity="5"), format="json",
        )
        self.assertEqual(second_created.status_code, 201, second_created.data)
        second = self.client.post(
            f"/api/v1/factory-inventory-documents/{second_created.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(second.status_code, 409)

    def test_completion_moves_wip_to_finished_without_negative_balance(self):
        wip_receipt = self.payload(number="FI-WIP-1", quantity="8", inventory_type="wip")
        _, posted = self.create_and_post(wip_receipt)
        self.assertEqual(posted.status_code, 200, posted.data)
        completion = {
            "number": "FI-COMPLETE-1",
            "document_type": "completion",
            "supplier": self.supplier.pk,
            "purchase_order": None,
            "document_date": str(date.today()),
            "lines": [
                {"product": self.product.pk, "inventory_type": "wip", "quantity_delta": "-5"},
                {"product": self.product.pk, "inventory_type": "finished", "quantity_delta": "5"},
            ],
        }
        _, completed = self.create_and_post(completion)
        self.assertEqual(completed.status_code, 200, completed.data)
        balances = {
            row["inventory_type"]: Decimal(row["quantity"])
            for row in self.client.get("/api/v1/factory-inventory-documents/balances/").data
        }
        self.assertEqual(balances, {"wip": Decimal("3"), "finished": Decimal("5")})

        excessive = {**completion, "number": "FI-COMPLETE-2", "lines": [
            {"product": self.product.pk, "inventory_type": "wip", "quantity_delta": "-4"},
            {"product": self.product.pk, "inventory_type": "finished", "quantity_delta": "4"},
        ]}
        created = self.client.post("/api/v1/factory-inventory-documents/", excessive, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        failed = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(failed.status_code, 409)

    def test_posted_document_is_immutable_and_snapshot_endpoint_is_read_only(self):
        created, posted = self.create_and_post(self.payload(number="FI-LOCKED-1", quantity="2"))
        self.assertEqual(posted.status_code, 200, posted.data)
        changed = self.client.patch(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/",
            {"notes": "must not change"}, format="json",
        )
        self.assertEqual(changed.status_code, 400)
        cancelled = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/cancel/",
            {"reason": "posted record"}, format="json",
        )
        self.assertEqual(cancelled.status_code, 409)
        snapshot_write = self.client.post("/api/v1/factory-inventory/", {}, format="json")
        self.assertEqual(snapshot_write.status_code, 405)

    def test_posted_receipt_can_be_reversed_once_with_auditable_movement(self):
        created, posted = self.create_and_post(self.payload(number="FI-REVERSE-SEED", quantity="2"))
        self.assertEqual(posted.status_code, 200, posted.data)
        reversal = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/reverse/",
            {"reason": "test correction"}, format="json",
        )
        self.assertEqual(reversal.status_code, 201, reversal.data)
        reversed_post = self.client.post(
            f"/api/v1/factory-inventory-documents/{reversal.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(reversed_post.status_code, 200, reversed_post.data)
        balance = FactoryInventorySnapshot.objects.get(
            product=self.product, supplier=self.supplier, inventory_type="finished"
        )
        self.assertEqual(balance.quantity, Decimal("0"))
        duplicate = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/reverse/",
            {"reason": "duplicate reversal"}, format="json",
        )
        self.assertEqual(duplicate.status_code, 409)

    def test_dispatch_requires_inbound_shipment_and_marks_planned_batch_departed(self):
        _, receipt = self.create_and_post(self.payload(number="FI-DISPATCH-SEED", quantity="7"))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        missing_batch = {
            "number": "FI-DISPATCH-MISSING",
            "document_type": "dispatch",
            "supplier": self.supplier.pk,
            "document_date": str(date.today()),
            "lines": [{
                "product": self.product.pk,
                "inventory_type": "finished",
                "quantity_delta": "-2",
            }],
        }
        rejected = self.client.post("/api/v1/factory-inventory-documents/", missing_batch, format="json")
        self.assertEqual(rejected.status_code, 400)

        shipment = InboundShipment.objects.create(
            reference="FACTORY-CONTAINER-1", container_number="MSCU1234567",
            status=InboundShipment.Status.PLANNED,
        )
        shipment.purchase_orders.add(self.order)
        shipment_line = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, purchase_order_line=self.order_line, quantity=Decimal("2")
        )
        dispatch = {**missing_batch, "number": "FI-DISPATCH-1", "inbound_shipment": shipment.pk,
                    "purchase_order": self.order.pk}
        dispatch["lines"][0].update({
            "purchase_order_line": self.order_line.pk, "production_task": self.production_task.pk,
            "inbound_shipment_line": shipment_line.pk,
        })
        created = self.client.post("/api/v1/factory-inventory-documents/", dispatch, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        posted = self.client.post(
            f"/api/v1/factory-inventory-documents/{created.data['id']}/post/", {}, format="json"
        )
        self.assertEqual(posted.status_code, 200, posted.data)
        shipment.refresh_from_db()
        self.assertEqual(shipment.status, InboundShipment.Status.DEPARTED)
        self.assertEqual(shipment.actual_departure, date.today())
        shipment_line.refresh_from_db()
        self.assertEqual(shipment_line.factory_dispatched_quantity, Decimal("2"))
        balance = FactoryInventorySnapshot.objects.get(
            product=self.product, supplier=self.supplier,
            inventory_type=FactoryInventorySnapshot.InventoryType.FINISHED,
        )
        self.assertEqual(balance.quantity, Decimal("5"))

    def test_legacy_balance_requires_evidence_and_creates_auditable_verification_adjustment(self):
        snapshot = FactoryInventorySnapshot.objects.create(product=self.product, supplier=self.supplier, inventory_type="finished", quantity=Decimal("20"), snapshot_date=date.today(), source_reference="LEGACY-IMPORT", provenance_status="legacy_unverified")
        missing = self.client.post(f"/api/v1/factory-inventory/{snapshot.pk}/verify/", {"verified_quantity": "18", "verification_date": str(date.today()), "evidence_reference": "", "notes": "ok"}, format="json")
        self.assertEqual(missing.status_code, 400)
        verified = self.client.post(f"/api/v1/factory-inventory/{snapshot.pk}/verify/", {"verified_quantity": "18", "verification_date": str(date.today()), "evidence_reference": "COUNT-2026-001", "notes": "盘点与供应商签认一致"}, format="json")
        self.assertEqual(verified.status_code, 201, verified.data)
        snapshot.refresh_from_db();self.assertEqual(snapshot.quantity, Decimal("20"));self.assertEqual(snapshot.provenance_status, "legacy_unverified")
        verification = FactoryInventoryVerification.objects.get(source_snapshot=snapshot)
        self.assertEqual(verification.original_quantity, Decimal("20"));self.assertEqual(verification.verified_quantity, Decimal("18"));self.assertEqual(verification.quantity_difference, Decimal("-2"))
        movement = FactoryInventoryMovement.objects.get(inventory_verification=verification)
        self.assertEqual(movement.quantity_delta, Decimal("-2"));self.assertEqual(movement.balance_after, Decimal("18"))
        balance = self.client.get("/api/v1/factory-inventory-documents/balances/").data[0]
        self.assertEqual(Decimal(balance["quantity"]), Decimal("18"));self.assertEqual(balance["provenance_status"], "verified");self.assertEqual(balance["evidence_reference"], "COUNT-2026-001")
        self.assertTrue(AuditEvent.objects.filter(action="purchasing.factory_inventory.verified", entity_id=str(verification.pk)).exists())
        duplicate = self.client.post(f"/api/v1/factory-inventory/{snapshot.pk}/verify/", {"verified_quantity": "18", "verification_date": str(date.today()), "evidence_reference": "COUNT-2026-002", "notes": "重复核验测试"}, format="json")
        self.assertEqual(duplicate.status_code, 409)

    def test_verified_snapshot_cannot_be_verified(self):
        snapshot = FactoryInventorySnapshot.objects.create(product=self.product, supplier=self.supplier, inventory_type="finished", quantity=Decimal("2"), snapshot_date=date.today(), source_reference="VERIFIED", provenance_status="verified")
        rejected = self.client.post(f"/api/v1/factory-inventory/{snapshot.pk}/verify/", {"verified_quantity": "2", "verification_date": str(date.today()), "evidence_reference": "COUNT-OK", "notes": "already verified"}, format="json")
        self.assertEqual(rejected.status_code, 409)


class FactoryProductionTransitionApiTests(TestCase):
    def setUp(self):
        self.user=get_user_model().objects.create_superuser("production-controller","production@example.com","test-pass-123")
        self.supplier=Supplier.objects.create(code="TRANS-SUP",name="Transition Supplier")
        self.other_supplier=Supplier.objects.create(code="TRANS-OTHER",name="Other Supplier")
        self.product=Product.objects.create(sku="TRANS-PCS",name_zh="按件商品",supplier=self.supplier,base_uom="PCS")
        self.order=PurchaseOrder.objects.create(number="PO-TRANS-1",supplier=self.supplier,order_date=date.today(),status=PurchaseOrder.Status.CONFIRMED)
        self.line=PurchaseOrderLine.objects.create(order=self.order,product=self.product,quantity=Decimal("10"),unit_price=Decimal("1"))
        self.task=FactoryProductionTask.objects.create(purchase_order_line=self.line,planned_quantity=Decimal("10"),created_by=self.user)
        self.site=SupplierFactorySite.objects.create(supplier=self.supplier,code="SITE-1",name="生产点一")
        self.other_site=SupplierFactorySite.objects.create(supplier=self.other_supplier,code="SITE-X",name="其他生产点")
        self.client=APIClient();self.client.force_authenticate(self.user)

    def progress(self,**changes):
        payload={"report_date":str(date.today()),"source_stage":"unstarted","target_stage":"in_production","quantity":"4","factory_site":self.site.pk,"notes":"transition test"}
        payload.update(changes)
        return self.client.post(f"/api/v1/factory-production-tasks/{self.task.pk}/report-progress/",payload,format="json")

    def test_stage_transition_moves_quantity_and_keeps_audit_snapshot(self):
        result=self.progress()
        self.assertEqual(result.status_code,200,result.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.in_production_quantity,Decimal("4"))
        self.assertEqual(self.task.dispatched_quantity,Decimal("0"))
        self.assertEqual(self.task.factory_site,self.site)
        update=FactoryProductionUpdate.objects.get(task=self.task)
        self.assertEqual((update.source_stage,update.target_stage,update.quantity_delta),("unstarted","in_production",Decimal("4")))

    def test_piece_unit_rejects_fraction_and_wrong_supplier_site(self):
        fractional=self.progress(quantity="0.5")
        self.assertEqual(fractional.status_code,400,fractional.data)
        wrong_site=self.progress(factory_site=self.other_site.pk)
        self.assertEqual(wrong_site.status_code,400,wrong_site.data)

    def test_invalid_jump_and_overdraw_are_rejected(self):
        jump=self.progress(source_stage="unstarted",target_stage="staged")
        self.assertEqual(jump.status_code,400,jump.data)
        overdraw=self.progress(quantity="11")
        self.assertEqual(overdraw.status_code,409,overdraw.data)

    def test_title_transfer_is_separate_and_requires_evidence(self):
        missing=self.client.post(f"/api/v1/factory-production-tasks/{self.task.pk}/transfer-title/",{"ownership_status":"company_owned"},format="json")
        self.assertEqual(missing.status_code,400,missing.data)
        valid=self.client.post(f"/api/v1/factory-production-tasks/{self.task.pk}/transfer-title/",{"ownership_status":"company_owned","title_transfer_date":str(date.today()),"title_evidence_reference":"TITLE-TRANS-1"},format="json")
        self.assertEqual(valid.status_code,200,valid.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.title_evidence_reference,"TITLE-TRANS-1")

    def test_same_product_in_two_purchase_orders_stays_po_traceable(self):
        order2=PurchaseOrder.objects.create(number="PO-TRANS-2",supplier=self.supplier,order_date=date.today())
        line2=PurchaseOrderLine.objects.create(order=order2,product=self.product,quantity=Decimal("7"),unit_price=Decimal("1"))
        transition_purchase_order(order2,PurchaseOrder.Status.CONFIRMED,self.user)
        tasks=FactoryProductionTask.objects.filter(purchase_order_line__product=self.product)
        self.assertEqual(tasks.count(),2)
        self.assertSetEqual(set(tasks.values_list("purchase_order_line__order__number",flat=True)),{"PO-TRANS-1","PO-TRANS-2"})
