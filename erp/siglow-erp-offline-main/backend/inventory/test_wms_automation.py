from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APITestCase

from core.models import AuditEvent
from catalog.models import Customer, Product, ProductCategory
from inventory.models import (
    CycleCountSchedule, InventoryCount, InventoryLocation, InventoryReservation, StockMovement,
    StorageBin, WarehouseSuggestion, WarehouseZone, PickingBackorder, PickingLine, PickingList, PickingWave,
)
from inventory.services import create_movement, quantity_at_bin
from sales.models import SalesOrder, SalesOrderLine


class WmsAutomationTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("wms-admin", "wms@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.location = InventoryLocation.objects.create(code="WMS-MAIN", name="Main")
        self.supplier = InventoryLocation.objects.create(
            code="WMS-SUPPLIER", name="Supplier", kind=InventoryLocation.Kind.SUPPLIER,
        )
        self.zone = WarehouseZone.objects.create(location=self.location, code="A", name="A区")
        self.source_bin = StorageBin.objects.create(zone=self.zone, code="A-01", barcode="BIN-A-01")
        self.destination_bin = StorageBin.objects.create(zone=self.zone, code="A-02", barcode="BIN-A-02")

    def test_due_cycle_schedule_generates_one_idempotent_count(self):
        schedule = CycleCountSchedule.objects.create(
            name="Main cycle count",
            location=self.location, frequency_days=14, blind_count=True,
            max_lines_per_task=25,
            next_count_date=timezone.localdate(), auto_create=True,
        )
        call_command("run_erp_schedules")
        call_command("run_erp_schedules")
        self.assertEqual(InventoryCount.objects.filter(location=self.location).count(), 1)
        generated = InventoryCount.objects.get(location=self.location)
        self.assertTrue(generated.blind_count)
        self.assertEqual(generated.workload_limit, 25)
        schedule.refresh_from_db()
        self.assertEqual(schedule.last_generated_date, timezone.localdate())
        self.assertEqual(schedule.next_count_date, timezone.localdate() + timedelta(days=14))

    def test_accepting_warehouse_suggestion_records_operator(self):
        product = Product.objects.create(sku="WMS-P", name_zh="WMS product")
        suggestion = WarehouseSuggestion.objects.create(
            suggestion_type=WarehouseSuggestion.SuggestionType.PUTAWAY,
            product=product, source_bin=self.source_bin, destination_bin=self.destination_bin,
            quantity="5", reason="New receipt",
        )
        result = self.client.post(f"/api/v1/warehouse-suggestions/{suggestion.pk}/accept/", {}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        suggestion.refresh_from_db()
        self.assertEqual(suggestion.status, WarehouseSuggestion.Status.ACCEPTED)
        self.assertEqual(suggestion.accepted_by, self.user)

    def test_execution_task_pause_requires_reason_and_exception_is_visible(self):
        product = Product.objects.create(sku="WMS-CONTROL", name_zh="Controlled task")
        suggestion = WarehouseSuggestion.objects.create(
            suggestion_type=WarehouseSuggestion.SuggestionType.RELOCATION,
            product=product, source_bin=self.source_bin, destination_bin=self.destination_bin,
            quantity="1", reason="Control test",
        )
        accepted = self.client.post(
            f"/api/v1/warehouse-suggestions/{suggestion.pk}/accept/", {}, format="json",
        )
        task_id = accepted.data["id"]
        claimed = self.client.post(f"/api/v1/warehouse-execution-tasks/{task_id}/claim/", {}, format="json")
        self.assertEqual(claimed.status_code, 200, claimed.data)
        missing_reason = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/pause/", {}, format="json",
        )
        self.assertEqual(missing_reason.status_code, 400, missing_reason.data)
        paused = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/pause/", {"reason": "aisle blocked"}, format="json",
        )
        self.assertEqual(paused.status_code, 200, paused.data)
        self.assertEqual(paused.data["pause_reason"], "aisle blocked")
        resumed = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/resume/", {}, format="json",
        )
        self.assertEqual(resumed.status_code, 200, resumed.data)
        flagged = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/report-exception/",
            {"note": "destination capacity mismatch"}, format="json",
        )
        self.assertEqual(flagged.status_code, 200, flagged.data)
        self.assertEqual(flagged.data["status"], "review")
        self.assertEqual(flagged.data["exception_note"], "destination capacity mismatch")

    def test_cycle_schedule_api_uses_real_scope_fields(self):
        category = ProductCategory.objects.create(code="LIGHT", name_zh="灯具")
        result = self.client.post("/api/v1/cycle-count-schedules/", {
            "name": "A-01 灯具盘点",
            "location": self.location.pk,
            "zone": self.zone.pk,
            "storage_bin": self.source_bin.pk,
            "category": category.pk,
            "frequency_days": 7,
            "next_count_date": timezone.localdate(),
            "auto_create": True,
            "active": True,
            "blind_count": True,
            "max_lines_per_task": 25,
            "notes": "每周复核",
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["warehouse_code"], "WMS-MAIN")
        self.assertEqual(result.data["bin_code"], "A-01")
        generated = self.client.post(
            f"/api/v1/cycle-count-schedules/{result.data['id']}/generate/", {}, format="json",
        )
        self.assertEqual(generated.status_code, 201, generated.data)
        count = InventoryCount.objects.get(pk=generated.data["id"])
        self.assertEqual(count.zone, self.zone)
        self.assertEqual(count.storage_bin, self.source_bin)
        self.assertEqual(count.category, category)
        self.assertTrue(count.blind_count)
        self.assertEqual(count.workload_limit, 25)

    def test_zone_count_scopes_lines_and_freeze_to_selected_zone(self):
        other_zone = WarehouseZone.objects.create(location=self.location, code="B", name="B区")
        other_bin = StorageBin.objects.create(zone=other_zone, code="B-01", barcode="BIN-B-01")
        product = Product.objects.create(sku="WMS-ZONE-COUNT", name_zh="Zone count")
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=self.source_bin, quantity="5", reference="ZONE-A-RECEIPT",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=other_bin, quantity="7", reference="ZONE-B-RECEIPT",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        count = InventoryCount.objects.create(
            number="IC-ZONE-A", location=self.location, zone=self.zone, created_by=self.user,
        )
        started = self.client.post(f"/api/v1/inventory-counts/{count.id}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        self.assertEqual(len(started.data["lines"]), 1)
        self.assertEqual(started.data["lines"][0]["storage_bin"], self.source_bin.id)
        self.assertEqual(started.data["lines"][0]["expected_quantity"], "5.000")
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=other_bin, quantity="1", reference="ZONE-B-ALLOWED",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        with self.assertRaisesMessage(Exception, "盘点范围"):
            create_movement(
                product=product, source_location=self.supplier, destination_location=self.location,
                destination_bin=self.source_bin, quantity="1", reference="ZONE-A-BLOCKED",
                movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
            )

    def test_accepted_relocation_executes_one_bin_movement(self):
        product = Product.objects.create(sku="WMS-MOVE", name_zh="Move product")
        create_movement(
            product=product,
            source_location=self.supplier,
            destination_location=self.location,
            destination_bin=self.source_bin,
            quantity="8",
            reference="RECEIPT-1",
            movement_type=StockMovement.MovementType.RECEIPT,
            user=self.user,
        )
        suggestion = WarehouseSuggestion.objects.create(
            suggestion_type=WarehouseSuggestion.SuggestionType.RELOCATION,
            product=product,
            source_bin=self.source_bin,
            destination_bin=self.destination_bin,
            quantity="5",
            reason="补充拣货位",
        )
        accepted = self.client.post(
            f"/api/v1/warehouse-suggestions/{suggestion.pk}/accept/", {}, format="json",
        )
        self.assertEqual(accepted.status_code, 200, accepted.data)
        task_id = accepted.data["id"]
        for step, token, quantity in [
            ("source_bin", self.source_bin.barcode, "1"),
            ("product", product.sku, "5"),
            ("destination_bin", self.destination_bin.barcode, "1"),
        ]:
            scanned = self.client.post(
                f"/api/v1/warehouse-execution-tasks/{task_id}/scan/",
                {"step": step, "token": token, "quantity": quantity}, format="json",
            )
            self.assertEqual(scanned.status_code, 200, scanned.data)
        completed = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/complete/", {}, format="json",
        )
        self.assertEqual(completed.status_code, 200, completed.data)
        suggestion.refresh_from_db()
        self.assertEqual(suggestion.status, WarehouseSuggestion.Status.COMPLETED)
        self.assertIsNotNone(suggestion.executed_movement_id)
        self.assertEqual(quantity_at_bin(product.pk, self.source_bin.pk), 3)
        self.assertEqual(quantity_at_bin(product.pk, self.destination_bin.pk), 5)
        duplicate = self.client.post(
            f"/api/v1/warehouse-execution-tasks/{task_id}/complete/", {}, format="json",
        )
        self.assertEqual(duplicate.status_code, 409)

    def _picking(self, suffix, bin_item=None, requested="5", picked="0", exception=""):
        customer, _ = Customer.objects.get_or_create(code="WMS-C", defaults={"name": "WMS customer"})
        product = Product.objects.create(sku=f"WMS-WAVE-{suffix}", name_zh=f"Wave product {suffix}")
        order = SalesOrder.objects.create(
            number=f"WMS-SO-{suffix}", customer=customer, order_date=timezone.localdate(),
            shipping_address="Via Test 1",
        )
        order_line = SalesOrderLine.objects.create(
            order=order, product=product, quantity=requested, unit_price="1", vat_rate="22",
        )
        picking = PickingList.objects.create(
            number=f"WMS-PK-{suffix}", order=order, location=self.location,
            status=PickingList.Status.IN_PROGRESS if Decimal(picked) > 0 else PickingList.Status.DRAFT,
        )
        picking_line = PickingLine.objects.create(
            picking_list=picking, order_line=order_line, product=product,
            requested_quantity=requested, picked_quantity=picked, scanned_quantity=picked, storage_bin=bin_item,
            exception_code=exception, exception_note="Short picked" if exception else "",
        )
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=bin_item, quantity=requested, reference=f"WMS-RECEIPT-{suffix}",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        InventoryReservation.objects.create(
            order_line=order_line, location=self.location, quantity=requested,
            status=InventoryReservation.Status.ACTIVE,
        )
        return picking

    def test_wave_groups_tasks_and_starts_in_bin_route_order(self):
        self.source_bin.pick_sequence = 20
        self.source_bin.save(update_fields=["pick_sequence"])
        self.destination_bin.pick_sequence = 10
        self.destination_bin.save(update_fields=["pick_sequence"])
        first = self._picking("A", self.source_bin)
        second = self._picking("B", self.destination_bin)

        created = self.client.post("/api/v1/picking-waves/", {
            "number": "WAVE-001", "location": self.location.id, "strategy": "bin_route",
            "picking_list_ids": [first.id, second.id],
        }, format="json")

        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["order_count"], 2)
        self.assertEqual(created.data["route"][0]["bin_code"], "A-02")
        started = self.client.post(f"/api/v1/picking-waves/{created.data['id']}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        self.assertEqual(started.data["status"], PickingWave.Status.IN_PROGRESS)
        first.refresh_from_db(); second.refresh_from_db()
        self.assertEqual(first.status, PickingList.Status.IN_PROGRESS)
        self.assertEqual(second.status, PickingList.Status.IN_PROGRESS)
        self.assertTrue(AuditEvent.objects.filter(action="inventory.picking_wave.started", entity_id=str(created.data["id"])).exists())

    def test_order_priority_wave_routes_high_priority_and_earlier_delivery_first(self):
        low = self._picking("PRIORITY-LOW", self.destination_bin)
        high_late = self._picking("PRIORITY-HIGH-LATE", self.source_bin)
        high_early = self._picking("PRIORITY-HIGH-EARLY", self.source_bin)
        low.priority = 5
        high_late.priority = 1
        high_early.priority = 1
        low.order.requested_delivery_date = timezone.localdate() + timedelta(days=1)
        high_late.order.requested_delivery_date = timezone.localdate() + timedelta(days=5)
        high_early.order.requested_delivery_date = timezone.localdate() + timedelta(days=2)
        low.save(update_fields=["priority"])
        high_late.save(update_fields=["priority"])
        high_early.save(update_fields=["priority"])
        low.order.save(update_fields=["requested_delivery_date"])
        high_late.order.save(update_fields=["requested_delivery_date"])
        high_early.order.save(update_fields=["requested_delivery_date"])
        created = self.client.post("/api/v1/picking-waves/", {
            "number": "WAVE-PRIORITY", "location": self.location.id, "strategy": "order_priority",
            "picking_list_ids": [low.id, high_late.id, high_early.id],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual([row["picking_list"] for row in created.data["route"]], [high_early.id, high_late.id, low.id])


    def test_warehouse_role_can_execute_wave_actions(self):
        from django.contrib.auth.models import Group
        from accounts.permissions import WAREHOUSE
        worker = get_user_model().objects.create_user("wave-worker", password="test-pass-123")
        worker.groups.add(Group.objects.get_or_create(name=WAREHOUSE)[0])
        task = self._picking("PERMISSION", self.source_bin)
        wave = PickingWave.objects.create(
            number="WV-PERMISSION", location=self.location, assigned_to=worker, created_by=worker,
        )
        task.wave = wave
        task.save(update_fields=["wave"])
        self.client.force_authenticate(worker)
        started = self.client.post(f"/api/v1/picking-waves/{wave.pk}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        paused = self.client.post(
            f"/api/v1/picking-waves/{wave.pk}/pause/", {"reason": "仓库换班"}, format="json"
        )
        self.assertEqual(paused.status_code, 200, paused.data)
        resumed = self.client.post(f"/api/v1/picking-waves/{wave.pk}/resume/", {}, format="json")
        self.assertEqual(resumed.status_code, 200, resumed.data)

    def test_short_pick_creates_releasable_backorder(self):
        picking = self._picking("SHORT", self.source_bin, requested="5", picked="3", exception="shortage")
        completed = self.client.post(f"/api/v1/picking-lists/{picking.id}/complete/", {
            "delivery_note_number": "DDT-WMS-SHORT", "issue_date": timezone.localdate(),
        }, format="json")
        self.assertEqual(completed.status_code, 201, completed.data)
        backorder = PickingBackorder.objects.get(source_picking_line__picking_list=picking)
        self.assertEqual(backorder.quantity, Decimal("2"))
        listed = self.client.get("/api/v1/picking-backorders/")
        self.assertEqual(listed.status_code, 200, listed.data)
        listed_row = listed.data["results"][0] if isinstance(listed.data, dict) else listed.data[0]
        self.assertEqual(listed_row["warehouse_code"], self.location.code)
        self.assertEqual(listed_row["customer_code"], backorder.order_line.order.customer.code)
        self.assertIn("requested_delivery_date", listed_row)
        create_movement(
            product=backorder.order_line.product,
            source_location=self.supplier,
            destination_location=self.location,
            destination_bin=self.source_bin,
            quantity="2",
            reference="RECEIPT-BACKORDER",
            movement_type=StockMovement.MovementType.RECEIPT,
            user=self.user,
        )
        ready = self.client.get("/api/v1/picking-backorders/ready/")
        self.assertEqual(ready.status_code, 200, ready.data)
        self.assertEqual(ready.data[0]["backorder"]["id"], backorder.id)
        released = self.client.post(
            f"/api/v1/picking-backorders/{backorder.id}/release/", {"number": "WMS-PK-RELEASE"}, format="json"
        )
        self.assertEqual(released.status_code, 201, released.data)
        self.assertEqual(released.data["lines"][0]["requested_quantity"], "2.000")
        backorder.refresh_from_db()
        self.assertEqual(backorder.release_picking_id, released.data["id"])

    def test_backorder_release_accepts_stock_reserved_for_same_order(self):
        picking = self._picking("OWN-RESERVED", self.source_bin, requested="5", picked="3", exception="shortage")
        completed = self.client.post(
            f"/api/v1/picking-lists/{picking.id}/complete/",
            {"delivery_note_number": "DDT-WMS-OWN-RESERVED", "issue_date": timezone.localdate()},
            format="json",
        )
        self.assertEqual(completed.status_code, 201, completed.data)
        backorder = PickingBackorder.objects.get(source_picking_line__picking_list=picking)
        reservation = InventoryReservation.objects.get(order_line=backorder.order_line, location=self.location)
        reservation.quantity = backorder.quantity
        reservation.save(update_fields=["quantity", "updated_at"])
        customer_location = InventoryLocation.objects.create(
            code="WMS-OWN-RES-CUSTOMER", name="Customer", kind=InventoryLocation.Kind.CUSTOMER,
        )
        create_movement(
            product=backorder.order_line.product, source_location=self.location,
            destination_location=customer_location, source_bin=self.source_bin,
            quantity="3", reference="SHIP-OWN-RESERVED",
            movement_type=StockMovement.MovementType.SHIPMENT, user=self.user,
        )
        create_movement(
            product=backorder.order_line.product, source_location=self.supplier,
            destination_location=self.location, destination_bin=self.source_bin,
            quantity="2", reference="RECEIPT-OWN-RESERVED",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        ready = self.client.get("/api/v1/picking-backorders/ready/")
        self.assertEqual(ready.status_code, 200, ready.data)
        self.assertIn(backorder.pk, [row["backorder"]["id"] for row in ready.data])
        released = self.client.post(
            f"/api/v1/picking-backorders/{backorder.id}/release/",
            {"number": "WMS-PK-OWN-RESERVED-R"}, format="json",
        )
        self.assertEqual(released.status_code, 201, released.data)

    def test_backorder_release_requires_stock_and_close_requires_reason(self):
        picking = self._picking("BLOCKED", self.source_bin, requested="4", picked="1", exception="shortage")
        completed = self.client.post(
            f"/api/v1/picking-lists/{picking.id}/complete/",
            {"delivery_note_number": "DDT-WMS-BLOCKED", "issue_date": timezone.localdate()},
            format="json",
        )
        self.assertEqual(completed.status_code, 201, completed.data)
        backorder = PickingBackorder.objects.get(source_picking_line__picking_list=picking)
        blocked = self.client.post(f"/api/v1/picking-backorders/{backorder.id}/release/", {}, format="json")
        self.assertEqual(blocked.status_code, 409)
        missing_reason = self.client.post(f"/api/v1/picking-backorders/{backorder.id}/close/", {}, format="json")
        self.assertEqual(missing_reason.status_code, 400)
        closed = self.client.post(
            f"/api/v1/picking-backorders/{backorder.id}/close/", {"reason": "客户取消余量"}, format="json"
        )
        self.assertEqual(closed.status_code, 200, closed.data)

    def test_cycle_schedule_rejects_zero_frequency_and_inactive_generation(self):
        invalid = self.client.post("/api/v1/cycle-count-schedules/", {
            "name": "invalid", "location": self.location.pk, "frequency_days": 0,
            "next_count_date": timezone.localdate(), "active": True,
        }, format="json")
        self.assertEqual(invalid.status_code, 400)
        schedule = CycleCountSchedule.objects.create(
            name="inactive", location=self.location, frequency_days=7,
            next_count_date=timezone.localdate(), active=False,
        )
        generated = self.client.post(f"/api/v1/cycle-count-schedules/{schedule.pk}/generate/", {}, format="json")
        self.assertEqual(generated.status_code, 409)

    def test_operations_report_exposes_abc_slow_moving_and_bin_capacity(self):
        customer_location = InventoryLocation.objects.create(
            code="WMS-CUSTOMER", name="Customer", kind=InventoryLocation.Kind.CUSTOMER,
        )
        self.source_bin.capacity_quantity = Decimal("10")
        self.source_bin.save(update_fields=["capacity_quantity"])
        fast = Product.objects.create(
            sku="WMS-FAST", name_zh="Fast", retail_price="10", discount_type_code=1,
        )
        slow = Product.objects.create(
            sku="WMS-SLOW", name_zh="Slow", retail_price="5", discount_type_code=1,
        )
        for product in (fast, slow):
            create_movement(
                product=product, source_location=self.supplier, destination_location=self.location,
                destination_bin=self.source_bin, quantity="8", reference=f"RCPT-{product.sku}",
                movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
            )
        create_movement(
            product=fast, source_location=self.location, destination_location=customer_location,
            source_bin=self.source_bin, quantity="3", reference="SHIP-FAST",
            movement_type=StockMovement.MovementType.SHIPMENT, user=self.user,
        )

        report = self.client.get("/api/v1/inventory-reports/operations/")

        self.assertEqual(report.status_code, 200, report.data)
        by_sku = {row["sku"]: row for row in report.data["products"]}
        self.assertFalse(by_sku["WMS-FAST"]["slow_moving"])
        self.assertTrue(by_sku["WMS-SLOW"]["slow_moving"])
        bin_row = next(row for row in report.data["bins"] if row["bin"] == "A-01")
        self.assertTrue(bin_row["over_capacity"])
        self.assertEqual(report.data["summary"]["over_capacity_bins"], 1)


    def test_blind_count_requires_second_count_before_review(self):
        product = Product.objects.create(sku="WMS-BLIND", name_zh="Blind count")
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=self.source_bin, quantity="8", reference="RCPT-BLIND",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        count = InventoryCount.objects.create(
            number="IC-BLIND", location=self.location, storage_bin=self.source_bin,
            target_product_ids=[product.id], blind_count=True, created_by=self.user,
        )
        started = self.client.post(f"/api/v1/inventory-counts/{count.id}/start/", {}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        line = started.data["lines"][0]
        self.assertIsNone(line["expected_quantity"])
        saved = self.client.post(
            f"/api/v1/inventory-counts/{count.id}/save-lines/",
            {"lines": [{"id": line["id"], "counted_quantity": "7"}]}, format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)
        first_submit = self.client.post(f"/api/v1/inventory-counts/{count.id}/submit/", {}, format="json")
        self.assertEqual(first_submit.status_code, 200, first_submit.data)
        self.assertEqual(first_submit.data["status"], InventoryCount.Status.COUNTING)
        self.assertTrue(first_submit.data["recount_required"])
        saved = self.client.post(
            f"/api/v1/inventory-counts/{count.id}/save-lines/",
            {"lines": [{"id": line["id"], "recount_quantity": "8", "recount_reason": "复核确认"}]}, format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.data)
        second_submit = self.client.post(f"/api/v1/inventory-counts/{count.id}/submit/", {}, format="json")
        self.assertEqual(second_submit.status_code, 200, second_submit.data)
        self.assertEqual(second_submit.data["status"], InventoryCount.Status.REVIEW)

    def test_risk_engine_groups_target_products_and_scopes_freeze(self):
        product = Product.objects.create(sku="WMS-RISK", name_zh="Risk product")
        movement = create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=self.source_bin, quantity="8", reference="RCPT-RISK",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        StockMovement.objects.filter(pk=movement.pk).update(movement_date=timezone.now()-timedelta(days=200))
        generated = self.client.post(
            "/api/v1/cycle-count-schedules/generate-risk/",
            {"risk_threshold": 30, "max_lines_per_task": 10}, format="json",
        )
        self.assertEqual(generated.status_code, 201, generated.data)
        task = next(row for row in generated.data if product.id in row["target_product_ids"])
        self.assertTrue(task["blind_count"])
        self.assertTrue(task["task_group"].startswith("RISK-"))
        self.assertIn("180天无入库动态", task["risk_reasons"])

    def test_slotting_engine_scores_deduplicates_and_reviews(self):
        customer = InventoryLocation.objects.create(code="WMS-CUST-AUTO", name="Customer", kind=InventoryLocation.Kind.CUSTOMER)
        self.source_bin.bin_type = StorageBin.BinType.STORAGE
        self.source_bin.pick_sequence = 50
        self.source_bin.save(update_fields=["bin_type", "pick_sequence"])
        self.destination_bin.bin_type = StorageBin.BinType.PICKING
        self.destination_bin.pick_sequence = 1
        self.destination_bin.capacity_quantity = Decimal("20")
        self.destination_bin.save(update_fields=["bin_type", "pick_sequence", "capacity_quantity"])
        product = Product.objects.create(sku="WMS-SLOT", name_zh="Slotting")
        create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            destination_bin=self.source_bin, quantity="20", reference="RCPT-SLOT",
            movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        create_movement(
            product=product, source_location=self.location, destination_location=customer,
            source_bin=self.source_bin, quantity="6", reference="SHIP-SLOT",
            movement_type=StockMovement.MovementType.SHIPMENT, user=self.user,
        )
        first = self.client.post("/api/v1/warehouse-suggestions/generate-auto/", {"minimum_picks": 5}, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(len(first.data["created"]), 1)
        self.assertGreater(Decimal(first.data["created"][0]["score"]), 0)
        second = self.client.post("/api/v1/warehouse-suggestions/generate-auto/", {"minimum_picks": 5}, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(len(second.data["created"]), 0)
        self.assertEqual(second.data["skipped_conflicts"], 1)
        reviewed = self.client.post("/api/v1/warehouse-suggestions/review-open/", {}, format="json")
        self.assertEqual(reviewed.status_code, 200, reviewed.data)
        self.assertEqual(reviewed.data["reviewed"], 1)

    def test_aging_rebuild_preview_apply_and_safe_rollback(self):
        product = Product.objects.create(sku="WMS-AGE", name_zh="Aging")
        movement = create_movement(
            product=product, source_location=self.supplier, destination_location=self.location,
            quantity="2", reference="RCPT-AGE", movement_type=StockMovement.MovementType.RECEIPT, user=self.user,
        )
        self.assertIsNone(movement.received_date)
        preview = self.client.post("/api/v1/inventory-reports/aging-rebuild-preview/", {"limit": 100}, format="json")
        self.assertEqual(preview.status_code, 201, preview.data)
        batch_id = preview.data["id"]
        self.assertGreaterEqual(preview.data["comparison"]["candidate_count"], 1)
        applied = self.client.post("/api/v1/inventory-reports/aging-rebuild-apply/", {"batch_id": batch_id}, format="json")
        self.assertEqual(applied.status_code, 200, applied.data)
        movement.refresh_from_db()
        self.assertIsNotNone(movement.received_date)
        rolled = self.client.post("/api/v1/inventory-reports/aging-rebuild-rollback/", {"batch_id": batch_id}, format="json")
        self.assertEqual(rolled.status_code, 200, rolled.data)
        movement.refresh_from_db()
        self.assertIsNone(movement.received_date)
