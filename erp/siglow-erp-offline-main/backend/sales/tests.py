from decimal import Decimal
from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase
from catalog.models import Customer, CustomerAddress, Product
from integrations.models import ConnectorConfig, OutboundEmail
from integrations.mailbox_connector import _attachment_content
from inventory.models import InventoryLocation, InventoryReservation, PickingLine, PickingList, SalesReturn, StorageBin, WarehouseZone
from fulfillment.models import DeliveryNote, DeliveryNoteLine, PackingList
from finance.models import CashbookEntry, ExchangeRate, JournalEntry
from core.models import ApprovalRequest, AuditEvent
from .models import (
    CommercialInvoice, CreditNote, PaymentReceipt, PaymentRefund, ProformaInvoice, Quotation, QuotationFollowUp,
    SalesCommissionAssignment, SalesContract, SalesContractOrder, SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine,
)
from .fatturapa import archive_fatturapa_xml
from .serializers import SalesOrderLineSerializer


class SalesOrderApiTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("seller", password="test-pass-123", is_superuser=True)
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(
            code="C-1", name="客户", market="chinese", vat_number="IT12345678901",
            billing_address="Via Roma 1, Milano", shipping_address="Via Torino 2, Milano",
            email="billing@example.com",
        )
        self.product = Product.objects.create(
            sku="P-1", ean="8051234567890", name_zh="产品", name_it="Prodotto", base_uom="PCS"
        )

    def test_list_honours_bounded_page_size_and_uses_compact_rows(self):
        for index in range(3):
            SalesOrder.objects.create(
                number=f"SO-PAGE-{index}", customer=self.customer, order_date="2026-10-09",
                currency="EUR", status=SalesOrder.Status.DRAFT,
            )
        response = self.client.get("/api/v1/sales-orders/?page_size=1")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 3)
        self.assertEqual(len(response.data["results"]), 1)
        self.assertNotIn("lines", response.data["results"][0])

        capped = self.client.get("/api/v1/sales-orders/?page_size=9999")
        self.assertEqual(len(capped.data["results"]), 3)

    def test_piece_order_quantity_rejects_fraction(self):
        serializer = SalesOrderLineSerializer(data={
            "product": self.product.pk,
            "description": "产品",
            "quantity": "1.500",
            "unit_price": "10.00",
            "discount_percent": "0",
            "vat_rate": "22",
        })
        self.assertFalse(serializer.is_valid())
        self.assertIn("quantity", serializer.errors)

    def test_weight_order_quantity_accepts_fraction(self):
        weight = Product.objects.create(sku="P-KG", name_zh="称重产品", base_uom="KG")
        serializer = SalesOrderLineSerializer(data={
            "product": weight.pk,
            "description": "称重产品",
            "quantity": "1.500",
            "unit_price": "10.00",
            "discount_percent": "0",
            "vat_rate": "22",
        })
        self.assertTrue(serializer.is_valid(), serializer.errors)


    def test_compact_order_list_keeps_workspace_fields_and_bounds_queries(self):
        for index in range(3):
            order = SalesOrder.objects.create(
                number=f"SO-COMPACT-{index}", customer=self.customer,
                order_date="2026-10-09", status=SalesOrder.Status.CONFIRMED,
            )
            SalesOrderLine.objects.create(
                order=order, product=self.product, description="compact",
                quantity=2, unit_price=Decimal("5.50"), vat_rate=Decimal("22"),
            )

        with CaptureQueriesContext(connection) as captured:
            compact = self.client.get("/api/v1/sales-orders/?compact=1")
        self.assertEqual(compact.status_code, 200, compact.data)
        self.assertLessEqual(len(captured), 30)
        row = compact.data["results"][0]
        self.assertNotIn("lines", row)
        self.assertIn("fulfillment", row)
        self.assertIn("documents", row)
        self.assertIn("gross_total", row)

        detail = self.client.get(f"/api/v1/sales-orders/{row['id']}/")
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertIn("lines", detail.data)

    def test_order_workspace_bootstrap_returns_all_initial_datasets(self):
        order = SalesOrder.objects.create(
            number="SO-BOOTSTRAP", customer=self.customer,
            order_date="2026-10-09", status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="bootstrap",
            quantity=1, unit_price=Decimal("8.00"), vat_rate=Decimal("22"),
        )
        InventoryLocation.objects.create(code="MAIN-BOOT", name="Main", active=True)

        with CaptureQueriesContext(connection) as captured:
            result = self.client.get("/api/v1/sales-orders/workspace-bootstrap/")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertLessEqual(len(captured), 40)
        self.assertIn("orders", result.data)
        self.assertIn("customers", result.data)
        self.assertIn("locations", result.data)
        self.assertIn("summary", result.data)
        self.assertIn("sales_owners", result.data)
        listed = next(item for item in result.data["orders"]["results"] if item["id"] == order.id)
        self.assertNotIn("lines", listed)
        self.assertEqual(listed["customer_code"], self.customer.code)

    def test_partial_allocation_can_span_warehouses_and_create_location_picking(self):
        supplier = InventoryLocation.objects.create(code="ALLOC-SUP", name="Supplier", kind="supplier")
        first = InventoryLocation.objects.create(code="ALLOC-A", name="A")
        second = InventoryLocation.objects.create(code="ALLOC-B", name="B")
        first_zone = WarehouseZone.objects.create(location=first, code="ALLOC-A-Z", name="A zone")
        second_zone = WarehouseZone.objects.create(location=second, code="ALLOC-B-Z", name="B zone")
        first_bin = StorageBin.objects.create(zone=first_zone, code="A-01", barcode="ALLOC-A-01")
        second_bin = StorageBin.objects.create(zone=second_zone, code="B-01", barcode="ALLOC-B-01")
        order = SalesOrder.objects.create(
            number="SO-MULTI-WH", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.CONFIRMED,
        )
        line = SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=10, unit_price=1,
        )
        from inventory.services import create_movement
        create_movement(product=self.product, source_location=supplier, destination_location=first, destination_bin=first_bin, quantity=4, reference="ALLOC-A", movement_type="receipt", user=self.user)
        create_movement(product=self.product, source_location=supplier, destination_location=second, destination_bin=second_bin, quantity=6, reference="ALLOC-B", movement_type="receipt", user=self.user)
        allocated_a = self.client.post(
            f"/api/v1/sales-orders/{order.pk}/allocate/", {"location": first.pk, "partial": True}, format="json"
        )
        self.assertEqual(allocated_a.status_code, 200, allocated_a.data)
        allocated_b = self.client.post(
            f"/api/v1/sales-orders/{order.pk}/allocate/", {"location": second.pk, "partial": True}, format="json"
        )
        self.assertEqual(allocated_b.status_code, 200, allocated_b.data)
        active_reservations = InventoryReservation.objects.filter(order_line=line, status="active")
        self.assertEqual(set(active_reservations.values_list("quantity", flat=True)), {Decimal("4"), Decimal("6")})
        self.assertEqual(
            set(active_reservations.values_list("storage_bin_id", flat=True)),
            {first_bin.id, second_bin.id},
        )
        picking = self.client.post(
            f"/api/v1/sales-orders/{order.pk}/create-picking/",
            {"number": "PK-MULTI-A", "location": first.pk, "lines": [{"order_line": line.pk, "quantity": "4"}]},
            format="json",
        )
        self.assertEqual(picking.status_code, 201, picking.data)
        created_picking = PickingList.objects.get(pk=picking.data["id"])
        self.assertEqual(created_picking.location, first)
        self.assertEqual(PickingLine.objects.get(picking_list=created_picking).storage_bin, first_bin)

    def test_create_order_and_proforma(self):
        response = self.client.post("/api/v1/sales-orders/", {
            "number": "SO-001", "customer": self.customer.id, "external_order_id": "EXT-1",
            "order_date": "2026-10-09", "currency": "EUR", "status": "draft", "source": "manual",
            "lines": [{"product": self.product.id, "description": "", "quantity": "2", "unit_price": "5.50", "discount_percent": "0"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["total"], "11.0000")
        order = SalesOrder.objects.get(number="SO-001")
        order.status = SalesOrder.Status.CONFIRMED
        order.save(update_fields=["status"])
        pi = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {"number": "PI-001"}, format="json")
        self.assertEqual(pi.status_code, 201, pi.data)
        self.assertTrue(ProformaInvoice.objects.filter(number="PI-001").exists())

    def test_credit_gate_converts_limit_counts_open_invoices_and_releases_after_approval(self):
        self.customer.credit_limit = Decimal("100")
        self.customer.credit_currency = "USD"
        self.customer.save(update_fields=["credit_limit", "credit_currency"])
        ExchangeRate.objects.create(
            source_currency="USD", target_currency="EUR", rate_date="2026-10-09",
            rate=Decimal("0.900000"), status=ExchangeRate.Status.APPROVED, source="test",
        )
        old_order = SalesOrder.objects.create(
            number="SO-CREDIT-OLD", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.INVOICED,
        )
        old_line = SalesOrderLine.objects.create(
            order=old_order, product=self.product, description="old", quantity=1,
            unit_price=Decimal("50"), discount_percent=0, vat_rate=0,
        )
        invoice = SalesInvoice.objects.create(
            number="INV-CREDIT-OPEN", customer=self.customer, order=old_order,
            invoice_date="2026-10-09", status=SalesInvoice.Status.ISSUED, currency="EUR",
            exchange_rate_to_eur=1,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, order_line=old_line, product=self.product, description="old",
            quantity=1, unit_price=Decimal("50"), vat_rate=0,
        )
        order = SalesOrder.objects.create(
            number="SO-CREDIT-GATE", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.DRAFT, exchange_rate_to_eur=1,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="new", quantity=1,
            unit_price=Decimal("50"), discount_percent=0, vat_rate=0,
        )
        blocked = self.client.post(f"/api/v1/sales-orders/{order.id}/confirm/", {}, format="json")
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.assertTrue(blocked.data["approval_required"])
        approval = ApprovalRequest.objects.get(
            request_type="sales_credit", entity_type="SalesOrder", entity_id=str(order.id),
        )
        self.assertEqual(Decimal(approval.payload["credit_limit_eur"]), Decimal("90.00000000"))
        self.assertEqual(Decimal(approval.payload["projected_exposure_eur"]), Decimal("100.00000000"))
        reviewed = self.client.post(
            f"/api/v1/approval-requests/{approval.id}/review/",
            {"decision": "approved", "note": "approved exception"}, format="json",
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.data)
        confirmed = self.client.post(f"/api/v1/sales-orders/{order.id}/confirm/", {}, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        order.refresh_from_db()
        self.assertEqual(order.status, SalesOrder.Status.CONFIRMED)
        self.assertEqual(order.approval_status, "approved")

    def test_order_list_serializes_nested_proforma_effective_amount(self):
        order = SalesOrder.objects.create(
            number="SO-PI-LIST", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=2,
            unit_price=5, discount_percent=0, vat_rate=22,
        )
        ProformaInvoice.objects.create(
            number="PI-LIST-1", order=order, stage_sequence=1,
            stage_code="deposit_30", payment_stage="30% 定金",
            amount_due=Decimal("3.66"), issue_date="2026-10-09",
        )

        response = self.client.get("/api/v1/sales-orders/?page_size=200")

        self.assertEqual(response.status_code, 200, response.data)
        result = next(item for item in response.data["results"] if item["id"] == order.id)
        self.assertEqual(Decimal(result["documents"]["proformas"][0]["effective_amount_due"]), Decimal("3.66"))

    def test_compact_order_list_omits_lines_but_detail_keeps_them(self):
        order = SalesOrder.objects.create(
            number="SO-COMPACT-LIST", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=2,
            unit_price=5, discount_percent=0, vat_rate=22,
        )

        listing = self.client.get("/api/v1/sales-orders/?compact=1&page_size=200")
        self.assertEqual(listing.status_code, 200, listing.data)
        listed = next(item for item in listing.data["results"] if item["id"] == order.id)
        self.assertNotIn("lines", listed)
        self.assertIn("fulfillment", listed)
        self.assertIn("documents", listed)

        detail = self.client.get(f"/api/v1/sales-orders/{order.id}/")
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(len(detail.data["lines"]), 1)

    def test_proforma_presets_calculate_sequence_and_remaining_balance(self):
        order = SalesOrder.objects.create(
            number="SO-PI-PRESETS", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=10,
            unit_price=10, discount_percent=0, vat_rate=22,
        )
        deposit = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {
            "number": "PI-PRESET-1", "stage_code": "deposit_30",
        }, format="json")
        self.assertEqual(deposit.status_code, 201, deposit.data)
        self.assertEqual(deposit.data["stage_sequence"], 1)
        self.assertEqual(deposit.data["payment_stage"], "30% 定金")
        self.assertEqual(Decimal(deposit.data["effective_amount_due"]), Decimal("36.60"))
        balance = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {
            "number": "PI-PRESET-2", "stage_code": "remaining_balance",
        }, format="json")
        self.assertEqual(balance.status_code, 201, balance.data)
        self.assertEqual(balance.data["stage_sequence"], 2)
        self.assertEqual(balance.data["payment_stage"], "剩余尾款")
        self.assertEqual(Decimal(balance.data["effective_amount_due"]), Decimal("85.40"))

    def test_abnormal_proforma_cannot_be_issued_and_api_explains_reason(self):
        order = SalesOrder.objects.create(
            number="SO-PI-ABNORMAL", customer=self.customer, order_date="2026-10-09",
            currency="EUR", status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=1,
            unit_price=10, discount_percent=0, vat_rate=22,
        )
        invalid = ProformaInvoice.objects.create(
            number="PI-ABNORMAL-ZERO", order=order, stage_sequence=1,
            stage_code="custom", payment_stage="invalid", amount_due=Decimal("0"),
            issue_date="2026-10-09", valid_until="2026-10-10",
        )
        detail = self.client.get(f"/api/v1/proformas/{invalid.pk}/")
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertFalse(detail.data["can_issue"])
        self.assertIn("大于零", detail.data["issue_block_reason"])
        rejected = self.client.post(f"/api/v1/proformas/{invalid.pk}/issue/", {}, format="json")
        self.assertEqual(rejected.status_code, 409, rejected.data)
        invalid.refresh_from_db()
        self.assertEqual(invalid.status, ProformaInvoice.Status.DRAFT)

    def test_proforma_supports_payment_stages_versions_and_receipt_status(self):
        order = SalesOrder.objects.create(
            number="SO-PI-STAGES", customer=self.customer, order_date="2026-10-10", currency="EUR",
            status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=10,
            unit_price=10, discount_percent=0, vat_rate=22,
        )
        deposit = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {
            "number": "PI-STAGE-1-V1", "stage_sequence": 1, "stage_code": "deposit",
            "payment_stage": "30% deposit", "amount_due": "36.60", "issue_date": "2026-10-10",
        }, format="json")
        self.assertEqual(deposit.status_code, 201, deposit.data)
        issued = self.client.post(f"/api/v1/proformas/{deposit.data['id']}/issue/", {}, format="json")
        self.assertEqual(issued.status_code, 200, issued.data)
        revision = self.client.post(f"/api/v1/proformas/{deposit.data['id']}/revise/", {
            "number": "PI-STAGE-1-V2", "payment_stage": "Revised 30% deposit",
        }, format="json")
        self.assertEqual(revision.status_code, 201, revision.data)
        self.assertEqual(revision.data["version"], 2)
        self.assertEqual(revision.data["revised_from"], deposit.data["id"])
        revised_issued = self.client.post(f"/api/v1/proformas/{revision.data['id']}/issue/", {}, format="json")
        self.assertEqual(revised_issued.status_code, 200, revised_issued.data)
        balance = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {
            "number": "PI-STAGE-2-V1", "stage_sequence": 2, "stage_code": "balance",
            "payment_stage": "70% balance", "amount_due": "85.40", "issue_date": "2026-10-10",
        }, format="json")
        self.assertEqual(balance.status_code, 201, balance.data)
        excess = self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {
            "number": "PI-STAGE-3-EXCESS", "stage_sequence": 3, "amount_due": "0.01",
        }, format="json")
        self.assertEqual(excess.status_code, 409, excess.data)
        receipt = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-PI-STAGE-1", "customer": self.customer.id, "currency": "EUR",
            "order": order.id, "proforma": revision.data["id"], "payment_date": "2026-10-10",
            "amount": "36.60", "method": "bank", "reference": "PI-DEPOSIT", "allocations": [],
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        revised = ProformaInvoice.objects.get(pk=revision.data["id"])
        self.assertEqual(revised.status, ProformaInvoice.Status.PAID)
        self.assertEqual(revised.outstanding_amount, Decimal("0"))
        blocked_revision = self.client.post(f"/api/v1/proformas/{revised.id}/revise/", {
            "number": "PI-STAGE-1-V3",
        }, format="json")
        self.assertEqual(blocked_revision.status_code, 409, blocked_revision.data)

    def test_external_order_id_is_unique(self):
        SalesOrder.objects.create(number="SO-OLD", customer=self.customer, external_order_id="EXT-1", order_date="2026-10-09")
        response = self.client.post("/api/v1/sales-orders/", {
            "number": "SO-NEW", "customer": self.customer.id, "external_order_id": "EXT-1",
            "order_date": "2026-10-09", "currency": "EUR", "status": "draft", "source": "excel", "lines": [],
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def test_confirmed_order_is_locked_and_cannot_be_deleted(self):
        order = SalesOrder.objects.create(
            number="SO-LOCKED", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=2, unit_price=5)
        changed = self.client.patch(
            f"/api/v1/sales-orders/{order.id}/", {"notes": "attempted overwrite"}, format="json"
        )
        self.assertEqual(changed.status_code, 400, changed.data)
        deleted = self.client.delete(f"/api/v1/sales-orders/{order.id}/")
        self.assertEqual(deleted.status_code, 405)

    def test_order_confirmation_locks_commission_assignment_snapshot(self):
        order = SalesOrder.objects.create(
            number="SO-COMMISSION-LOCK", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.DRAFT, sales_owner=self.user,
        )
        SalesOrderLine.objects.create(order=order, product=self.product, quantity=2, unit_price=5)
        assignment = SalesCommissionAssignment.objects.create(
            order=order, salesperson=self.user, share_percent=Decimal("100"), role="业务负责人"
        )
        confirmed = self.client.post(f"/api/v1/sales-orders/{order.id}/confirm/", {}, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        assignment.refresh_from_db()
        self.assertEqual(assignment.salesperson_name_snapshot, self.user.username)
        self.assertEqual(assignment.share_percent_snapshot, Decimal("100"))
        self.assertEqual(assignment.role_snapshot, "业务负责人")
        self.assertIsNotNone(assignment.locked_at)
        self.assertEqual(assignment.locked_by, self.user)
        changed = self.client.patch(
            f"/api/v1/sales-commission-assignments/{assignment.id}/",
            {"share_percent": "80"}, format="json",
        )
        self.assertEqual(changed.status_code, 400, changed.data)
        deleted = self.client.delete(f"/api/v1/sales-commission-assignments/{assignment.id}/")
        self.assertEqual(deleted.status_code, 400, deleted.data)
        self.assertTrue(AuditEvent.objects.filter(
            action="sales.order.confirmed", entity_id=str(order.id),
            after__commission_assignments_locked=1,
        ).exists())

    def test_order_supports_multiple_picking_waves(self):
        location = InventoryLocation.objects.create(code="MAIN-SALES", name="主仓", kind="internal")
        order = SalesOrder.objects.create(
            number="SO-WAVES", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.ALLOCATED,
        )
        line = SalesOrderLine.objects.create(order=order, product=self.product, quantity=10, unit_price=5)
        InventoryReservation.objects.create(
            order_line=line, location=location, quantity=10, status=InventoryReservation.Status.ACTIVE,
        )
        first = self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {
            "number": "PK-WAVE-1", "location": location.id,
            "lines": [{"order_line": line.id, "quantity": "4"}],
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        second = self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {
            "number": "PK-WAVE-2", "location": location.id,
            "lines": [{"order_line": line.id, "quantity": "6"}],
        }, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        excess = self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {
            "number": "PK-WAVE-3", "location": location.id,
            "lines": [{"order_line": line.id, "quantity": "1"}],
        }, format="json")
        self.assertEqual(excess.status_code, 409, excess.data)
        self.assertEqual(PickingList.objects.filter(order=order).count(), 2)

    def test_partial_completed_picking_releases_unpicked_balance_for_next_wave(self):
        location = InventoryLocation.objects.create(code="MAIN-PARTIAL", name="分批主仓", kind="internal")
        order = SalesOrder.objects.create(
            number="SO-PARTIAL-PICK", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.ALLOCATED,
        )
        line = SalesOrderLine.objects.create(order=order, product=self.product, quantity=10, unit_price=5)
        InventoryReservation.objects.create(
            order_line=line, location=location, quantity=10, status=InventoryReservation.Status.ACTIVE,
        )
        first = self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {
            "number": "PK-PARTIAL-1", "location": location.id,
            "lines": [{"order_line": line.id, "quantity": "10"}],
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        picking = PickingList.objects.get(pk=first.data["id"])
        picking.status = PickingList.Status.COMPLETED
        picking.save(update_fields=["status"])
        picking.lines.update(picked_quantity=Decimal("4"), exception_code="shortage")
        second = self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {
            "number": "PK-PARTIAL-2", "location": location.id,
            "lines": [{"order_line": line.id, "quantity": "6"}],
        }, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(PickingList.objects.get(pk=second.data["id"]).lines.get().requested_quantity, Decimal("6"))

    def test_order_summary_returns_workbench_counts(self):
        SalesOrder.objects.create(
            number="SO-SUMMARY-DRAFT", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.DRAFT,
        )
        SalesOrder.objects.create(
            number="SO-SUMMARY-CONFIRMED", customer=self.customer, order_date="2026-10-09",
            status=SalesOrder.Status.CONFIRMED,
        )
        summary = self.client.get("/api/v1/sales-orders/summary/")
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertGreaterEqual(summary.data["pending_confirmation"], 1)
        self.assertGreaterEqual(summary.data["pending_allocation"], 1)

    def test_quotation_can_convert_to_order(self):
        created = self.client.post("/api/v1/quotations/", {
            "number": "QT-001", "customer": self.customer.id, "issue_date": "2026-10-09",
            "valid_until": "2026-10-31", "currency": "EUR", "status": "draft",
            "payment_terms": "30 days", "delivery_terms": "DDP", "notes": "",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "2", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        quote = Quotation.objects.get(number="QT-001")
        submitted = self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "pending_approval"}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        approved = self.client.post(f"/api/v1/quotations/{quote.id}/approve/", {}, format="json")
        self.assertEqual(approved.status_code, 200, approved.data)
        sent = self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "sent"}, format="json")
        self.assertEqual(sent.status_code, 200, sent.data)
        self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "accepted"}, format="json")
        converted = self.client.post(f"/api/v1/quotations/{quote.id}/convert-to-order/", {"number": "SO-QT-001", "order_date": "2026-10-10"}, format="json")
        self.assertEqual(converted.status_code, 201, converted.data)
        quote.refresh_from_db()
        self.assertEqual(quote.status, "converted")
        self.assertEqual(quote.converted_order.number, "SO-QT-001")

    def test_quotation_snapshots_are_locked_and_revision_is_independent(self):
        created = self.client.post("/api/v1/quotations/", {
            "number": "QT-SNAPSHOT", "customer": self.customer.id, "issue_date": "2026-10-10",
            "valid_until": "2026-10-31", "language": "it", "customer_reference": "RFQ-10",
            "lines": [{"product": self.product.id, "description": "Prodotto", "quantity": "3", "unit_price": "12.5", "discount_percent": "5", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        quote = Quotation.objects.get(number="QT-SNAPSHOT")
        line = quote.lines.get()
        self.assertEqual(quote.customer_name_snapshot, "客户")
        self.assertEqual(quote.customer_vat_snapshot, "IT12345678901")
        self.assertEqual(line.sku_snapshot, "P-1")
        self.assertEqual(line.ean_snapshot, "8051234567890")
        self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "pending_approval"}, format="json")
        locked = self.client.patch(f"/api/v1/quotations/{quote.id}/", {"notes": "overwrite"}, format="json")
        self.assertEqual(locked.status_code, 400, locked.data)
        revised = self.client.post(f"/api/v1/quotations/{quote.id}/revise/", {}, format="json")
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(revised.data["version"], 2)
        self.assertEqual(revised.data["status"], "draft")
        self.assertEqual(Quotation.objects.filter(number="QT-SNAPSHOT").count(), 2)

    def test_quotation_pdf_excel_preview_and_summary(self):
        created = self.client.post("/api/v1/quotations/", {
            "number": "QT-DOC", "customer": self.customer.id, "issue_date": "2026-10-10",
            "valid_until": "2026-10-17", "language": "zh",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "2", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        quote = Quotation.objects.get(number="QT-DOC")
        preview = self.client.get(f"/api/v1/quotations/{quote.id}/preview/")
        self.assertEqual(preview.status_code, 200)
        self.assertContains(preview, "QT-DOC/V1")
        pdf = self.client.get(f"/api/v1/quotations/{quote.id}/download-pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf["Content-Type"], "application/pdf")
        self.assertEqual(b"".join(pdf.streaming_content)[:4], b"%PDF")
        xlsx = self.client.get(f"/api/v1/quotations/{quote.id}/download-xlsx/")
        self.assertEqual(xlsx.status_code, 200)
        self.assertIn("spreadsheetml", xlsx["Content-Type"])
        self.assertEqual(b"".join(xlsx.streaming_content)[:2], b"PK")
        summary = self.client.get("/api/v1/quotations/summary/")
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertGreaterEqual(summary.data["draft"], 1)

    def test_quotation_follow_up_is_append_only_until_order_conversion(self):
        created = self.client.post("/api/v1/quotations/", {
            "number": "QT-FOLLOW", "customer": self.customer.id, "issue_date": "2026-10-10",
            "lines": [{"product": self.product.id, "description": "Prodotto", "quantity": "2", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        quote = Quotation.objects.get(id=created.data["id"])
        follow = self.client.post(f"/api/v1/quotations/{quote.id}/follow-ups/", {
            "stage": "waiting_reply", "content": "Customer reviewing quotation", "next_action": "Call customer",
            "contacted_at": "2026-10-10T10:00:00Z", "next_follow_up_at": "2026-10-12T10:00:00Z",
        }, format="json")
        self.assertEqual(follow.status_code, 201, follow.data)
        self.assertEqual(QuotationFollowUp.objects.filter(quotation=quote).count(), 1)
        listed = self.client.get(f"/api/v1/quotations/{quote.id}/follow-ups/")
        self.assertEqual(listed.status_code, 200, listed.data)
        self.assertEqual(listed.data[0]["next_action"], "Call customer")

    def test_accepted_quotation_generates_contract_and_commercial_invoice_but_not_packing_list(self):
        created = self.client.post("/api/v1/quotations/", {
            "number": "QT-DOCS", "customer": self.customer.id, "issue_date": "2026-10-10",
            "payment_terms": "30 days", "delivery_terms": "FOB", "incoterm": "FOB",
            "lines": [{"product": self.product.id, "description": "Prodotto", "quantity": "40", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        quote = Quotation.objects.get(id=created.data["id"])
        self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "pending_approval"}, format="json")
        self.client.post(f"/api/v1/quotations/{quote.id}/approve/", {}, format="json")
        self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "sent"}, format="json")
        accepted = self.client.post(f"/api/v1/quotations/{quote.id}/transition/", {"status": "accepted"}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        contract = self.client.post(f"/api/v1/quotations/{quote.id}/generate-contract/", {"number": "CT-QT-DOCS"}, format="json")
        commercial = self.client.post(f"/api/v1/quotations/{quote.id}/generate-commercial-invoice/", {"number": "CI-QT-DOCS"}, format="json")
        packing = self.client.post(f"/api/v1/quotations/{quote.id}/generate-packing-list/", {"number": "PL-QT-DOCS"}, format="json")
        self.assertEqual(contract.status_code, 201, contract.data)
        self.assertEqual(commercial.status_code, 201, commercial.data)
        self.assertEqual(packing.status_code, 409, packing.data)
        self.assertTrue(SalesContract.objects.filter(number="CT-QT-DOCS").exists())
        self.assertTrue(CommercialInvoice.objects.filter(number="CI-QT-DOCS").exists())
        self.assertFalse(PackingList.objects.filter(number="PL-QT-DOCS").exists())
        contract_pdf = self.client.get(f"/api/v1/sales-contracts/{contract.data['id']}/download-pdf/")
        commercial_pdf = self.client.get(f"/api/v1/commercial-invoices/{commercial.data['id']}/download-pdf/")
        self.assertEqual(b"".join(contract_pdf.streaming_content)[:4], b"%PDF")
        self.assertEqual(b"".join(commercial_pdf.streaming_content)[:4], b"%PDF")

    def test_invoice_partial_and_full_payment(self):
        invoice_response = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-001", "customer": self.customer.id, "invoice_date": "2026-10-09",
            "due_date": "2026-11-08", "currency": "EUR", "notes": "",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "100", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(invoice_response.status_code, 201, invoice_response.data)
        invoice = SalesInvoice.objects.get(number="INV-001")
        issued = self.client.post(f"/api/v1/sales-invoices/{invoice.id}/issue/", {}, format="json")
        self.assertEqual(issued.status_code, 200, issued.data)
        pdf = self.client.get(f"/api/v1/sales-invoices/{invoice.id}/download-pdf/")
        xlsx = self.client.get(f"/api/v1/sales-invoices/{invoice.id}/download-xlsx/")
        self.assertEqual(b"".join(pdf.streaming_content)[:4], b"%PDF")
        self.assertEqual(b"".join(xlsx.streaming_content)[:2], b"PK")
        prepared_email = self.client.post(f"/api/v1/sales-invoices/{invoice.id}/prepare-email/", {}, format="json")
        self.assertEqual(prepared_email.status_code, 201, prepared_email.data)
        outbound = OutboundEmail.objects.get(entity_type="SalesInvoice", entity_id=str(invoice.pk))
        self.assertEqual(outbound.status, OutboundEmail.Status.READY)
        self.assertEqual(len(outbound.attachments), 2)
        payload, filename, content_type = _attachment_content(outbound.attachments[0])
        self.assertEqual(payload[:4], b"%PDF")
        self.assertTrue(filename.endswith(".pdf"))
        self.assertEqual(content_type, "application/pdf")
        xlsx_payload, xlsx_filename, xlsx_content_type = _attachment_content(outbound.attachments[1])
        self.assertEqual(xlsx_payload[:2], b"PK")
        self.assertTrue(xlsx_filename.endswith(".xlsx"))
        self.assertEqual(
            xlsx_content_type,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        self.assertEqual(invoice.document_archives.count(), 2)
        self.assertEqual(
            set(invoice.document_archives.values_list("version", flat=True)),
            {1},
        )
        repeated_xlsx = self.client.get(f"/api/v1/sales-invoices/{invoice.id}/download-xlsx/")
        self.assertEqual(repeated_xlsx.status_code, 200)
        self.assertEqual(invoice.document_archives.count(), 2)
        blocked_cancel = self.client.post(f"/api/v1/sales-invoices/{invoice.id}/cancel/", {}, format="json")
        self.assertEqual(blocked_cancel.status_code, 409)
        first = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-001", "customer": self.customer.id, "payment_date": "2026-10-10",
            "amount": "50", "method": "bank", "reference": "BANK-1", "notes": "",
            "allocations": [{"invoice": invoice.id, "amount": "50"}],
        }, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        invoice.refresh_from_db()
        self.assertEqual(invoice.status, "partially_paid")
        second = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-002", "customer": self.customer.id, "payment_date": "2026-10-11",
            "amount": "72", "method": "bank", "reference": "BANK-2", "notes": "",
            "allocations": [{"invoice": invoice.id, "amount": "72"}],
        }, format="json")
        self.assertEqual(second.status_code, 201, second.data)
        invoice.refresh_from_db()
        self.assertEqual(invoice.status, "paid")
        self.assertEqual(PaymentReceipt.objects.count(), 2)

    def test_invoice_due_date_uses_customer_terms(self):
        self.customer.payment_terms_days = 30
        self.customer.save(update_fields=["payment_terms_days", "updated_at"])
        created = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-AUTO-DUE", "customer": self.customer.id, "invoice_date": "2026-10-01",
            "currency": "EUR", "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "10", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["due_date"], "2026-10-31")

    def test_invoice_requires_valid_exchange_rate_snapshot(self):
        invalid_eur = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-RATE-EUR", "customer": self.customer.id,
            "invoice_date": "2026-10-01", "currency": "EUR",
            "exchange_rate_to_eur": "0.90",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "10", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(invalid_eur.status_code, 400, invalid_eur.data)

        invalid_foreign = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-RATE-USD-ZERO", "customer": self.customer.id,
            "invoice_date": "2026-10-01", "currency": "USD",
            "exchange_rate_to_eur": "0",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "10", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(invalid_foreign.status_code, 400, invalid_foreign.data)

        valid_foreign = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-RATE-USD", "customer": self.customer.id,
            "invoice_date": "2026-10-01", "currency": "USD",
            "exchange_rate_to_eur": "0.920000",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "10", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(valid_foreign.status_code, 201, valid_foreign.data)
        self.assertEqual(valid_foreign.data["exchange_rate_to_eur"], "0.920000")

    def test_contract_uses_controlled_lifecycle_and_multiple_orders(self):
        first = SalesOrder.objects.create(number="SO-CONTRACT-1", customer=self.customer, order_date="2026-10-10")
        second = SalesOrder.objects.create(number="SO-CONTRACT-2", customer=self.customer, order_date="2026-10-10")
        created = self.client.post("/api/v1/sales-contracts/", {
            "number": "CT-CLOSED-LOOP", "customer": self.customer.id, "start_date": "2026-10-10",
            "currency": "EUR", "contract_value": "1000", "payment_terms": "30% deposit",
            "delivery_terms": "DDP Milano", "order": first.id,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        contract = SalesContract.objects.get(number="CT-CLOSED-LOOP")
        self.assertTrue(SalesContractOrder.objects.filter(contract=contract, order=first).exists())
        linked = self.client.post(f"/api/v1/sales-contracts/{contract.id}/link-order/", {"order": second.id}, format="json")
        self.assertEqual(linked.status_code, 200, linked.data)
        submitted = self.client.post(f"/api/v1/sales-contracts/{contract.id}/submit-signature/", {}, format="json")
        self.assertEqual(submitted.status_code, 200, submitted.data)
        self.assertEqual(submitted.data["status"], "pending_signature")
        activated = self.client.post(f"/api/v1/sales-contracts/{contract.id}/activate/", {}, format="json")
        self.assertEqual(activated.status_code, 200, activated.data)
        self.assertEqual(activated.data["status"], "active")
        self.assertEqual(len(activated.data["linked_orders"]), 2)
        self.assertTrue(activated.data["blockers"])

    def test_advance_payment_can_reference_contract_before_invoice(self):
        contract = SalesContract.objects.create(
            number="CT-DEPOSIT", customer=self.customer, start_date="2026-10-10", contract_value=1000,
            payment_terms="30% deposit", delivery_terms="DDP", status=SalesContract.Status.ACTIVE,
        )
        receipt = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-DEPOSIT", "customer": self.customer.id, "currency": "EUR",
            "contract": contract.id, "payment_date": "2026-10-10", "amount": "300",
            "method": "bank", "reference": "ADVANCE-1", "allocations": [],
        }, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(PaymentReceipt.objects.get(number="RCPT-DEPOSIT").unallocated_amount, Decimal("300"))

    def test_invoice_cannot_exceed_shipped_delivery_note_quantity(self):
        order = SalesOrder.objects.create(
            number="SO-INVOICE-LIMIT", customer=self.customer, order_date="2026-10-10",
            status=SalesOrder.Status.PARTIALLY_SHIPPED,
        )
        order_line = SalesOrderLine.objects.create(order=order, product=self.product, quantity=10, unit_price=5, vat_rate=22)
        location = InventoryLocation.objects.create(code="INV-LIMIT", name="Main", kind="internal")
        note = DeliveryNote.objects.create(
            number="DDT-INVOICE-LIMIT", order=order, source_location=location,
            issue_date="2026-10-10", status=DeliveryNote.Status.SHIPPED,
        )
        delivery_line = DeliveryNoteLine.objects.create(delivery_note=note, order_line=order_line, product=self.product, quantity=4)
        created = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-OVER-SHIPPED", "customer": self.customer.id, "order": order.id,
            "delivery_note": note.id, "invoice_date": "2026-10-10", "currency": "EUR",
            "lines": [{"product": self.product.id, "order_line": order_line.id, "delivery_note_line": delivery_line.id, "description": "Prodotto", "quantity": "5", "unit_price": "5", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        issued = self.client.post(f"/api/v1/sales-invoices/{created.data['id']}/issue/", {}, format="json")
        self.assertEqual(issued.status_code, 409, issued.data)
        self.assertIn("来源数量校验失败", issued.data["detail"])

    def test_received_return_creates_credit_note_and_limits_cumulative_quantity(self):
        order = SalesOrder.objects.create(
            number="SO-RETURN-CREDIT", customer=self.customer, order_date="2026-10-10",
            status=SalesOrder.Status.INVOICED,
        )
        order_line = SalesOrderLine.objects.create(
            order=order, product=self.product, quantity=5, unit_price=100, vat_rate=22,
        )
        invoice = SalesInvoice.objects.create(
            number="INV-RETURN-CREDIT", customer=self.customer, order=order,
            invoice_date="2026-10-10", currency="EUR", status=SalesInvoice.Status.ISSUED,
            created_by=self.user,
        )
        invoice_line = SalesInvoiceLine.objects.create(
            invoice=invoice, order_line=order_line, product=self.product, description="产品",
            quantity=5, unit_price=100, discount_percent=0, vat_rate=22,
        )
        location = InventoryLocation.objects.create(code="RET-CREDIT", name="退货仓", kind="internal")
        created = self.client.post("/api/v1/sales-returns/", {
            "number": "SR-CREDIT-1", "customer": self.customer.id, "sales_order": order.id,
            "sales_invoice": invoice.id, "destination_location": location.id, "reason": "客户退回",
            "lines": [{
                "product": self.product.id, "invoice_line": invoice_line.id, "quantity": "3",
                "good_quantity": "2", "damaged_quantity": "1", "lot_code": "RET-1",
            }],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        return_id = created.data["id"]
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/approve/", {}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/v1/sales-returns/{return_id}/receive/", {}, format="json").status_code, 200)
        inspected = self.client.post(f"/api/v1/sales-returns/{return_id}/inspect/", {
            "lines": [{"id": created.data["lines"][0]["id"], "good_quantity": "2", "damaged_quantity": "1"}]
        }, format="json")
        self.assertEqual(inspected.status_code, 200, inspected.data)
        credit = self.client.post("/api/v1/credit-notes/from-return/", {
            "sales_return": return_id, "number": "CN-RETURN-1", "issue_date": "2026-10-10",
        }, format="json")
        self.assertEqual(credit.status_code, 201, credit.data)
        self.assertEqual(Decimal(credit.data["subtotal"]), Decimal("300"))
        self.assertEqual(Decimal(credit.data["vat_total"]), Decimal("66"))
        issued = self.client.post(f"/api/v1/credit-notes/{credit.data['id']}/issue/", {}, format="json")
        self.assertEqual(issued.status_code, 200, issued.data)
        invoice.refresh_from_db()
        self.assertEqual(invoice.credited_amount, Decimal("366"))
        self.assertEqual(invoice.outstanding_amount, Decimal("244"))
        duplicate = self.client.post("/api/v1/sales-returns/", {
            "number": "SR-CREDIT-2", "customer": self.customer.id, "sales_order": order.id,
            "sales_invoice": invoice.id, "destination_location": location.id, "reason": "再次退回",
            "lines": [{
                "product": self.product.id, "invoice_line": invoice_line.id, "quantity": "3",
                "good_quantity": "3", "damaged_quantity": "0", "lot_code": "RET-2",
            }],
        }, format="json")
        self.assertEqual(duplicate.status_code, 400, duplicate.data)
        self.assertEqual(CreditNote.objects.count(), 1)
        pdf = self.client.get(f"/api/v1/credit-notes/{credit.data['id']}/download-pdf/")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(b"".join(pdf.streaming_content)[:4], b"%PDF")

    def test_unallocated_advance_can_be_allocated_later_and_remaining_balance_refunded(self):
        invoice = SalesInvoice.objects.create(
            number="INV-LATE-ALLOC", customer=self.customer, invoice_date="2026-09-01",
            due_date="2026-09-10", currency="EUR", status=SalesInvoice.Status.ISSUED,
            created_by=self.user,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, description="产品", quantity=1,
            unit_price=100, discount_percent=0, vat_rate=22,
        )
        receipt_response = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-ADVANCE-LATE", "customer": self.customer.id, "currency": "EUR",
            "payment_date": "2026-10-10", "amount": "150", "method": "bank",
            "reference": "ADV-LATE", "allocations": [],
        }, format="json")
        self.assertEqual(receipt_response.status_code, 201, receipt_response.data)
        receipt = PaymentReceipt.objects.get(number="RCPT-ADVANCE-LATE")
        allocated = self.client.post(f"/api/v1/payment-receipts/{receipt.id}/allocate/", {
            "allocations": [{"invoice": invoice.id, "amount": "100"}],
        }, format="json")
        self.assertEqual(allocated.status_code, 200, allocated.data)
        invoice.refresh_from_db(); receipt.refresh_from_db()
        self.assertEqual(invoice.status, SalesInvoice.Status.PARTIALLY_PAID)
        self.assertEqual(receipt.unallocated_amount, Decimal("50"))
        refunded = self.client.post("/api/v1/payment-refunds/", {
            "number": "RFND-ADVANCE-LATE", "receipt": receipt.id, "refund_date": "2026-10-10",
            "amount": "50", "method": "bank", "reference": "BANK-REFUND", "reason": "退回多付款",
        }, format="json")
        self.assertEqual(refunded.status_code, 201, refunded.data)
        self.assertEqual(refunded.data["status"], PaymentRefund.Status.REQUESTED)
        receipt.refresh_from_db()
        self.assertEqual(receipt.refunded_amount, Decimal("0"))
        approved = self.client.post(
            f"/api/v1/payment-refunds/{refunded.data['id']}/approve/", {"review_note": "复核通过"}, format="json"
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        paid = self.client.post(
            f"/api/v1/payment-refunds/{refunded.data['id']}/pay/", {"reference": "BANK-REFUND"}, format="json"
        )
        self.assertEqual(paid.status_code, 200, paid.data)
        self.assertEqual(paid.data["status"], PaymentRefund.Status.PAID)
        receipt.refresh_from_db()
        self.assertEqual(receipt.refunded_amount, Decimal("50"))
        self.assertEqual(receipt.unallocated_amount, Decimal("0"))
        self.assertTrue(CashbookEntry.objects.filter(reference_type="PaymentRefund", posted=True).exists())
        self.assertTrue(JournalEntry.objects.filter(source_type="PaymentRefund", status="posted").exists())
        excess = self.client.post("/api/v1/payment-refunds/", {
            "number": "RFND-EXCESS", "receipt": receipt.id, "refund_date": "2026-10-10",
            "amount": "1", "method": "bank", "reason": "超过余额",
        }, format="json")
        self.assertEqual(excess.status_code, 400, excess.data)
        aging = self.client.get("/api/v1/payment-receipts/aging/")
        self.assertEqual(aging.status_code, 200, aging.data)
        self.assertEqual(aging.data["rows"][0]["number"], invoice.number)
        self.assertIn("EUR", aging.data["buckets_by_currency"])
        summary = self.client.get("/api/v1/payment-receipts/summary/")
        self.assertEqual(summary.status_code, 200, summary.data)
        customer_row = next(row for row in summary.data["customers"] if row["customer"] == self.customer.id)
        self.assertEqual(Decimal(customer_row["outstanding"]), Decimal("22"))

    def test_customer_statement_uses_cash_ledger_without_double_counting_allocations(self):
        invoice = SalesInvoice.objects.create(
            number="INV-STMT-1", customer=self.customer, invoice_date="2026-09-01",
            due_date="2026-09-30", currency="EUR", status=SalesInvoice.Status.ISSUED,
            created_by=self.user,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, description="对账商品", quantity=1,
            unit_price=100, discount_percent=0, vat_rate=22,
        )
        receipt_response = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-STMT-1", "customer": self.customer.id, "currency": "EUR",
            "payment_date": "2026-09-10", "amount": "50", "method": "bank",
            "allocations": [{"invoice": invoice.id, "amount": "50"}],
        }, format="json")
        self.assertEqual(receipt_response.status_code, 201, receipt_response.data)
        statement = self.client.get(
            "/api/v1/payment-receipts/customer-statement/",
            {"customer": self.customer.id, "currency": "EUR", "date_from": "2026-09-01", "date_to": "2026-09-30"},
        )
        self.assertEqual(statement.status_code, 200, statement.data)
        self.assertEqual(Decimal(statement.data["period_debit"]), Decimal("122"))
        self.assertEqual(Decimal(statement.data["period_credit"]), Decimal("50"))
        self.assertEqual(Decimal(statement.data["closing_balance"]), Decimal("72"))
        self.assertEqual([row["kind"] for row in statement.data["entries"]], ["invoice", "receipt"])

    def test_customer_statement_separates_currencies_and_calculates_opening_balance(self):
        old_invoice = SalesInvoice.objects.create(
            number="INV-STMT-OLD", customer=self.customer, invoice_date="2026-08-01",
            currency="USD", status=SalesInvoice.Status.ISSUED, created_by=self.user,
        )
        SalesInvoiceLine.objects.create(
            invoice=old_invoice, product=self.product, description="USD 商品", quantity=1,
            unit_price=100, discount_percent=0, vat_rate=0,
        )
        PaymentReceipt.objects.create(
            number="RCPT-STMT-USD", customer=self.customer, currency="USD",
            payment_date="2026-09-05", amount=30, created_by=self.user,
        )
        statement = self.client.get(
            "/api/v1/payment-receipts/customer-statement/",
            {"customer": self.customer.id, "currency": "USD", "date_from": "2026-09-01", "date_to": "2026-09-30"},
        )
        self.assertEqual(statement.status_code, 200, statement.data)
        self.assertEqual(Decimal(statement.data["opening_balance"]), Decimal("100"))
        self.assertEqual(Decimal(statement.data["period_credit"]), Decimal("30"))
        self.assertEqual(Decimal(statement.data["closing_balance"]), Decimal("70"))
        self.assertTrue(all(row["number"] != "INV-STMT-OLD" for row in statement.data["entries"]))

    def test_receivable_summary_and_aging_never_mix_currencies(self):
        for currency in ("EUR", "USD"):
            invoice = SalesInvoice.objects.create(
                number=f"INV-CURRENCY-{currency}", customer=self.customer, invoice_date="2026-09-01",
                due_date=None, currency=currency, status=SalesInvoice.Status.ISSUED, created_by=self.user,
            )
            SalesInvoiceLine.objects.create(
                invoice=invoice, product=self.product, description=currency, quantity=1,
                unit_price=100, discount_percent=0, vat_rate=0,
            )
        summary = self.client.get("/api/v1/payment-receipts/summary/")
        rows = [row for row in summary.data["customers"] if row["customer"] == self.customer.id]
        self.assertEqual({row["currency"] for row in rows}, {"EUR", "USD"})
        self.assertEqual(len(rows), 2)
        aging = self.client.get("/api/v1/payment-receipts/aging/")
        self.assertEqual(set(aging.data["buckets_by_currency"]), {"EUR", "USD"})
        self.assertEqual(Decimal(aging.data["buckets_by_currency"]["EUR"]["missing_due_date"]), Decimal("100"))
        self.assertEqual(Decimal(aging.data["buckets_by_currency"]["USD"]["missing_due_date"]), Decimal("100"))

    def test_invoice_summary_is_server_side_date_filtered_and_currency_safe(self):
        for currency, rate in (("EUR", "1"), ("USD", "0.9")):
            invoice = SalesInvoice.objects.create(
                number=f"INV-SUMMARY-{currency}", customer=self.customer,
                invoice_date="2026-09-15", due_date="2026-09-20",
                currency=currency, exchange_rate_to_eur=rate,
                status=SalesInvoice.Status.ISSUED, created_by=self.user,
            )
            SalesInvoiceLine.objects.create(
                invoice=invoice, product=self.product, description=currency,
                quantity=1, unit_price=100, discount_percent=0, vat_rate=0,
            )
        SalesInvoice.objects.create(
            number="INV-SUMMARY-OUTSIDE", customer=self.customer,
            invoice_date="2026-10-01", currency="EUR",
            status=SalesInvoice.Status.PAID, created_by=self.user,
        )
        summary = self.client.get(
            "/api/v1/sales-invoices/summary/",
            {"date_from": "2026-09-01", "date_to": "2026-09-30"},
        )
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertEqual(summary.data["invoice_count"], 2)
        self.assertEqual(summary.data["open_count"], 2)
        self.assertEqual(summary.data["paid_count"], 0)
        self.assertEqual({row["currency"] for row in summary.data["currencies"]}, {"EUR", "USD"})
        usd = next(row for row in summary.data["currencies"] if row["currency"] == "USD")
        self.assertEqual(Decimal(usd["outstanding"]), Decimal("100.00"))
        self.assertEqual(Decimal(usd["base_eur"]), Decimal("90.00"))

    def test_posted_receipt_creates_cashbook_and_uses_controlled_reversal(self):
        invoice = SalesInvoice.objects.create(
            number="INV-REVERSE-1", customer=self.customer, invoice_date="2026-09-01",
            currency="EUR", status=SalesInvoice.Status.ISSUED, created_by=self.user,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, description="冲销商品", quantity=1,
            unit_price=100, discount_percent=0, vat_rate=0,
        )
        created = self.client.post("/api/v1/payment-receipts/", {
            "number": "RCPT-REVERSE-1", "customer": self.customer.id, "currency": "EUR",
            "payment_date": "2026-09-10", "amount": "100", "method": "bank",
            "reference": "BANK-001", "allocations": [{"invoice": invoice.id, "amount": "100"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        receipt = PaymentReceipt.objects.get(pk=created.data["id"])
        self.assertEqual(receipt.status, PaymentReceipt.Status.POSTED)
        self.assertTrue(CashbookEntry.objects.filter(number="CB-RCPT-REVERSE-1", posted=True).exists())
        receipt_pdf = self.client.get(f"/api/v1/payment-receipts/{receipt.id}/download-pdf/")
        self.assertEqual(receipt_pdf.status_code, 200)
        self.assertEqual(b"".join(receipt_pdf.streaming_content)[:4], b"%PDF")
        blocked_delete = self.client.delete(f"/api/v1/payment-receipts/{receipt.id}/")
        self.assertEqual(blocked_delete.status_code, 409, blocked_delete.data)
        reversed_response = self.client.post(
            f"/api/v1/payment-receipts/{receipt.id}/reverse/", {"reason": "银行退票"}, format="json"
        )
        self.assertEqual(reversed_response.status_code, 200, reversed_response.data)
        receipt.refresh_from_db(); invoice.refresh_from_db()
        self.assertEqual(receipt.status, PaymentReceipt.Status.REVERSED)
        self.assertEqual(invoice.status, SalesInvoice.Status.ISSUED)
        self.assertTrue(CashbookEntry.objects.filter(number="CB-REV-RCPT-REVERSE-1", posted=True).exists())

    def test_partial_delivery_and_invoicing_are_controlled_by_source_line(self):
        order = SalesOrder.objects.create(
            number="SO-LINE-TRACE", customer=self.customer, order_date="2026-10-10",
            status=SalesOrder.Status.SHIPPED,
        )
        first_line = SalesOrderLine.objects.create(order=order, product=self.product, description="批次A", quantity=5, unit_price=10, vat_rate=22)
        second_line = SalesOrderLine.objects.create(order=order, product=self.product, description="批次B", quantity=5, unit_price=12, vat_rate=22)
        location = InventoryLocation.objects.create(code="LINE-TRACE", name="主仓", kind="internal")
        note = DeliveryNote.objects.create(
            number="DDT-LINE-TRACE", order=order, source_location=location,
            issue_date="2026-10-10", status=DeliveryNote.Status.SHIPPED,
        )
        first_delivery = DeliveryNoteLine.objects.create(delivery_note=note, order_line=first_line, product=self.product, quantity=2)
        second_delivery = DeliveryNoteLine.objects.create(delivery_note=note, order_line=second_line, product=self.product, quantity=3)
        over = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-LINE-OVER", "customer": self.customer.id, "order": order.id,
            "delivery_note": note.id, "invoice_date": "2026-10-10", "currency": "EUR",
            "lines": [{"product": self.product.id, "order_line": first_line.id, "delivery_note_line": first_delivery.id, "description": "批次A", "quantity": "3", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"}],
        }, format="json")
        self.assertEqual(over.status_code, 201, over.data)
        rejected = self.client.post(f"/api/v1/sales-invoices/{over.data['id']}/issue/", {}, format="json")
        self.assertEqual(rejected.status_code, 409, rejected.data)
        valid = self.client.post("/api/v1/sales-invoices/", {
            "number": "INV-LINE-VALID", "customer": self.customer.id, "order": order.id,
            "delivery_note": note.id, "invoice_date": "2026-10-10", "currency": "EUR",
            "lines": [
                {"product": self.product.id, "order_line": first_line.id, "delivery_note_line": first_delivery.id, "description": "批次A", "quantity": "2", "unit_price": "10", "discount_percent": "0", "vat_rate": "22"},
                {"product": self.product.id, "order_line": second_line.id, "delivery_note_line": second_delivery.id, "description": "批次B", "quantity": "3", "unit_price": "12", "discount_percent": "0", "vat_rate": "22"},
            ],
        }, format="json")
        self.assertEqual(valid.status_code, 201, valid.data)
        self.assertEqual(valid.data["sdi_document_type"], "TD24")
        self.assertEqual(valid.data["operation_date"], "2026-10-10")
        self.assertEqual(valid.data["sdi_submission_deadline"], "2026-11-15")
        self.assertEqual(self.client.post(f"/api/v1/sales-invoices/{valid.data['id']}/issue/", {}, format="json").status_code, 200)
        self.customer.vat_number = "IT12345678901"
        self.customer.recipient_code = "ABC1234"
        self.customer.save(update_fields=["vat_number", "recipient_code", "updated_at"])
        CustomerAddress.objects.create(
            customer=self.customer, code="BILLING-SDI", name="Billing", address_type="billing",
            address_line="Via Roma 1", city="Milano", province="MI", postal_code="20100",
            country="IT", is_default=True, active=True,
        )
        ConnectorConfig.objects.create(
            connector="sdi", display_name="SDI test", mode="manual", active=True,
            settings={"issuer": {
                "country_code": "IT", "vat_number": "12345678901", "name": "SIGLOW SRL",
                "tax_regime": "RF01", "address": "Via Test 1", "postal_code": "20100",
                "city": "Milano", "province": "MI", "country": "IT",
            }},
        )
        fiscal_archive = archive_fatturapa_xml(
            SalesInvoice.objects.get(pk=valid.data["id"]), self.user
        )
        self.assertIn(b"<TipoDocumento>TD24</TipoDocumento>", bytes(fiscal_archive.content))
        first_prepare = self.client.post(
            f"/api/v1/sales-invoices/{valid.data['id']}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(first_prepare.status_code, 201, first_prepare.data)
        duplicate_prepare = self.client.post(
            f"/api/v1/sales-invoices/{valid.data['id']}/prepare-sdi/", {}, format="json"
        )
        self.assertEqual(duplicate_prepare.status_code, 409, duplicate_prepare.data)
        serialized = self.client.get(f"/api/v1/sales-orders/{order.id}/")
        self.assertEqual(serialized.status_code, 200, serialized.data)
        lines = {line["id"]: line for line in serialized.data["lines"]}
        self.assertEqual(Decimal(lines[first_line.id]["shipped_quantity"]), Decimal("2"))
        self.assertEqual(Decimal(lines[first_line.id]["invoiced_quantity"]), Decimal("2"))
        self.assertEqual(Decimal(lines[first_line.id]["remaining_to_ship"]), Decimal("3"))
        self.assertEqual(Decimal(lines[first_line.id]["remaining_to_invoice"]), Decimal("0"))

    def test_confirmed_order_can_generate_contract_with_inherited_terms_and_owner_list(self):
        owner = get_user_model().objects.create_user(
            "sales-owner", password="test-pass-123", first_name="Mario", last_name="Rossi", email="mario@example.com"
        )
        order = SalesOrder.objects.create(
            number="SO-CONTRACT-DIRECT", customer=self.customer, order_date="2026-10-10",
            status=SalesOrder.Status.CONFIRMED, currency="EUR", payment_terms="30 days",
            delivery_terms="DDP", sales_owner=owner,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=2,
            unit_price=10, discount_percent=0, vat_rate=22,
        )
        owners = self.client.get("/api/v1/sales-orders/sales-owners/")
        self.assertEqual(owners.status_code, 200, owners.data)
        self.assertTrue(any(row["id"] == owner.id and row["name"] == "Mario Rossi" for row in owners.data))
        created = self.client.post(f"/api/v1/sales-orders/{order.id}/create-contract/", {
            "number": "CT-SO-DIRECT", "start_date": "2026-10-10",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["payment_terms"], "30 days")
        self.assertEqual(created.data["delivery_terms"], "DDP")
        self.assertEqual(Decimal(created.data["contract_value"]), Decimal("24.40"))
        self.assertTrue(SalesContractOrder.objects.filter(contract_id=created.data["id"], order=order).exists())
        duplicate = self.client.post(f"/api/v1/sales-orders/{order.id}/create-contract/", {
            "number": "CT-SO-DUPLICATE",
        }, format="json")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)

    def test_cancel_order_cascades_open_picking_and_blocks_follow_up_actions(self):
        location = InventoryLocation.objects.create(code="CANCEL-WH", name="Cancel WH", kind="internal")
        order = SalesOrder.objects.create(
            number="SO-CANCEL-CASCADE", customer=self.customer, order_date="2026-10-10",
            status=SalesOrder.Status.ALLOCATED, currency="EUR",
        )
        line = SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=1,
            unit_price=10, discount_percent=0, vat_rate=22,
        )
        picking = PickingList.objects.create(number="PK-CANCEL-CASCADE", order=order, location=location)
        cancelled = self.client.post(f"/api/v1/sales-orders/{order.id}/cancel/", {"reason": "客户取消"}, format="json")
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        order.refresh_from_db();picking.refresh_from_db()
        self.assertEqual(order.status, SalesOrder.Status.CANCELLED)
        self.assertEqual(picking.status, PickingList.Status.CANCELLED)
        self.assertEqual(self.client.post(f"/api/v1/sales-orders/{order.id}/create-proforma/", {"number": "PI-CANCELLED"}, format="json").status_code, 409)
        self.assertEqual(self.client.post(f"/api/v1/sales-orders/{order.id}/create-contract/", {"number": "CT-CANCELLED"}, format="json").status_code, 409)
        self.assertEqual(self.client.post(f"/api/v1/sales-orders/{order.id}/create-picking/", {"number": "PK-AFTER-CANCEL", "location": location.id, "lines": [{"order_line": line.id, "quantity": "1"}]}, format="json").status_code, 409)

    def test_order_inherits_shipping_address_and_accepts_explicit_sales_owner(self):
        owner = get_user_model().objects.create_user("owner-2", password="test-pass-123", first_name="Luigi")
        created = self.client.post("/api/v1/sales-orders/", {
            "number": "SO-INHERIT-OWNER", "customer": self.customer.id, "order_date": "2026-10-10",
            "currency": "EUR", "source": "manual", "sales_owner": owner.id,
            "shipping_address": "",
            "lines": [{"product": self.product.id, "description": "产品", "quantity": "1", "unit_price": "10", "discount_percent": "0"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["shipping_address"], self.customer.shipping_address)
        self.assertEqual(created.data["sales_owner"], owner.id)
        self.assertEqual(created.data["owner_name"], "Luigi")

    def test_order_owner_name_falls_back_to_username(self):
        owner = get_user_model().objects.create_user("owner-without-full-name", password="test-pass-123")
        order = SalesOrder.objects.create(
            number="SO-OWNER-USERNAME", customer=self.customer, order_date="2026-10-10",
            currency="EUR", source="manual", sales_owner=owner,
        )
        SalesOrderLine.objects.create(
            order=order, product=self.product, description="产品", quantity=1,
            unit_price=10, discount_percent=0, vat_rate=22,
        )

        detail = self.client.get(f"/api/v1/sales-orders/{order.id}/")
        compact = self.client.get("/api/v1/sales-orders/?compact=1&page_size=200")

        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(detail.data["owner_name"], "owner-without-full-name")
        self.assertEqual(compact.status_code, 200, compact.data)
        row = next(item for item in compact.data["results"] if item["id"] == order.id)
        self.assertEqual(row["owner_name"], "owner-without-full-name")
