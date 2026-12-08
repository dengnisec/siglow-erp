from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from io import BytesIO
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework.test import APIClient
from openpyxl import load_workbook
from accounts.permissions import FINANCE_SUPERVISOR, WAREHOUSE
from catalog.models import Customer, Product
from core.models import OperationalAlert
from fulfillment.models import DeliveryNote
from purchasing.models import InboundShipment, InboundShipmentLine, InventoryValuationLayer
from sales.models import CreditNote, SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine
from .models import (
    InventoryCount, InventoryCountLine, InventoryLocation, InventoryReservation, InventoryTransfer,
    InventoryHold, InventoryHoldLine, InventoryHoldRelease, PickingLine, PickingList, SalesReturn, SalesReturnDisposition, StockMovement, StorageBin, WarehouseZone,
)
from .services import (
    available_quantity,
    create_movement,
    inventory_aging_report,
    complete_inventory_transfer,
    confirm_inventory_transfer,
    complete_sales_return,
    quantity_at,
    reserve_order,
    reserved_quantity,
    reverse_movement,
    approve_sales_return,
    activate_inventory_hold,
    inspect_sales_return,
    receive_sales_return,
    release_expired_reservations,
    release_inventory_hold,
    start_inventory_count,
)
from .serializers import InventoryHoldLineSerializer, InventoryTransferLineSerializer


class InventoryQuantityPrecisionTests(TestCase):
    def setUp(self):
        self.piece = Product.objects.create(sku="INV-QTY-PCS", name_zh="整数库存商品", base_uom="PCS")
        self.weight = Product.objects.create(sku="INV-QTY-KG", name_zh="称重库存商品", base_uom="KG")

    def test_transfer_and_hold_reject_piece_fraction(self):
        for serializer_class in (InventoryTransferLineSerializer, InventoryHoldLineSerializer):
            serializer = serializer_class(data={"product": self.piece.pk, "quantity": "1.500"})
            self.assertFalse(serializer.is_valid())
            self.assertIn("quantity", serializer.errors)

    def test_transfer_allows_weight_fraction(self):
        serializer = InventoryTransferLineSerializer(data={"product": self.weight.pk, "quantity": "1.500"})
        self.assertTrue(serializer.is_valid(), serializer.errors)


class InventoryLedgerTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("tester", password="test-pass-123")
        self.product = Product.objects.create(sku="SKU-1", name_zh="测试产品")
        self.supplier = InventoryLocation.objects.create(code="SUP", name="供应商", kind="supplier")
        self.main = InventoryLocation.objects.create(code="MAIN", name="主仓")
        self.customer = InventoryLocation.objects.create(code="CUS", name="客户", kind="customer")

    def test_ledger_balance_is_incoming_minus_outgoing(self):
        now = datetime.now(timezone.utc)
        StockMovement.objects.create(product=self.product, source_location=self.supplier, destination_location=self.main, quantity=10, movement_date=now, reference="IN-1", created_by=self.user)
        StockMovement.objects.create(product=self.product, source_location=self.main, destination_location=self.customer, quantity=3, movement_date=now, reference="OUT-1", created_by=self.user)
        self.assertEqual(quantity_at(self.product.id, self.main.id), Decimal("7"))

    def test_movement_rejects_same_location(self):
        movement = StockMovement(product=self.product, source_location=self.main, destination_location=self.main, quantity=1, movement_date=datetime.now(timezone.utc), reference="BAD")
        with self.assertRaises(ValidationError):
            movement.full_clean()

    def test_reservation_separates_on_hand_and_available(self):
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="RECEIPT-1", movement_type="receipt", user=self.user,
        )
        from catalog.models import Customer
        customer = Customer.objects.create(code="C-RES", name="预留客户", market="chinese")
        order = SalesOrder.objects.create(number="SO-RES", customer=customer, order_date="2026-10-09", status="confirmed")
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=6, unit_price=1)
        reserve_order(order, self.main, self.user)
        self.assertEqual(quantity_at(self.product.id, self.main.id), Decimal("10"))
        self.assertEqual(reserved_quantity(self.product.id, self.main.id), Decimal("6"))
        self.assertEqual(available_quantity(self.product.id, self.main.id), Decimal("4"))
        self.assertTrue(InventoryReservation.objects.filter(order_line__order=order, status="active").exists())

    def test_reservation_aggregates_duplicate_product_lines_before_allocating(self):
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="RECEIPT-DUPLICATE", movement_type="receipt", user=self.user,
        )
        customer = Customer.objects.create(code="C-DUP", name="重复商品客户", market="chinese")
        order = SalesOrder.objects.create(
            number="SO-DUPLICATE-LINES", customer=customer, order_date="2026-10-09", status="confirmed"
        )
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=6, unit_price=1)
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=6, unit_price=1)
        with self.assertRaisesMessage(ValidationError, "库存不足"):
            reserve_order(order, self.main, self.user)
        self.assertFalse(InventoryReservation.objects.filter(order_line__order=order).exists())

    def test_expired_reservation_is_released_and_returns_order_to_confirmed(self):
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="RECEIPT-EXPIRY", movement_type="receipt", user=self.user,
        )
        customer = Customer.objects.create(code="C-EXP", name="预留过期客户", market="chinese")
        order = SalesOrder.objects.create(
            number="SO-EXPIRY", customer=customer, order_date="2026-10-09", status="confirmed"
        )
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=4, unit_price=1)
        expired_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        reserve_order(order, self.main, self.user, expires_at=expired_at)
        self.assertEqual(release_expired_reservations(now=datetime.now(timezone.utc), user=self.user), 1)
        order.refresh_from_db()
        reservation = InventoryReservation.objects.get(order_line__order=order)
        self.assertEqual(order.status, SalesOrder.Status.CONFIRMED)
        self.assertEqual(reservation.status, InventoryReservation.Status.RELEASED)
        self.assertEqual(reservation.quantity, Decimal("0"))
        self.assertEqual(available_quantity(self.product.id, self.main.id), Decimal("10"))

    def test_internal_movement_rejects_negative_stock(self):
        with self.assertRaises(ValidationError):
            create_movement(
                product=self.product, source_location=self.main, destination_location=self.customer,
                quantity=1, reference="OVERSELL", movement_type="shipment", user=self.user,
            )

    def test_reversal_creates_opposite_movement_and_restores_balance(self):
        original = create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="RECEIPT-REV", movement_type="receipt", user=self.user,
        )
        reversal = reverse_movement(movement=original, reason="录入错误", user=self.user)
        self.assertEqual(reversal.reversal_of, original)
        self.assertEqual(reversal.source_location, self.main)
        self.assertEqual(reversal.destination_location, self.supplier)
        self.assertEqual(quantity_at(self.product.id, self.main.id), Decimal("0"))

    def test_movement_cannot_be_reversed_twice(self):
        original = create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="RECEIPT-ONCE", movement_type="receipt", user=self.user,
        )
        reverse_movement(movement=original, reason="首次冲销", user=self.user)
        with self.assertRaises(ValidationError):
            reverse_movement(movement=original, reason="重复冲销", user=self.user)

    def test_reversal_rejects_when_it_would_make_internal_stock_negative(self):
        original = create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=5, reference="RECEIPT-CONSUMED", movement_type="receipt", user=self.user,
        )
        create_movement(
            product=self.product, source_location=self.main, destination_location=self.customer,
            quantity=5, reference="SHIP-CONSUMED", movement_type="shipment", user=self.user,
        )
        with self.assertRaises(ValidationError):
            reverse_movement(movement=original, reason="库存已经发出", user=self.user)

    def test_aging_report_consumes_oldest_receipt_first(self):
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=10, reference="OLD", movement_type="receipt", user=self.user,
            received_date=date.today() - timedelta(days=400),
        )
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=5, reference="NEW", movement_type="receipt", user=self.user,
            received_date=date.today() - timedelta(days=20),
        )
        create_movement(
            product=self.product, source_location=self.main, destination_location=self.customer,
            quantity=6, reference="SHIP", movement_type="shipment", user=self.user,
        )
        report = inventory_aging_report(location_id=self.main.pk)
        self.assertEqual(report["totals"]["over_365"], "4.000")
        self.assertEqual(report["totals"]["0_90"], "5.000")

    def test_aging_report_defaults_to_internal_locations(self):
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=3, reference="INTERNAL-ONLY", movement_type="receipt", user=self.user,
            received_date=date.today(),
        )
        create_movement(
            product=self.product, source_location=self.main, destination_location=self.customer,
            quantity=1, reference="CUSTOMER-STOCK", movement_type="shipment", user=self.user,
        )
        report = inventory_aging_report()
        self.assertTrue(report["rows"])
        self.assertEqual({row["location_code"] for row in report["rows"]}, {"MAIN"})

    def test_aging_report_excludes_reversed_receipts_and_inactive_products(self):
        reversed_receipt = create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=4, reference="REVERSED-RECEIPT", movement_type="receipt", user=self.user,
            received_date=date.today() - timedelta(days=12),
        )
        reverse_movement(movement=reversed_receipt, reason="receipt entered twice", user=self.user)
        inactive = Product.objects.create(sku="SKU-INACTIVE", name_zh="Inactive", active=False)
        create_movement(
            product=inactive, source_location=self.supplier, destination_location=self.main,
            quantity=9, reference="INACTIVE-RECEIPT", movement_type="receipt", user=self.user,
            received_date=date.today() - timedelta(days=10),
        )
        report = inventory_aging_report(location_id=self.main.pk)
        self.assertEqual(report["rows"], [])
        self.assertEqual(report["totals"]["0_90"], "0")

    def test_aging_report_tracks_expiry_value_filters_and_pagination(self):
        self.product.purchase_price = Decimal("2.50")
        self.product.save(update_fields=["purchase_price"])
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=3, reference="EXPIRING-LOT", movement_type="receipt", user=self.user,
            received_date=date.today() - timedelta(days=100),
            expiry_date=date.today() + timedelta(days=30),
        )
        report = inventory_aging_report(
            location_id=self.main.pk, expiry_status="expiring", offset=0, limit=1,
        )
        self.assertEqual(report["total_rows"], 1)
        self.assertEqual(report["limit"], 1)
        self.assertEqual(report["rows"][0]["source_reference"], "EXPIRING-LOT")
        self.assertEqual(report["rows"][0]["expiry_status"], "expiring")
        self.assertEqual(report["rows"][0]["inventory_value_eur"], "7.5000")
        self.assertEqual(report["value_totals_eur"]["91_180"], "7.5000")


class StockMovementApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.warehouse_user = get_user_model().objects.create_user("warehouse-api", password="test-pass-123")
        self.warehouse_user.groups.add(Group.objects.create(name=WAREHOUSE))
        self.admin_user = get_user_model().objects.create_superuser("inventory-admin", "admin@example.com", "test-pass-123")
        self.product = Product.objects.create(sku="SKU-API", name_zh="接口测试产品")
        self.supplier = InventoryLocation.objects.create(code="SUP-API", name="供应商", kind="supplier")
        self.main = InventoryLocation.objects.create(code="MAIN-API", name="主仓")
        self.movement = create_movement(
            product=self.product,
            source_location=self.supplier,
            destination_location=self.main,
            quantity=8,
            reference="API-RECEIPT",
            movement_type="receipt",
            user=self.admin_user,
        )

    def test_standard_create_update_delete_endpoints_are_disabled(self):
        self.client.force_authenticate(self.warehouse_user)
        payload = {
            "product": self.product.pk,
            "source_location": self.supplier.pk,
            "destination_location": self.main.pk,
            "quantity": "1",
            "reference": "DIRECT-CREATE",
            "movement_type": "receipt",
        }
        self.assertEqual(self.client.post("/api/v1/stock-movements/", payload, format="json").status_code, 405)
        detail_url = f"/api/v1/stock-movements/{self.movement.pk}/"
        self.assertEqual(self.client.patch(detail_url, {"quantity": "99"}, format="json").status_code, 405)
        self.assertEqual(self.client.delete(detail_url).status_code, 405)

    def test_only_admin_can_reverse_movement(self):
        reverse_url = f"/api/v1/stock-movements/{self.movement.pk}/reverse/"
        self.client.force_authenticate(self.warehouse_user)
        self.assertEqual(self.client.post(reverse_url, {"reason": "仓库尝试"}, format="json").status_code, 403)
        self.client.force_authenticate(self.admin_user)
        response = self.client.post(reverse_url, {"reason": "管理员确认录入错误"}, format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["reversal_of"], self.movement.pk)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("0"))

    def test_reverse_endpoint_rejects_duplicate_reversal(self):
        self.client.force_authenticate(self.admin_user)
        reverse_url = f"/api/v1/stock-movements/{self.movement.pk}/reverse/"
        self.assertEqual(self.client.post(reverse_url, {"reason": "首次冲销"}, format="json").status_code, 201)
        self.assertEqual(self.client.post(reverse_url, {"reason": "再次冲销"}, format="json").status_code, 409)

    def test_movement_detail_exposes_audit_and_product_context(self):
        self.client.force_authenticate(self.admin_user)
        response = self.client.get(f"/api/v1/stock-movements/{self.movement.pk}/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["product_sku"], "SKU-API")
        self.assertEqual(response.data["product_name"], "接口测试产品")
        self.assertEqual(response.data["source_name"], "供应商")
        self.assertEqual(response.data["destination_name"], "主仓")
        self.assertEqual(response.data["created_by_name"], "inventory-admin")
        self.assertEqual(response.data["movement_type_label"], "收货")
        self.assertTrue(response.data["can_reverse"])

    def test_summary_returns_global_counts_and_audit_states(self):
        self.client.force_authenticate(self.warehouse_user)
        response = self.client.get("/api/v1/stock-movements/summary/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["total"], 1)
        self.assertEqual(response.data["by_type"]["receipt"], 1)
        self.assertEqual(response.data["effective"], 1)
        self.assertEqual(response.data["reversed"], 0)
        self.assertEqual(response.data["reversal"], 0)


class InventoryCountApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.warehouse_user = get_user_model().objects.create_user("count-warehouse", password="test-pass-123")
        self.warehouse_user.groups.add(Group.objects.create(name=WAREHOUSE))
        self.admin_user = get_user_model().objects.create_superuser("count-admin", "count@example.com", "test-pass-123")
        self.product = Product.objects.create(
            sku="COUNT-SKU-1",
            source_reference="COUNT-REF-1",
            ean="8000000000001",
            attach_barcodes="8000000000002",
            name_zh="盘点商品",
            position_code="A-01-02",
            base_uom="PCS",
            package_quantity=Decimal("10"),
            units_per_case=40,
            source_system="panda",
            source_id="COUNT-PANDA-1",
        )
        self.extra_product = Product.objects.create(sku="COUNT-EXTRA", name_zh="遗漏商品")
        self.supplier = InventoryLocation.objects.create(code="COUNT-SUP", name="供应商", kind="supplier")
        self.main = InventoryLocation.objects.create(code="COUNT-MAIN", name="盘点主仓")
        self.customer = InventoryLocation.objects.create(code="COUNT-CUS", name="客户", kind="customer")
        create_movement(
            product=self.product,
            source_location=self.supplier,
            destination_location=self.main,
            quantity=10,
            reference="COUNT-OPENING",
            movement_type="receipt",
            user=self.admin_user,
        )
        self.client.force_authenticate(self.warehouse_user)

    def create_and_start(self, number="IC-TEST-1"):
        created = self.client.post(
            "/api/v1/inventory-counts/",
            {"number": number, "location": self.main.pk, "notes": "测试盘点"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        started = self.client.post(f"/api/v1/inventory-counts/{created.data['id']}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        return started

    def test_start_creates_snapshot_and_freezes_location(self):
        started = self.create_and_start()
        self.assertEqual(started.data["status"], "counting")
        self.assertEqual(len(started.data["lines"]), 1)
        line = started.data["lines"][0]
        self.assertEqual(line["expected_quantity"], "10.000")
        self.assertEqual(line["source_reference"], "COUNT-REF-1")
        self.assertEqual(line["ean"], "8000000000001")
        self.assertEqual(line["attach_barcodes"], "8000000000002")
        self.assertEqual(line["position_code"], "A-01-02")
        self.assertEqual(line["base_uom"], "PCS")
        self.assertEqual(line["package_quantity"], "10.000")
        self.assertEqual(line["units_per_case"], 40)
        self.assertIn(f"/api/v1/products/{self.product.pk}/image/", line["image_url"])
        with self.assertRaises(ValidationError):
            create_movement(
                product=self.product,
                source_location=self.main,
                destination_location=self.customer,
                quantity=1,
                reference="COUNT-FROZEN",
                movement_type="shipment",
                user=self.warehouse_user,
            )

    def test_scope_preview_returns_count_without_creating_task(self):
        before = InventoryCount.objects.count()
        preview = self.client.post(
            "/api/v1/inventory-counts/preview/",
            {"location": self.main.pk, "workload_limit": 100, "product_tokens": [self.product.ean]},
            format="json",
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data["line_count"], 1)
        self.assertTrue(preview.data["within_limit"])
        self.assertEqual(preview.data["resolved_product_ids"], [self.product.pk])
        self.assertEqual(InventoryCount.objects.count(), before)

    def test_start_rejects_zero_line_scope_and_keeps_draft(self):
        empty_location = InventoryLocation.objects.create(code="COUNT-EMPTY", name="空仓", kind="internal")
        created = self.client.post(
            "/api/v1/inventory-counts/",
            {"number": "IC-EMPTY", "location": empty_location.pk},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        started = self.client.post(f"/api/v1/inventory-counts/{created.data['id']}/start/", {}, format="json")
        self.assertEqual(started.status_code, 409, started.data)
        self.assertIn("不能启动空盘点任务", str(started.data))
        self.assertEqual(InventoryCount.objects.get(pk=created.data["id"]).status, InventoryCount.Status.DRAFT)

    def test_risk_preview_is_read_only(self):
        create_movement(
            product=self.product,
            source_location=self.supplier,
            destination_location=self.main,
            quantity=1,
            reference="COUNT-RISK-ADJUSTMENT",
            movement_type="adjustment",
            user=self.admin_user,
        )
        before = InventoryCount.objects.count()
        preview = self.client.post(
            "/api/v1/cycle-count-schedules/generate-risk/",
            {"preview_only": True, "risk_threshold": 20, "max_lines_per_task": 100},
            format="json",
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertGreaterEqual(preview.data["candidate_count"], 1)
        self.assertGreaterEqual(preview.data["task_count"], 1)
        self.assertEqual(InventoryCount.objects.count(), before)

    def test_start_and_manual_add_exclude_inactive_products(self):
        inactive = Product.objects.create(sku="COUNT-INACTIVE", name_zh="Inactive", active=False)
        create_movement(
            product=inactive,
            source_location=self.supplier,
            destination_location=self.main,
            quantity=7,
            reference="COUNT-INACTIVE-OPENING",
            movement_type="receipt",
            user=self.admin_user,
        )
        started = self.create_and_start("IC-ACTIVE-ONLY")
        self.assertNotIn(inactive.sku, [line["sku"] for line in started.data["lines"]])
        response = self.client.post(
            f"/api/v1/inventory-counts/{started.data['id']}/add-product/",
            {"sku": inactive.sku},
            format="json",
        )
        self.assertEqual(response.status_code, 409)

    def test_list_handles_more_than_sqlite_expression_depth_products(self):
        products = Product.objects.bulk_create([
            Product(sku=f"COUNT-BULK-{index:04d}", name_zh=f"批量盘点商品 {index}")
            for index in range(1001)
        ])
        inventory_count = InventoryCount.objects.create(
            number="IC-BULK-LIST",
            location=self.main,
            status=InventoryCount.Status.COUNTING,
            created_by=self.warehouse_user,
        )
        InventoryCountLine.objects.bulk_create([
            InventoryCountLine(
                inventory_count=inventory_count,
                product=product,
                expected_quantity=0,
            )
            for product in products
        ])

        listed = self.client.get("/api/v1/inventory-counts/")

        self.assertEqual(listed.status_code, 200, listed.data)
        rows = listed.data.get("results", listed.data)
        bulk_count = next(row for row in rows if row["id"] == inventory_count.pk)
        self.assertEqual(bulk_count["line_count"], 1001)
        self.assertNotIn("lines", bulk_count)
        detail = self.client.get(f"/api/v1/inventory-counts/{inventory_count.pk}/")
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(len(detail.data["lines"]), 1001)

    def test_count_submit_and_admin_post_creates_adjustment(self):
        started = self.create_and_start()
        count_id = started.data["id"]
        line_id = started.data["lines"][0]["id"]
        saved = self.client.post(
            f"/api/v1/inventory-counts/{count_id}/save-lines/",
            {"lines": [{"id": line_id, "counted_quantity": "8"}]},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)
        submitted = self.client.post(f"/api/v1/inventory-counts/{count_id}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        self.assertEqual(submitted.data["status"], "review")
        self.assertEqual(
            self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json").status_code,
            403,
        )
        reason = self.client.post(
            f"/api/v1/inventory-counts/{count_id}/save-lines/",
            {"lines": [{"id": line_id, "variance_reason": "仓库实盘短少"}]},
            format="json",
        )
        self.assertEqual(reason.status_code, 200, reason.data)
        self.client.force_authenticate(self.admin_user)
        posted = self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(posted.data["status"], "posted")
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("8"))
        self.assertEqual(StockMovement.objects.filter(reference__startswith="COUNT-IC-TEST-1-").count(), 1)

    def test_counting_can_save_variance_reason_before_submit(self):
        started = self.create_and_start("IC-EARLY-REASON")
        line_id = started.data["lines"][0]["id"]
        saved = self.client.post(
            f"/api/v1/inventory-counts/{started.data['id']}/save-lines/",
            {"lines": [{"id": line_id, "counted_quantity": "8", "variance_reason": "现场短少两件"}]},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data["lines"][0]["difference"], "-2.000")
        self.assertEqual(saved.data["lines"][0]["variance_reason"], "现场短少两件")

    def _create_active_hold(self, quantity=Decimal("4")):
        quarantine = InventoryLocation.objects.create(
            code=f"COUNT-HOLD-{quantity}", name="盘点冻结区", kind=InventoryLocation.Kind.QUARANTINE,
        )
        hold = InventoryHold.objects.create(
            number=f"FH-COUNT-TEST-{quantity}",
            source_location=self.main,
            quarantine_location=quarantine,
            reason_code=InventoryHold.ReasonCode.QUALITY,
            reason="盘点冻结测试",
            created_by=self.admin_user,
        )
        line = InventoryHoldLine.objects.create(hold=hold, product=self.product, quantity=quantity)
        activate_inventory_hold(inventory_hold=hold, user=self.admin_user)
        line.refresh_from_db()
        return hold, line, quarantine

    def _create_start_submit_quarantine_count(self, quarantine, counted, number):
        created = self.client.post(
            "/api/v1/inventory-counts/",
            {"number": number, "location": quarantine.pk, "notes": "冻结区盘点"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        started = self.client.post(f"/api/v1/inventory-counts/{created.data['id']}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        self.assertEqual(started.data["location_kind"], "quarantine")
        line_id = started.data["lines"][0]["id"]
        saved = self.client.post(
            f"/api/v1/inventory-counts/{created.data['id']}/save-lines/",
            {"lines": [{"id": line_id, "counted_quantity": str(counted), "variance_reason": "冻结区复盘差异"}]},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)
        submitted = self.client.post(f"/api/v1/inventory-counts/{created.data['id']}/submit/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        return created.data["id"]

    def test_quarantine_count_shortage_reconciles_hold(self):
        hold, hold_line, quarantine = self._create_active_hold()
        count_id = self._create_start_submit_quarantine_count(quarantine, Decimal("3"), "IC-QUARANTINE-SHORT")
        self.client.force_authenticate(self.admin_user)
        posted = self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        hold.refresh_from_db()
        hold_line.refresh_from_db()
        self.assertEqual(quantity_at(self.product.pk, quarantine.pk), Decimal("3"))
        self.assertEqual(hold_line.released_quantity, Decimal("1"))
        self.assertEqual(hold.status, InventoryHold.Status.PARTIALLY_RELEASED)
        self.assertTrue(InventoryHoldRelease.objects.filter(hold=hold, disposition="other").exists())

    def test_quarantine_count_surplus_creates_count_variance_hold(self):
        _hold, _hold_line, quarantine = self._create_active_hold()
        count_id = self._create_start_submit_quarantine_count(quarantine, Decimal("5"), "IC-QUARANTINE-SURPLUS")
        self.client.force_authenticate(self.admin_user)
        posted = self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(quantity_at(self.product.pk, quarantine.pk), Decimal("5"))
        variance_hold = InventoryHold.objects.get(source_type="inventory_count", source_reference="IC-QUARANTINE-SURPLUS")
        self.assertEqual(variance_hold.status, InventoryHold.Status.ACTIVE)
        self.assertEqual(variance_hold.lines.get().quantity, Decimal("1"))

    def test_download_count_checklist_xlsx(self):
        shipment = InboundShipment.objects.create(
            reference="COUNT-COST-SHIPMENT",
            status=InboundShipment.Status.RECEIVED,
            target_location=self.main,
        )
        shipment_line = InboundShipmentLine.objects.create(
            shipment=shipment,
            product=self.product,
            quantity=Decimal("10"),
            received_quantity=Decimal("10"),
        )
        InventoryValuationLayer.objects.create(
            product=self.product,
            shipment_line=shipment_line,
            cost_status=InventoryValuationLayer.CostStatus.BASE,
            quantity=Decimal("10"),
            base_unit_cost_eur=Decimal("3.25"),
            landed_unit_cost_eur=Decimal("0"),
            total_unit_cost_eur=Decimal("3.25"),
            posted_at=datetime.now(timezone.utc),
        )
        create_movement(
            product=self.extra_product,
            source_location=self.supplier,
            destination_location=self.main,
            quantity=4,
            reference="COUNT-UNVALUED-OPENING",
            movement_type="receipt",
            user=self.admin_user,
        )
        started = self.create_and_start("IC-XLSX")
        line_ids = {line["sku"]: line["id"] for line in started.data["lines"]}
        self.client.post(
            f"/api/v1/inventory-counts/{started.data['id']}/save-lines/",
            {"lines": [
                {"id": line_ids[self.product.sku], "counted_quantity": "8", "variance_reason": "清单测试"},
                {"id": line_ids[self.extra_product.sku], "counted_quantity": "3", "variance_reason": "待核价测试"},
            ]},
            format="json",
        )
        downloaded = self.client.get(f"/api/v1/inventory-counts/{started.data['id']}/download-xlsx/")
        self.assertEqual(downloaded.status_code, 200)
        content = b"".join(downloaded.streaming_content)
        self.assertEqual(content[:2], b"PK")
        workbook = load_workbook(filename=BytesIO(content), read_only=True)
        sheet = workbook["盘点清单"]
        self.assertEqual(sheet["A1"].value, "库存盘点差异核对清单")
        self.assertIn("COUNT-REF-1", [cell.value for row in sheet.iter_rows() for cell in row])
        rows = {row[2]: row for row in sheet.iter_rows(min_row=10, values_only=True)}
        self.assertEqual(rows[self.product.sku][11], "采购成本")
        self.assertEqual(rows[self.product.sku][12], 3.25)
        self.assertEqual(rows[self.product.sku][13], -6.5)
        self.assertEqual(rows[self.extra_product.sku][11], "待核价")
        self.assertIsNone(rows[self.extra_product.sku][12])
        self.assertIsNone(rows[self.extra_product.sku][13])
        self.assertEqual(sheet["H7"].value, 6.5)
        self.assertEqual(sheet["J7"].value, 1)

    def test_post_requires_reason_for_variance(self):
        started = self.create_and_start()
        count_id = started.data["id"]
        line_id = started.data["lines"][0]["id"]
        self.client.post(
            f"/api/v1/inventory-counts/{count_id}/save-lines/",
            {"lines": [{"id": line_id, "counted_quantity": "9"}]},
            format="json",
        )
        self.client.post(f"/api/v1/inventory-counts/{count_id}/submit/", {}, format="json")
        self.client.force_authenticate(self.admin_user)
        response = self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json")
        self.assertEqual(response.status_code, 409)
        self.assertIn("差异商品必须填写原因", str(response.data))

    def test_post_rejects_stale_snapshot(self):
        started = self.create_and_start()
        count_id = started.data["id"]
        line_id = started.data["lines"][0]["id"]
        self.client.post(
            f"/api/v1/inventory-counts/{count_id}/save-lines/",
            {"lines": [{"id": line_id, "counted_quantity": "10"}]},
            format="json",
        )
        self.client.post(f"/api/v1/inventory-counts/{count_id}/submit/", {}, format="json")
        StockMovement.objects.create(
            product=self.product,
            source_location=self.main,
            destination_location=self.customer,
            quantity=1,
            movement_date=datetime.now(timezone.utc),
            reference="BYPASS-DURING-COUNT",
            movement_type="shipment",
            created_by=self.admin_user,
        )
        self.client.force_authenticate(self.admin_user)
        response = self.client.post(f"/api/v1/inventory-counts/{count_id}/post/", {}, format="json")
        self.assertEqual(response.status_code, 409)
        self.assertIn("盘点期间账面库存发生变化", str(response.data))

    def test_can_add_product_missing_from_snapshot(self):
        started = self.create_and_start()
        count_id = started.data["id"]
        response = self.client.post(
            f"/api/v1/inventory-counts/{count_id}/add-product/",
            {"sku": self.extra_product.sku},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        extra = next(line for line in response.data["lines"] if line["sku"] == self.extra_product.sku)
        self.assertEqual(extra["expected_quantity"], "0.000")


class TransferAndReturnWorkflowTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.warehouse_user = get_user_model().objects.create_user("workflow-warehouse", password="test-pass-123")
        self.warehouse_user.groups.add(Group.objects.create(name=WAREHOUSE))
        self.finance_user = get_user_model().objects.create_user("workflow-finance", password="test-pass-123")
        self.finance_user.groups.add(Group.objects.create(name=FINANCE_SUPERVISOR))
        self.admin_user = get_user_model().objects.create_superuser(
            "workflow-admin", "workflow@example.com", "test-pass-123"
        )
        self.product = Product.objects.create(
            sku="FLOW-SKU", source_reference="FLOW-REF", ean="8050000000001",
            attach_barcodes="8050000000002|8050000000003", name_zh="流程测试商品",
            purchase_price="2.5000",
        )
        self.supplier = InventoryLocation.objects.create(code="FLOW-SUP", name="供应商", kind="supplier")
        self.main = InventoryLocation.objects.create(code="FLOW-MAIN", name="主仓", kind="internal")
        self.secondary = InventoryLocation.objects.create(code="FLOW-SECOND", name="副仓", kind="internal")
        self.quarantine = InventoryLocation.objects.create(
            code="FLOW-QUAR", name="隔离仓", kind=InventoryLocation.Kind.QUARANTINE
        )
        self.scrap = InventoryLocation.objects.create(
            code="FLOW-SCRAP", name="报废调整", kind=InventoryLocation.Kind.ADJUSTMENT
        )
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.main,
            quantity=20, reference="FLOW-OPENING", movement_type="receipt", user=self.admin_user,
        )

    def test_scanner_resolves_sku_reference_ean_and_attach_barcode(self):
        self.client.force_authenticate(self.warehouse_user)
        url = "/api/v1/inventory-transfers/resolve-product/"
        for token in ["FLOW-SKU", "FLOW-REF", "8050000000001", "8050000000003"]:
            result = self.client.post(url, {"token": token}, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data["id"], self.product.pk)

    def test_transfer_confirm_and_complete_posts_once(self):
        self.client.force_authenticate(self.warehouse_user)
        created = self.client.post("/api/v1/inventory-transfers/", {
            "number": "TR-FLOW-1", "source_location": self.main.pk,
            "destination_location": self.secondary.pk, "notes": "移至副仓",
            "lines": [{"product": self.product.pk, "quantity": "6", "lot_code": "LOT-A"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        transfer_id = created.data["id"]
        confirmed = self.client.post(f"/api/v1/inventory-transfers/{transfer_id}/confirm/", {}, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        completed = self.client.post(f"/api/v1/inventory-transfers/{transfer_id}/complete/", {}, format="json")
        self.assertEqual(completed.status_code, 200, completed.data)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("14"))
        self.assertEqual(quantity_at(self.product.pk, self.secondary.pk), Decimal("6"))
        self.assertEqual(
            StockMovement.objects.filter(reference__startswith="TRANSFER-TR-FLOW-1-").count(), 1
        )
        repeated = self.client.post(f"/api/v1/inventory-transfers/{transfer_id}/complete/", {}, format="json")
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(
            StockMovement.objects.filter(reference__startswith="TRANSFER-TR-FLOW-1-").count(), 1
        )

    def test_transfer_respects_reserved_stock_and_can_release_quarantine(self):
        customer = Customer.objects.create(code="FLOW-C", name="客户", market="chinese")
        order = SalesOrder.objects.create(
            number="FLOW-SO", customer=customer, order_date=date.today(), status=SalesOrder.Status.CONFIRMED
        )
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=18, unit_price=1)
        reserve_order(order, self.main, self.warehouse_user)
        transfer = InventoryTransfer.objects.create(
            number="TR-RESERVED", source_location=self.main, destination_location=self.secondary,
            created_by=self.warehouse_user,
        )
        transfer.lines.create(product=self.product, quantity=3)
        with self.assertRaisesMessage(ValidationError, "可调拨库存不足"):
            confirm_inventory_transfer(inventory_transfer=transfer, user=self.warehouse_user)

        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.quarantine,
            quantity=4, reference="FLOW-DAMAGED", movement_type="receipt", user=self.admin_user,
        )
        release = InventoryTransfer.objects.create(
            number="TR-RELEASE", source_location=self.quarantine, destination_location=self.secondary,
            created_by=self.warehouse_user,
        )
        release.lines.create(product=self.product, quantity=4)
        confirm_inventory_transfer(inventory_transfer=release, user=self.warehouse_user)
        complete_inventory_transfer(inventory_transfer=release, user=self.warehouse_user)
        self.assertEqual(quantity_at(self.product.pk, self.quarantine.pk), Decimal("0"))
        self.assertEqual(quantity_at(self.product.pk, self.secondary.pk), Decimal("4"))

    def test_sales_return_splits_good_and_damaged_stock(self):
        customer = Customer.objects.create(code="RETURN-C", name="退货客户", market="italian")
        item = SalesReturn.objects.create(
            number="SR-FLOW-1", customer=customer, destination_location=self.main,
            reason="客户退货", created_by=self.warehouse_user,
        )
        line = item.lines.create(product=self.product, quantity=5, lot_code="RET-A")
        approve_sales_return(sales_return=item, user=self.admin_user)
        receive_sales_return(sales_return=item, user=self.warehouse_user)
        item.refresh_from_db()
        self.assertEqual(item.status, SalesReturn.Status.RECEIVED)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("20"))
        inspection = InventoryLocation.objects.get(code="RETURN-INSPECTION")
        self.assertEqual(quantity_at(self.product.pk, inspection.pk), Decimal("5"))
        inspect_sales_return(
            sales_return=item,
            lines_data=[{"id": line.pk, "good_quantity": 3, "damaged_quantity": 2}],
            user=self.warehouse_user,
        )
        item.refresh_from_db()
        self.assertEqual(item.status, SalesReturn.Status.INSPECTED)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("23"))
        damaged = InventoryLocation.objects.get(code="RETURN-DAMAGED")
        self.assertEqual(quantity_at(self.product.pk, damaged.pk), Decimal("2"))
        auto_hold = InventoryHold.objects.get(source_type="sales_return", source_reference__startswith="SR-FLOW-1:")
        self.assertEqual(auto_hold.status, InventoryHold.Status.ACTIVE)
        self.assertEqual(auto_hold.lines.get().quantity, Decimal("2"))
        self.assertTrue(OperationalAlert.objects.filter(category="inventory_auto_hold", source_type="InventoryHold", source_id=str(auto_hold.pk), status=OperationalAlert.Status.OPEN).exists())
        receive_sales_return(sales_return=item, user=self.warehouse_user)
        self.assertEqual(StockMovement.objects.filter(reference__startswith="RETURN-SR-FLOW-1-").count(), 3)

    def test_sales_return_is_classified_only_after_receipt(self):
        customer = Customer.objects.create(code="RETURN-INCOMPLETE", name="未分类退货", market="chinese")
        item = SalesReturn.objects.create(
            number="SR-INCOMPLETE", customer=customer, destination_location=self.main,
            reason="等待分类", created_by=self.warehouse_user,
        )
        line = item.lines.create(product=self.product, quantity=5)
        approve_sales_return(sales_return=item, user=self.admin_user)
        receive_sales_return(sales_return=item, user=self.warehouse_user)
        with self.assertRaisesMessage(ValidationError, "质检分类数量之和必须等于退货数量"):
            inspect_sales_return(
                sales_return=item,
                lines_data=[{"id": line.pk, "good_quantity": 2, "damaged_quantity": 1}],
                user=self.warehouse_user,
            )

    def test_sales_return_disposition_requires_separate_approval_execution_and_accounting(self):
        from finance.models import JournalEntry

        customer = Customer.objects.create(code="RETURN-DISPOSITION", name="处置客户", market="italian")
        item = SalesReturn.objects.create(
            number="SR-DISPOSITION", customer=customer, destination_location=self.main,
            source_type=SalesReturn.SourceType.MANUAL_EXCEPTION,
            platform_order_number="MANUAL-DISPOSITION-1", reason="残损报废",
            created_by=self.warehouse_user,
        )
        line = item.lines.create(product=self.product, quantity=1)
        approve_sales_return(sales_return=item, user=self.admin_user)
        receive_sales_return(sales_return=item, user=self.warehouse_user)
        inspect_sales_return(
            sales_return=item,
            lines_data=[{"id": line.pk, "scrap_quantity": 1}],
            user=self.warehouse_user,
        )
        disposition = SalesReturnDisposition.objects.get(return_line=line)
        self.assertEqual(disposition.status, SalesReturnDisposition.Status.PENDING)
        with self.assertRaisesMessage(ValidationError, "未审批或未执行"):
            complete_sales_return(sales_return=item, user=self.admin_user)

        self.client.force_authenticate(self.warehouse_user)
        denied = self.client.post(
            f"/api/v1/sales-returns/{item.pk}/approve-disposition/",
            {"disposition": disposition.pk, "decision": "scrap", "destination_location": self.scrap.pk},
            format="json",
        )
        self.assertEqual(denied.status_code, 403)
        self.client.force_authenticate(self.finance_user)
        approved = self.client.post(
            f"/api/v1/sales-returns/{item.pk}/approve-disposition/",
            {"disposition": disposition.pk, "decision": "scrap", "destination_location": self.scrap.pk},
            format="json",
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        self.client.force_authenticate(self.warehouse_user)
        executed = self.client.post(
            f"/api/v1/sales-returns/{item.pk}/execute-disposition/",
            {"disposition": disposition.pk}, format="json",
        )
        self.assertEqual(executed.status_code, 200, executed.data)
        disposition.refresh_from_db()
        self.assertEqual(disposition.status, SalesReturnDisposition.Status.EXECUTED)
        self.assertTrue(JournalEntry.objects.filter(
            source_type="SalesReturnDisposition", source_id=str(disposition.pk)
        ).exists())
        completed = complete_sales_return(sales_return=item, user=self.admin_user)
        self.assertEqual(completed.status, SalesReturn.Status.COMPLETED)

    def test_refund_only_return_skips_physical_inventory_workflow(self):
        customer = Customer.objects.create(code="RETURN-NO-GOODS", name="Refund only", market="italian")
        item = SalesReturn.objects.create(
            number="SR-REFUND-ONLY", customer=customer,
            source_type=SalesReturn.SourceType.MANUAL_EXCEPTION,
            return_mode=SalesReturn.ReturnMode.REFUND_ONLY,
            platform_order_number="MANUAL-APPROVAL-1",
            destination_location=None,
            reason="退款不退货报损", created_by=self.warehouse_user,
        )
        item.lines.create(product=self.product, quantity=2, original_sold_quantity=2)
        movement_count = StockMovement.objects.count()

        approved = approve_sales_return(sales_return=item, user=self.admin_user)

        self.assertEqual(approved.status, SalesReturn.Status.INSPECTED)
        self.assertEqual(StockMovement.objects.count(), movement_count)
        with self.assertRaisesMessage(ValidationError, "退款不退货不得收货"):
            receive_sales_return(sales_return=item, user=self.warehouse_user)

    def test_erp_return_closes_only_after_credit_note_is_fully_settled(self):
        customer = Customer.objects.create(code="RETURN-CREDIT-GATE", name="贷项关闭门禁客户", market="italian")
        order = SalesOrder.objects.create(
            number="RETURN-CREDIT-GATE-SO", customer=customer, order_date=date.today(),
            status=SalesOrder.Status.INVOICED,
        )
        invoice = SalesInvoice.objects.create(
            number="RETURN-CREDIT-GATE-INV", customer=customer, order=order,
            invoice_date=date.today(), status=SalesInvoice.Status.ISSUED,
        )
        item = SalesReturn.objects.create(
            number="RETURN-CREDIT-GATE-SR", source_type=SalesReturn.SourceType.ERP_INVOICE,
            customer=customer, sales_order=order, sales_invoice=invoice,
            destination_location=self.main, status=SalesReturn.Status.INSPECTED,
            reason="客户退货", created_by=self.warehouse_user,
        )

        with self.assertRaisesMessage(ValidationError, "必须先生成贷项通知单"):
            complete_sales_return(sales_return=item, user=self.admin_user)

        credit_note = CreditNote.objects.create(
            number="RETURN-CREDIT-GATE-CN", customer=customer, sales_return=item,
            invoice=invoice, order=order, issue_date=date.today(), reason=item.reason,
            created_by=self.admin_user,
        )
        with self.assertRaisesMessage(ValidationError, "必须完成开具、应收抵扣及剩余余额处理"):
            complete_sales_return(sales_return=item, user=self.admin_user)

        credit_note.status = CreditNote.Status.PARTIALLY_SETTLED
        credit_note.save(update_fields=["status"])
        with self.assertRaisesMessage(ValidationError, "必须完成开具、应收抵扣及剩余余额处理"):
            complete_sales_return(sales_return=item, user=self.admin_user)

        self.client.force_authenticate(self.admin_user)
        detail = self.client.get(f"/api/v1/sales-returns/{item.pk}/")
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(detail.data["credit_note_number"], credit_note.number)
        self.assertEqual(detail.data["credit_note_status"], CreditNote.Status.PARTIALLY_SETTLED)

        credit_note.status = CreditNote.Status.SETTLED
        credit_note.save(update_fields=["status"])
        completed = complete_sales_return(sales_return=item, user=self.admin_user)
        self.assertEqual(completed.status, SalesReturn.Status.COMPLETED)

    def test_quality_risk_event_auto_freezes_inventory_and_alerts(self):
        quarantine = InventoryLocation.objects.create(code="AUTO-QUALITY-HOLD", name="Auto quality hold", kind=InventoryLocation.Kind.QUARANTINE)
        self.client.force_authenticate(self.admin_user)
        payload = {"product": self.product.pk, "source_location": self.main.pk, "quarantine_location": quarantine.pk, "quantity": "1", "reason_code": InventoryHold.ReasonCode.QUALITY, "reason": "quality rejected", "source_type": "quality_inspection", "source_reference": "QI-AUTO-1"}
        result = self.client.post("/api/v1/inventory-holds/auto-trigger/", payload, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        hold = InventoryHold.objects.get(pk=result.data["id"])
        self.assertEqual(hold.status, InventoryHold.Status.ACTIVE)
        self.assertEqual(quantity_at(self.product.pk, quarantine.pk), Decimal("1"))
        self.assertTrue(OperationalAlert.objects.filter(category="inventory_auto_hold", source_id=str(hold.pk), status=OperationalAlert.Status.OPEN).exists())
        repeated = self.client.post("/api/v1/inventory-holds/auto-trigger/", payload, format="json")
        self.assertEqual(repeated.status_code, 201)
        self.assertEqual(InventoryHold.objects.filter(source_type="quality_inspection", source_reference="QI-AUTO-1").count(), 1)

    def test_inventory_hold_can_be_partially_and_fully_released(self):
        hold = InventoryHold.objects.create(
            number="HOLD-FLOW-1", source_location=self.main, quarantine_location=self.quarantine,
            reason_code=InventoryHold.ReasonCode.QUALITY, reason="抽检异常", created_by=self.warehouse_user,
        )
        line = hold.lines.create(product=self.product, quantity=5, lot_code="LOT-HOLD")
        activate_inventory_hold(inventory_hold=hold, user=self.admin_user)
        self.assertEqual(quantity_at(self.product.pk, self.main.pk), Decimal("15"))
        self.assertEqual(quantity_at(self.product.pk, self.quarantine.pk), Decimal("5"))
        release_inventory_hold(
            inventory_hold=hold,
            data={"number": "REL-FLOW-1", "disposition": InventoryHoldRelease.Disposition.AVAILABLE,
                  "destination_location": self.secondary, "notes": "首批合格", "lines": [{"hold_line": line.pk, "quantity": Decimal("2")}]},
            user=self.admin_user,
        )
        hold.refresh_from_db()
        self.assertEqual(hold.status, InventoryHold.Status.PARTIALLY_RELEASED)
        release_inventory_hold(
            inventory_hold=hold,
            data={"number": "REL-FLOW-2", "disposition": InventoryHoldRelease.Disposition.AVAILABLE,
                  "destination_location": self.secondary, "notes": "余量合格", "lines": [{"hold_line": line.pk, "quantity": Decimal("3")}]},
            user=self.admin_user,
        )
        hold.refresh_from_db()
        self.assertEqual(hold.status, InventoryHold.Status.CLOSED)
        self.assertEqual(quantity_at(self.product.pk, self.quarantine.pk), Decimal("0"))
        self.assertEqual(quantity_at(self.product.pk, self.secondary.pk), Decimal("5"))

    def test_only_admin_can_activate_inventory_hold(self):
        hold = InventoryHold.objects.create(
            number="HOLD-PERM-1", source_location=self.main, quarantine_location=self.quarantine,
            reason_code=InventoryHold.ReasonCode.QUALITY, reason="权限测试", created_by=self.warehouse_user,
        )
        hold.lines.create(product=self.product, quantity=1)
        self.client.force_authenticate(self.warehouse_user)
        url = f"/api/v1/inventory-holds/{hold.pk}/activate/"
        self.assertEqual(self.client.post(url, {}, format="json").status_code, 403)
        self.client.force_authenticate(self.admin_user)
        self.assertEqual(self.client.post(url, {}, format="json").status_code, 200)

    def test_retail_return_requires_refund_completion_before_closing(self):
        customer = Customer.objects.create(code="RETAIL-C", name="零售平台客户", market="italian")
        self.client.force_authenticate(self.admin_user)
        order = SalesOrder.objects.create(number="SO-AMZ-1001", external_order_id="AMZ-1001", customer=customer, order_date=date.today(), status=SalesOrder.Status.CONFIRMED)
        rejected = self.client.post("/api/v1/sales-returns/", {
            "number": "SR-RETAIL-FREE-TEXT", "source_type": "retail_platform", "customer": customer.pk,
            "platform_name": "Amazon", "platform_order_number": "AMZ-FREE-TEXT",
            "refund_status": "pending", "currency": "EUR", "destination_location": self.main.pk,
            "reason": "自由文本来源应被拒绝", "lines": [{"product": self.product.pk, "quantity": "1", "original_sold_quantity": "1", "external_line_reference": "1"}],
        }, format="json")
        self.assertEqual(rejected.status_code, 400, rejected.data)
        created = self.client.post("/api/v1/sales-returns/", {
            "number": "SR-RETAIL-1", "source_type": "retail_platform", "customer": customer.pk, "sales_order": order.pk,
            "platform_name": "Amazon", "platform_order_number": "IGNORED", "platform_return_number": "RET-1001",
            "refund_status": "pending", "currency": "EUR", "destination_location": self.main.pk,
            "return_carrier": "Test Carrier", "return_tracking_number": "RET-TRACK-1001",
            "reason": "客户平台退货", "lines": [{"product": self.product.pk, "quantity": "2", "original_sold_quantity": "2", "external_line_reference": "1"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        return_id = created.data["id"]
        line_id = created.data["lines"][0]["id"]
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/approve/", {}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/mark-in-transit/", {}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/receive/", {}, format="json").status_code, 200)
        inspected = self.client.post(f"/api/v1/sales-returns/{return_id}/inspect/", {
            "lines": [{"id": line_id, "good_quantity": "1", "repackage_quantity": "1", "inspection_notes": "一件换包装"}]
        }, format="json")
        self.assertEqual(inspected.status_code, 200, inspected.data)
        blocked = self.client.post(f"/api/v1/sales-returns/{return_id}/complete/", {}, format="json")
        self.assertEqual(blocked.status_code, 409, blocked.data)
        refunded = self.client.post(f"/api/v1/sales-returns/{return_id}/record-refund/", {
            "refund_status": "refunded", "platform_refund_number": "RF-1001", "refund_amount": "19.90"
        }, format="json")
        self.assertEqual(refunded.status_code, 200, refunded.data)
        disposition = SalesReturnDisposition.objects.get(sales_return_id=return_id)
        approved_disposition = self.client.post(
            f"/api/v1/sales-returns/{return_id}/approve-disposition/",
            {"disposition": disposition.pk, "decision": "repackage", "destination_location": self.main.pk},
            format="json",
        )
        self.assertEqual(approved_disposition.status_code, 200, approved_disposition.data)
        executed_disposition = self.client.post(
            f"/api/v1/sales-returns/{return_id}/execute-disposition/",
            {"disposition": disposition.pk}, format="json",
        )
        self.assertEqual(executed_disposition.status_code, 200, executed_disposition.data)
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/complete/", {}, format="json").status_code, 200)
        credit = self.client.post("/api/v1/credit-notes/from-return/", {
            "sales_return": return_id, "number": "CN-RETAIL-BLOCKED", "issue_date": str(date.today()),
        }, format="json")
        self.assertEqual(credit.status_code, 409, credit.data)

    def test_return_api_rejects_zero_duplicate_and_cumulative_external_lines(self):
        customer = Customer.objects.create(code="RETAIL-LIMIT", name="零售退货上限客户", market="italian")
        self.client.force_authenticate(self.admin_user)
        order = SalesOrder.objects.create(number="SO-AMZ-LIMIT-1", external_order_id="AMZ-LIMIT-1", customer=customer, order_date=date.today(), status=SalesOrder.Status.CONFIRMED)
        base = {
            "source_type": "retail_platform", "customer": customer.pk, "sales_order": order.pk, "platform_name": "Amazon",
            "platform_order_number": "IGNORED", "refund_status": "pending", "currency": "EUR",
            "destination_location": self.main.pk, "reason": "退货上限测试",
        }
        zero = self.client.post("/api/v1/sales-returns/", {
            **base, "number": "SR-ZERO", "lines": [{
                "product": self.product.pk, "quantity": "0", "original_sold_quantity": "2",
                "external_line_reference": "LINE-1",
            }],
        }, format="json")
        self.assertEqual(zero.status_code, 400, zero.data)
        duplicate = self.client.post("/api/v1/sales-returns/", {
            **base, "number": "SR-DUPLICATE", "lines": [
                {"product": self.product.pk, "quantity": "1", "original_sold_quantity": "2", "external_line_reference": "LINE-1"},
                {"product": self.product.pk, "quantity": "1", "original_sold_quantity": "2", "external_line_reference": "LINE-1"},
            ],
        }, format="json")
        self.assertEqual(duplicate.status_code, 400, duplicate.data)
        first = self.client.post("/api/v1/sales-returns/", {
            **base, "number": "SR-LIMIT-1", "lines": [{
                "product": self.product.pk, "quantity": "1", "original_sold_quantity": "2",
                "external_line_reference": "LINE-1",
            }],
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        excess = self.client.post("/api/v1/sales-returns/", {
            **base, "number": "SR-LIMIT-2", "lines": [{
                "product": self.product.pk, "quantity": "2", "original_sold_quantity": "2",
                "external_line_reference": "LINE-1",
            }],
        }, format="json")
        self.assertEqual(excess.status_code, 400, excess.data)

    def test_platform_refund_requires_positive_amount_and_unique_reference(self):
        customer = Customer.objects.create(code="RETAIL-REFUND", name="平台退款客户", market="italian")
        self.client.force_authenticate(self.admin_user)
        order = SalesOrder.objects.create(number="SO-AMZ-REFUND-1", external_order_id="AMZ-REFUND-1", customer=customer, order_date=date.today(), status=SalesOrder.Status.CONFIRMED)
        return_ids = []
        for index in (1, 2):
            created = self.client.post("/api/v1/sales-returns/", {
                "number": f"SR-REFUND-{index}", "source_type": "retail_platform",
                "return_mode": "refund_only", "customer": customer.pk, "sales_order": order.pk, "platform_name": "Amazon",
                "platform_order_number": "IGNORED", "refund_status": "pending", "currency": "EUR",
                "reason": "平台退款测试", "lines": [{
                    "product": self.product.pk, "quantity": "1", "original_sold_quantity": "1",
                    "external_line_reference": f"LINE-{index}",
                }],
            }, format="json")
            self.assertEqual(created.status_code, 201, created.data)
            return_ids.append(created.data["id"])
            approved = self.client.post(f"/api/v1/sales-returns/{created.data['id']}/approve/", {}, format="json")
            self.assertEqual(approved.status_code, 200, approved.data)
        zero = self.client.post(f"/api/v1/sales-returns/{return_ids[0]}/record-refund/", {
            "refund_status": "refunded", "platform_refund_number": "RF-UNIQUE", "refund_amount": "0",
        }, format="json")
        self.assertEqual(zero.status_code, 409, zero.data)
        valid = self.client.post(f"/api/v1/sales-returns/{return_ids[0]}/record-refund/", {
            "refund_status": "refunded", "platform_refund_number": "RF-UNIQUE", "refund_amount": "10",
        }, format="json")
        self.assertEqual(valid.status_code, 200, valid.data)
        duplicate = self.client.post(f"/api/v1/sales-returns/{return_ids[1]}/record-refund/", {
            "refund_status": "refunded", "platform_refund_number": "RF-UNIQUE", "refund_amount": "10",
        }, format="json")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)

    def test_only_admin_can_approve_sales_return(self):
        customer = Customer.objects.create(code="RETURN-API", name="接口退货客户", market="chinese")
        order = SalesOrder.objects.create(number="RETURN-API-SO", customer=customer, order_date=date.today())
        order_line = SalesOrderLine.objects.create(order=order, product=self.product, quantity=1, unit_price=1)
        invoice = SalesInvoice.objects.create(
            number="RETURN-API-INV", customer=customer, order=order, invoice_date=date.today(),
            status=SalesInvoice.Status.ISSUED,
        )
        invoice_line = SalesInvoiceLine.objects.create(
            invoice=invoice, order_line=order_line, product=self.product, description="退货商品",
            quantity=1, unit_price=1, vat_rate=22,
        )
        self.client.force_authenticate(self.warehouse_user)
        created = self.client.post("/api/v1/sales-returns/", {
            "number": "SR-API-1", "customer": customer.pk, "sales_order": order.pk,
            "sales_invoice": invoice.pk, "destination_location": self.main.pk,
            "reason": "测试批准权限", "lines": [{
                "product": self.product.pk, "invoice_line": invoice_line.pk,
                "quantity": "1", "good_quantity": "1",
                "damaged_quantity": "0", "lot_code": "",
            }],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        approve_url = f"/api/v1/sales-returns/{created.data['id']}/approve/"
        self.assertEqual(self.client.post(approve_url, {}, format="json").status_code, 403)
        self.client.force_authenticate(self.admin_user)
        self.assertEqual(self.client.post(approve_url, {}, format="json").status_code, 200)


class PickingWorkbenchTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(
            "picking-admin", password="test-pass-123", is_superuser=True
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(
            code="PICK-C", name="配货客户", market="italian", shipping_address="Via Test 1"
        )
        self.product = Product.objects.create(
            sku="PICK-1", source_reference="ITEM-1", ean="8050000000100",
            name_zh="配货商品", base_uom="PCS", units_per_case=10,
        )
        self.location = InventoryLocation.objects.create(code="PICK-MAIN", name="配货主仓", kind="internal")
        self.supplier = InventoryLocation.objects.create(
            code="PICK-SUP", name="配货供应商", kind=InventoryLocation.Kind.SUPPLIER,
        )
        self.zone = WarehouseZone.objects.create(location=self.location, code="A", name="A区")
        self.bin = StorageBin.objects.create(zone=self.zone, code="A-01", barcode="BIN-A-01", pick_sequence=1)
        self.order = SalesOrder.objects.create(
            number="SO-PICK-WORK", customer=self.customer, order_date=date.today(), status="allocated"
        )
        self.order_line = SalesOrderLine.objects.create(
            order=self.order, product=self.product, quantity=10, unit_price=2
        )
        self.picking = PickingList.objects.create(
            number="PK-WORK-1", order=self.order, location=self.location
        )
        self.line = PickingLine.objects.create(
            picking_list=self.picking, order_line=self.order_line, product=self.product,
            requested_quantity=10, storage_bin=self.bin,
        )
        create_movement(
            product=self.product, source_location=self.supplier, destination_location=self.location,
            destination_bin=self.bin, quantity=10, reference="PICK-RECEIPT",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        InventoryReservation.objects.create(
            order_line=self.order_line, location=self.location, quantity=10,
            status=InventoryReservation.Status.ACTIVE,
        )

    def test_generic_mutation_is_disabled_and_save_lines_preserves_identity(self):
        url = f"/api/v1/picking-lists/{self.picking.pk}/"
        self.assertEqual(self.client.patch(url, {"status": "completed"}, format="json").status_code, 405)
        self.assertEqual(self.client.delete(url).status_code, 405)
        blocked = self.client.post(f"{url}save-lines/", {"lines": [{
            "id": self.line.pk, "picked_quantity": "4", "lot_code": "LOT-A",
            "storage_bin": self.bin.pk, "exception_code": "shortage", "exception_note": "缺货6件",
        }]}, format="json")
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.picked_quantity, Decimal("0"))

    def test_scan_updates_selected_line_and_rejects_wrong_product(self):
        self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/start/", {}, format="json")
        scanned = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/scan/", {
            "line_id": self.line.pk, "token": self.product.ean, "bin_code": self.bin.barcode, "quantity": "2",
        }, format="json")
        self.assertEqual(scanned.status_code, 200, scanned.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.scanned_quantity, Decimal("2"))
        self.assertEqual(self.line.picked_quantity, Decimal("2"))
        other = Product.objects.create(sku="PICK-OTHER", ean="8050000000101", name_zh="其他商品")
        rejected = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/scan/", {
            "line_id": self.line.pk, "token": other.ean, "quantity": "1",
        }, format="json")
        self.assertEqual(rejected.status_code, 409)

    def test_tracked_product_requires_lot_and_expiry_before_completion(self):
        self.product.requires_lot_tracking = True
        self.product.requires_expiry_date = True
        self.product.save(update_fields=["requires_lot_tracking", "requires_expiry_date"])
        self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/start/", {}, format="json")
        scanned = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/scan/", {
            "line_id": self.line.pk, "token": self.product.ean, "bin_code": self.bin.barcode, "quantity": "10",
        }, format="json")
        self.assertEqual(scanned.status_code, 200, scanned.data)
        save_url = f"/api/v1/picking-lists/{self.picking.pk}/save-lines/"
        missing = self.client.post(save_url, {"lines": [{
            "id": self.line.pk, "picked_quantity": "10", "lot_code": "", "expiry_date": None, "storage_bin": self.bin.pk,
        }]}, format="json")
        self.assertEqual(missing.status_code, 409, missing.data)
        saved = self.client.post(save_url, {"lines": [{
            "id": self.line.pk, "picked_quantity": "10", "lot_code": "LOT-2026-01",
            "expiry_date": "2027-12-31", "storage_bin": self.bin.pk,
        }]}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(saved.data["lines"][0]["requires_lot_tracking"])
        self.assertTrue(saved.data["lines"][0]["requires_expiry_date"])
        completed = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/complete/", {"delivery_note_number": "DDT-TRACKED-1"}, format="json")
        self.assertEqual(completed.status_code, 201, completed.data)

    def test_partial_completion_requires_exception_and_links_single_ddt(self):
        self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/start/", {}, format="json")
        scanned = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/scan/", {
            "line_id": self.line.pk, "token": self.product.ean,
            "bin_code": self.bin.barcode, "quantity": "4",
        }, format="json")
        self.assertEqual(scanned.status_code, 200, scanned.data)
        url = f"/api/v1/picking-lists/{self.picking.pk}/complete/"
        blocked = self.client.post(url, {"delivery_note_number": "DDT-PICK-1"}, format="json")
        self.assertEqual(blocked.status_code, 409)
        self.line.exception_code = PickingLine.ExceptionCode.SHORTAGE
        self.line.exception_note = "本库位缺货"
        self.line.save(update_fields=["exception_code", "exception_note"])
        completed = self.client.post(url, {"delivery_note_number": "DDT-PICK-1"}, format="json")
        self.assertEqual(completed.status_code, 201, completed.data)
        self.picking.refresh_from_db()
        self.assertEqual(self.picking.status, PickingList.Status.COMPLETED)
        self.assertEqual(self.picking.delivery_note.number, "DDT-PICK-1")
        self.assertEqual(self.picking.delivery_note.lines.get().quantity, Decimal("4"))
        repeated = self.client.post(url, {"delivery_note_number": "DDT-PICK-1"}, format="json")
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(DeliveryNote.objects.filter(picking_list=self.picking).count(), 1)

    def test_completed_picking_is_read_only(self):
        self.picking.status = PickingList.Status.COMPLETED
        self.picking.save(update_fields=["status"])
        saved = self.client.post(f"/api/v1/picking-lists/{self.picking.pk}/save-lines/", {
            "lines": [{"id": self.line.pk, "picked_quantity": "2"}],
        }, format="json")
        self.assertEqual(saved.status_code, 409)
