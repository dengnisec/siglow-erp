from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from pathlib import Path
from tempfile import TemporaryDirectory
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from catalog.models import Customer, Product, Supplier
from finance.models import ExpenseAllocation, PaymentRequest, SupplierInvoice
from inventory.models import InventoryLocation, InventoryReservation, PickingBackorder, PickingLine, PickingList
from inventory.services import available_quantity, create_movement, quantity_at, reserve_order, reserved_quantity
from sales.models import SalesOrder, SalesOrderLine
from .models import Carrier, DeliveryNote, DeliveryNoteLine, DeliveryProof, LogisticsCharge, PackingCarton, PackingCartonItem, PackingList
from .services import ship_delivery_note
from .serializers import PackingCartonItemSerializer


class PackingQuantityPrecisionTests(TestCase):
    def setUp(self):
        self.piece = Product.objects.create(sku="PACK-QTY-PCS", name_zh="整数装箱商品", base_uom="PCS")
        self.weight = Product.objects.create(sku="PACK-QTY-KG", name_zh="称重装箱商品", base_uom="KG")

    def test_carton_item_rejects_piece_fraction(self):
        serializer = PackingCartonItemSerializer()
        with self.assertRaisesMessage(Exception, "数量必须是整数"):
            serializer.validate({
                "packing_line": SimpleNamespace(product=self.piece),
                "quantity": Decimal("1.500"),
            })

    def test_carton_item_allows_weight_fraction(self):
        serializer = PackingCartonItemSerializer()
        attrs = {
            "packing_line": SimpleNamespace(product=self.weight),
            "quantity": Decimal("1.500"),
        }
        self.assertEqual(serializer.validate(attrs), attrs)


class DeliveryWorkflowTests(TestCase):
    def setUp(self):
        self.temp_directory = TemporaryDirectory()
        self.addCleanup(self.temp_directory.cleanup)
        self.media_settings = override_settings(MEDIA_ROOT=Path(self.temp_directory.name) / "media")
        self.media_settings.enable()
        self.addCleanup(self.media_settings.disable)
        self.user = get_user_model().objects.create_user("warehouse", password="test-pass-123", is_superuser=True)
        self.product = Product.objects.create(sku="SHIP-1", name_zh="发货商品")
        self.customer = Customer.objects.create(code="SHIP-C", name="发货客户", market="italian")
        self.supplier_location = InventoryLocation.objects.create(code="SHIP-SUP", name="供应商", kind="supplier")
        self.carrier_supplier = Supplier.objects.create(code="CARRIER-SUP", name="Test Carrier")
        self.carrier = Carrier.objects.create(
            code="CARRIER-1", name="Test Carrier", supplier=self.carrier_supplier,
        )
        self.main = InventoryLocation.objects.create(code="SHIP-MAIN", name="主仓", kind="internal")
        self.order = SalesOrder.objects.create(number="SO-SHIP", customer=self.customer, order_date=date.today(), status="confirmed")
        self.order_line = SalesOrderLine.objects.create(order=self.order, product=self.product, quantity=10, unit_price=2)
        create_movement(product=self.product, source_location=self.supplier_location, destination_location=self.main, quantity=10, reference="IN-SHIP", movement_type="receipt", user=self.user)
        reserve_order(self.order, self.main, self.user)
        self.client.force_login(self.user)

    def make_note(self, number, quantity):
        note = DeliveryNote.objects.create(
            number=number, order=self.order, source_location=self.main, issue_date=date.today(),
            shipping_address="Via Test 1, Milano", carrier_account=self.carrier,
            carrier=self.carrier.name, tracking_number=f"TRK-{number}",
            created_by=self.user,
        )
        DeliveryNoteLine.objects.create(delivery_note=note, order_line=self.order_line, product=self.product, quantity=quantity)
        return note

    def finalize_packing(self, note, number=None):
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": number or f"PL-{note.number}", "issue_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["lines"][0]["product_image"], "")
        packing = PackingList.objects.get(pk=response.json()["id"])
        line = packing.lines.get()
        line.net_weight_kg = Decimal("1")
        line.gross_weight_kg = Decimal("1.2")
        line.dimensions_cm = "50×40×50"
        line.full_clean()
        line.save()
        carton = PackingCarton(
            packing_list=packing, carton_number=f"C-{packing.id}-1",
            net_weight_kg=Decimal("1"), gross_weight_kg=Decimal("1.2"),
            length_cm=Decimal("50"), width_cm=Decimal("40"), height_cm=Decimal("50"),
        )
        carton.full_clean()
        carton.save()
        item = PackingCartonItem(
            carton=carton, packing_line=line, product=line.product, quantity=line.quantity,
        )
        item.full_clean()
        item.save()
        response = self.client.post(f"/api/v1/packing-lists/{packing.id}/finalize/")
        self.assertEqual(response.status_code, 200, response.content)
        packing.refresh_from_db()
        return packing

    def test_packing_physical_values_are_validated_and_volume_is_derived(self):
        note = self.make_note("DDT-PHYSICAL", 4)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-PHYSICAL", "issue_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        packing = PackingList.objects.get(pk=response.json()["id"])
        line = packing.lines.get()
        line.carton_count = 2
        line.units_per_carton = Decimal("2")
        line.net_weight_kg = Decimal("8")
        line.gross_weight_kg = Decimal("8")
        line.dimensions_cm = "60x40x35"
        with self.assertRaises(Exception):
            line.full_clean()
        line.gross_weight_kg = Decimal("9")
        line.full_clean()
        self.assertEqual(line.volume_cbm, Decimal("0.1680"))
        line.save()
        for number in ("C-PHYSICAL-1", "C-PHYSICAL-2"):
            carton = PackingCarton(
                packing_list=packing, carton_number=number,
                net_weight_kg=Decimal("4"), gross_weight_kg=Decimal("4.5"),
                length_cm=Decimal("60"), width_cm=Decimal("40"), height_cm=Decimal("35"),
            )
            carton.full_clean()
            carton.save()
            item = PackingCartonItem(
                carton=carton, packing_line=line, product=line.product, quantity=Decimal("2"),
            )
            item.full_clean()
            item.save()
        finalized = self.client.post(f"/api/v1/packing-lists/{packing.id}/finalize/")
        self.assertEqual(finalized.status_code, 200, finalized.content)
        self.assertEqual(Decimal(finalized.json()["total_volume"]), Decimal("0.1680"))


    def test_carton_level_mixed_sku_and_allocation_gate(self):
        note = self.make_note("DDT-CARTONS", 4)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-CARTONS", "issue_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        packing = PackingList.objects.get(pk=response.json()["id"])
        line = packing.lines.get()
        line.carton_count = 2
        line.units_per_carton = Decimal("2")
        line.net_weight_kg = Decimal("8")
        line.gross_weight_kg = Decimal("9")
        line.dimensions_cm = "60x40x35"
        line.full_clean()
        line.save()
        payload = {
            "lines": [{
                "id": line.id, "carton_count": 2, "net_weight_kg": "8",
                "gross_weight_kg": "9", "dimensions_cm": "60x40x35",
            }],
            "cartons": [
                {
                    "carton_number": "C001", "sscc": "123456789012345678",
                    "pallet_number": "P001", "net_weight_kg": "4",
                    "gross_weight_kg": "4.5", "length_cm": "60", "width_cm": "40",
                    "height_cm": "35", "label_printed": False,
                    "items": [{"packing_line": line.id, "quantity": "2"}],
                },
                {
                    "carton_number": "C002", "sscc": "", "pallet_number": "P001",
                    "net_weight_kg": "4", "gross_weight_kg": "4.5",
                    "length_cm": "60", "width_cm": "40", "height_cm": "35",
                    "label_printed": True,
                    "items": [{"packing_line": line.id, "quantity": "2"}],
                },
            ],
        }
        saved = self.client.patch(
            f"/api/v1/packing-lists/{packing.id}/", payload, content_type="application/json"
        )
        self.assertEqual(saved.status_code, 200, saved.content)
        self.assertEqual(PackingCarton.objects.filter(packing_list=packing).count(), 2)
        self.assertEqual(PackingCartonItem.objects.filter(carton__packing_list=packing).count(), 2)
        finalized = self.client.post(f"/api/v1/packing-lists/{packing.id}/finalize/")
        self.assertEqual(finalized.status_code, 200, finalized.content)

    def test_finalize_rejects_missing_carton_allocation(self):
        note = self.make_note("DDT-NO-CARTON", 2)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-NO-CARTON", "issue_date": str(date.today())},
            content_type="application/json",
        )
        packing = PackingList.objects.get(pk=response.json()["id"])
        line = packing.lines.get()
        line.net_weight_kg = Decimal("1")
        line.gross_weight_kg = Decimal("1.2")
        line.dimensions_cm = "50x40x50"
        line.full_clean()
        line.save()
        rejected = self.client.post(f"/api/v1/packing-lists/{packing.id}/finalize/")
        self.assertEqual(rejected.status_code, 409, rejected.content)
        self.assertIn("逐箱明细", str(rejected.json()))

    def test_partial_then_complete_shipping_consumes_reservation(self):
        first = self.make_note("DDT-1", 4)
        self.finalize_packing(first)
        ship_delivery_note(first, self.user)
        self.order.refresh_from_db()
        self.assertEqual(self.order.status, SalesOrder.Status.PARTIALLY_SHIPPED)
        self.assertEqual(quantity_at(self.product.id, self.main.id), Decimal("6"))
        self.assertEqual(reserved_quantity(self.product.id, self.main.id), Decimal("6"))
        self.assertEqual(available_quantity(self.product.id, self.main.id), Decimal("0"))

        second = self.make_note("DDT-2", 6)
        self.finalize_packing(second)
        ship_delivery_note(second, self.user)
        self.order.refresh_from_db()
        reservation = InventoryReservation.objects.get(order_line=self.order_line, location=self.main)
        self.assertEqual(self.order.status, SalesOrder.Status.SHIPPED)
        self.assertEqual(reservation.status, InventoryReservation.Status.CONSUMED)
        self.assertEqual(quantity_at(self.product.id, self.main.id), Decimal("0"))

    def test_shipping_release_picking_completes_backorder(self):
        source_picking = PickingList.objects.create(
            number="PK-BO-SOURCE", order=self.order, location=self.main, status=PickingList.Status.COMPLETED,
        )
        source_line = PickingLine.objects.create(
            picking_list=source_picking, order_line=self.order_line, product=self.product,
            requested_quantity=2, picked_quantity=0,
        )
        release_picking = PickingList.objects.create(
            number="PK-BO-RELEASE", order=self.order, location=self.main, status=PickingList.Status.COMPLETED,
        )
        backorder = PickingBackorder.objects.create(
            number="BO-SHIP-COMPLETE", order_line=self.order_line, source_picking_line=source_line,
            quantity=2, release_picking=release_picking, status=PickingBackorder.Status.RELEASED,
        )
        note = self.make_note("DDT-BO-COMPLETE", 2)
        note.picking_list = release_picking
        note.save(update_fields=["picking_list", "updated_at"])
        self.finalize_packing(note)
        ship_delivery_note(note, self.user)
        backorder.refresh_from_db()
        self.assertEqual(backorder.status, PickingBackorder.Status.COMPLETED)
        self.assertEqual(backorder.resolved_by, self.user)
        self.assertIsNotNone(backorder.completed_at)

    def test_cannot_ship_more_than_reserved(self):
        from django.core.exceptions import ValidationError
        note = self.make_note("DDT-OVER", 11)
        self.finalize_packing(note)
        with self.assertRaises(ValidationError):
            ship_delivery_note(note, self.user)

    def test_delivery_note_creates_its_own_packing_list(self):
        note = self.make_note("DDT-PACK", 4)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-DDT-PACK", "issue_date": "2026-10-10"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        packing = PackingList.objects.get(number="PL-DDT-PACK")
        self.assertEqual(packing.delivery_note, note)
        self.assertEqual(packing.lines.get().quantity, Decimal("4"))

    def test_delivery_note_can_trace_source_picking_list(self):
        picking = PickingList.objects.create(
            number="PK-DDT-TRACE", order=self.order, location=self.main, status=PickingList.Status.COMPLETED
        )
        note = DeliveryNote.objects.create(
            number="DDT-TRACE", picking_list=picking, order=self.order, source_location=self.main,
            issue_date=date.today(), created_by=self.user,
        )
        self.assertEqual(note.picking_list, picking)
        self.assertEqual(picking.delivery_note, note)

    def test_ship_requires_finalized_packing_and_transport_reference(self):
        from django.core.exceptions import ValidationError
        note = self.make_note("DDT-GATE", 2)
        with self.assertRaisesMessage(ValidationError, "已确认装箱单"):
            ship_delivery_note(note, self.user)
        self.finalize_packing(note)
        note.carrier_account = None
        note.save(update_fields=["carrier_account"])
        with self.assertRaisesMessage(ValidationError, "物流公司"):
            ship_delivery_note(note, self.user)

    def test_api_rejects_direct_ddt_creation(self):
        self.make_note("DDT-EXISTING", 7)
        response = self.client.post(
            "/api/v1/delivery-notes/",
            {
                "number": "DDT-TOO-MUCH", "order": self.order.id, "source_location": self.main.id,
                "issue_date": str(date.today()), "shipping_address": "Via Test 1",
                "lines": [{"order_line": self.order_line.id, "product": self.product.id, "quantity": "4"}],
            },
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 405, response.content)
        self.assertIn("必须由已完成扫码校验的配货单生成", str(response.json()))

    def test_cancelled_packing_can_be_recreated_but_formal_pdf_requires_finalized(self):
        note = self.make_note("DDT-REPACK", 2)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-REPACK-1", "issue_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        packing = PackingList.objects.get(pk=response.json()["id"])
        response = self.client.get(f"/api/v1/packing-lists/{packing.id}/download-pdf/")
        self.assertEqual(response.status_code, 409, response.content)
        response = self.client.post(f"/api/v1/packing-lists/{packing.id}/cancel/")
        self.assertEqual(response.status_code, 200, response.content)
        response = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/create-packing-list/",
            {"number": "PL-REPACK-2", "issue_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)

    def test_shipped_note_only_accepts_logistics_invoice_fields(self):
        note = self.make_note("DDT-LOGISTICS", 2)
        self.finalize_packing(note)
        ship_delivery_note(note, self.user)
        response = self.client.patch(
            f"/api/v1/delivery-notes/{note.id}/",
            {"logistics_fee": "12.50", "logistics_currency": "EUR", "logistics_invoice_number": "LF-1"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        response = self.client.patch(
            f"/api/v1/delivery-notes/{note.id}/", {"carrier": "Other"}, content_type="application/json"
        )
        self.assertEqual(response.status_code, 400, response.content)

    def test_ddt_delete_is_blocked_and_cancel_preserves_record(self):
        note = self.make_note("DDT-CANCEL", 2)
        response = self.client.delete(f"/api/v1/delivery-notes/{note.id}/")
        self.assertEqual(response.status_code, 405, response.content)
        response = self.client.post(f"/api/v1/delivery-notes/{note.id}/cancel/")
        self.assertEqual(response.status_code, 200, response.content)
        note.refresh_from_db()
        self.assertEqual(note.status, DeliveryNote.Status.CANCELLED)

    def test_tracking_proof_logistics_invoice_and_payment_request_are_linked(self):
        note = self.make_note("DDT-CLOSED-LOOP", 2)
        self.finalize_packing(note)
        ship_delivery_note(note, self.user)
        tracked = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/tracking-events/",
            {
                "status": "delivered", "event_at": timezone.now().isoformat(),
                "location": "Milano", "description": "Signed by customer",
            },
            content_type="application/json",
        )
        self.assertEqual(tracked.status_code, 201, tracked.content)
        proof = self.client.post(
            f"/api/v1/delivery-notes/{note.id}/proofs/",
            {"document": SimpleUploadedFile("pod.pdf", b"proof-bytes", content_type="application/pdf")},
        )
        self.assertEqual(proof.status_code, 201, proof.content)
        self.assertEqual(DeliveryProof.objects.get(delivery_note=note).checksum_sha256.__len__(), 64)

        charge = self.client.post(
            "/api/v1/logistics-charges/",
            {
                "number": "LOG-DDT-CLOSED-LOOP", "delivery_note": note.pk,
                "carrier": self.carrier.pk, "charge_date": str(date.today()),
                "amount": "100.00", "currency": "EUR", "exchange_rate_to_eur": "1",
                "allocation_method": "quantity",
            },
            content_type="application/json",
        )
        self.assertEqual(charge.status_code, 201, charge.content)
        charge_id = charge.json()["id"]
        confirmed = self.client.post(f"/api/v1/logistics-charges/{charge_id}/confirm/")
        self.assertEqual(confirmed.status_code, 200, confirmed.content)
        self.assertEqual(ExpenseAllocation.objects.get(logistics_charge_id=charge_id).amount, Decimal("100.00"))
        matched = self.client.post(
            f"/api/v1/logistics-charges/{charge_id}/match-invoice/",
            {"invoice_number": "CARRIER-INV-1", "invoice_date": str(date.today())},
            content_type="application/json",
        )
        self.assertEqual(matched.status_code, 201, matched.content)
        supplier_invoice = SupplierInvoice.objects.get(logistics_charge_id=charge_id)
        approved = self.client.post(f"/api/v1/supplier-invoices/{supplier_invoice.pk}/approve/")
        self.assertEqual(approved.status_code, 200, approved.content)
        payment = self.client.post(f"/api/v1/logistics-charges/{charge_id}/create-payment-request/")
        self.assertEqual(payment.status_code, 201, payment.content)
        self.assertEqual(PaymentRequest.objects.get(pk=payment.json()["id"]).supplier_invoice, supplier_invoice)


    def test_multiple_logistics_charges_can_share_one_supplier_invoice(self):
        charge_ids = []
        for index, amount in enumerate([Decimal("10"), Decimal("20")], start=1):
            note = self.make_note(f"DDT-CONSOLIDATED-{index}", 1)
            self.finalize_packing(note)
            ship_delivery_note(note, self.user)
            created = self.client.post("/api/v1/logistics-charges/", {
                "number": f"LOG-CONSOLIDATED-{index}", "delivery_note": note.pk,
                "carrier": self.carrier.pk, "charge_date": str(date.today()),
                "amount": str(amount), "currency": "EUR", "exchange_rate_to_eur": "1",
                "allocation_method": "quantity",
            }, content_type="application/json")
            self.assertEqual(created.status_code, 201, created.content)
            charge_id = created.json()["id"]
            self.assertEqual(self.client.post(f"/api/v1/logistics-charges/{charge_id}/confirm/").status_code, 200)
            matched = self.client.post(
                f"/api/v1/logistics-charges/{charge_id}/match-invoice/",
                {"invoice_number": "CARRIER-CONSOLIDATED", "invoice_date": str(date.today())},
                content_type="application/json",
            )
            self.assertIn(matched.status_code, [200, 201], matched.content)
            charge_ids.append(charge_id)
        invoice = SupplierInvoice.objects.get(number="CARRIER-CONSOLIDATED")
        self.assertEqual(invoice.logistics_charges.count(), 2)
        self.assertEqual(invoice.net_amount, Decimal("30"))
        self.assertEqual(invoice.total_amount, Decimal("30"))
