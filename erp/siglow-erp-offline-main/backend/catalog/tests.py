import os
import sqlite3
import tempfile
from datetime import date, timedelta
from contextlib import closing
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import (
    Customer, CustomerCategory, LabelTemplate, PriceList, PriceListItem, Product,
    ProductAlias, ProductImageMatchBatch, Supplier, TaxRate, UnitOfMeasure,
)
from .quantity import product_allows_fractional_quantity, validate_product_quantity
from .serializers import ProductSerializer


class ProductLabelPrintTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("label-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.product = Product.objects.create(
            sku="LABEL-001", ean="8050000000001", name_zh="标签测试商品",
            base_uom="PCS", units_per_case=12,
        )

    def test_print_labels_returns_pdf_with_selected_product(self):
        result = self.client.post(
            "/api/v1/products/print-labels/",
            {"ids": [self.product.pk], "columns": 2, "rows": 5, "copies": 2}, format="json",
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result["Content-Type"], "application/pdf")
        self.assertTrue(result.content.startswith(b"%PDF"))


class QuantityPrecisionPolicyTests(APITestCase):
    def setUp(self):
        self.piece = Product.objects.create(sku="QTY-PCS", name_zh="整数商品", base_uom="PCS")
        self.weight = Product.objects.create(sku="QTY-KG", name_zh="称重商品", base_uom="KG")

    def test_piece_quantity_rejects_fraction_and_accepts_integer(self):
        self.assertFalse(product_allows_fractional_quantity(self.piece))
        self.assertIn("quantity", validate_product_quantity(self.piece, Decimal("1.500")))
        self.assertIsNone(validate_product_quantity(self.piece, Decimal("2.000")))

    def test_weight_quantity_accepts_fraction(self):
        self.assertTrue(product_allows_fractional_quantity(self.weight))
        self.assertIsNone(validate_product_quantity(self.weight, Decimal("1.500")))

    def test_product_api_exposes_quantity_precision_capability(self):
        self.assertFalse(ProductSerializer(self.piece).data["quantity_allows_decimals"])
        self.assertTrue(ProductSerializer(self.weight).data["quantity_allows_decimals"])


class ProductInventoryVisibilityTests(APITestCase):
    def setUp(self):
        from inventory.models import InventoryHold, InventoryHoldLine, InventoryLocation, InventoryReservation, StockMovement
        from sales.models import SalesOrder, SalesOrderLine

        self.user = get_user_model().objects.create_superuser(
            username="inventory-visibility-admin", password="test-password"
        )
        self.client.force_authenticate(self.user)
        self.product = Product.objects.create(
            sku="INVENTORY-VISIBILITY-1", name_zh="Inventory visibility product", active=True
        )
        supplier = InventoryLocation.objects.create(
            code="TEST-SUPPLIER", name="Test supplier", kind=InventoryLocation.Kind.SUPPLIER
        )
        main = InventoryLocation.objects.create(
            code="MAIN", name="Main warehouse", kind=InventoryLocation.Kind.INTERNAL
        )
        quarantine = InventoryLocation.objects.create(
            code="TEST-QUARANTINE", name="Test quarantine", kind=InventoryLocation.Kind.QUARANTINE
        )
        StockMovement.objects.create(
            product=self.product,
            source_location=supplier,
            destination_location=main,
            quantity=Decimal("10"),
            movement_type=StockMovement.MovementType.RECEIPT,
            movement_date=timezone.now(),
            reference="TEST-RECEIPT-1",
            created_by=self.user,
        )
        freeze_movement = StockMovement.objects.create(
            product=self.product,
            source_location=main,
            destination_location=quarantine,
            quantity=Decimal("4"),
            movement_type=StockMovement.MovementType.TRANSFER,
            movement_date=timezone.now(),
            reference="TEST-HOLD-1",
            created_by=self.user,
        )
        customer = Customer.objects.create(code="C-INVENTORY", name="Inventory customer")
        order = SalesOrder.objects.create(
            number="SO-INVENTORY-1",
            customer=customer,
            order_date=timezone.localdate(),
            status=SalesOrder.Status.CONFIRMED,
            created_by=self.user,
        )
        order_line = SalesOrderLine.objects.create(
            order=order,
            product=self.product,
            quantity=Decimal("3"),
            unit_price=Decimal("1"),
        )
        InventoryReservation.objects.create(
            order_line=order_line,
            location=main,
            quantity=Decimal("3"),
            status=InventoryReservation.Status.ACTIVE,
        )
        hold = InventoryHold.objects.create(
            number="IH-INVENTORY-1",
            source_location=main,
            quarantine_location=quarantine,
            status=InventoryHold.Status.PARTIALLY_RELEASED,
            reason_code=InventoryHold.ReasonCode.QUALITY,
            reason="Test hold",
            severity=InventoryHold.Severity.MEDIUM,
            created_by=self.user,
        )
        InventoryHoldLine.objects.create(
            hold=hold,
            product=self.product,
            quantity=Decimal("4"),
            released_quantity=Decimal("1"),
            freeze_movement=freeze_movement,
        )

    def test_purchase_history_returns_each_received_cost_layer_in_descending_time(self):
        from purchasing.models import InboundShipment, InboundShipmentLine, InventoryValuationLayer, PurchaseOrder, PurchaseOrderLine

        supplier = Supplier.objects.create(code="HISTORY-SUP", name="History supplier")
        order = PurchaseOrder.objects.create(number="PO-HISTORY-1", supplier=supplier, order_date=date.today())
        po_line = PurchaseOrderLine.objects.create(order=order, product=self.product, quantity=Decimal("10"), unit_price=Decimal("2.5"))
        shipment = InboundShipment.objects.create(reference="IN-HISTORY-1")
        shipment_line = InboundShipmentLine.objects.create(shipment=shipment, product=self.product, purchase_order_line=po_line, quantity=Decimal("10"))
        InventoryValuationLayer.objects.create(
            product=self.product, shipment_line=shipment_line, quantity=Decimal("10"),
            base_unit_cost_eur=Decimal("2.5"), landed_unit_cost_eur=Decimal("0.4"),
            total_unit_cost_eur=Decimal("2.9"), cost_status="landed", posted_at=timezone.now(),
        )

        response = self.client.get(f"/api/v1/products/{self.product.pk}/purchase-history/")

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["shipment"], shipment.reference)
        self.assertEqual(response.data[0]["purchase_order"], order.number)
        self.assertEqual(Decimal(response.data[0]["total_unit_cost_eur"]), Decimal("2.9"))

    def test_product_list_exposes_main_frozen_reserved_and_available_quantities(self):
        response = self.client.get("/api/v1/products/", {"search": self.product.sku})

        self.assertEqual(response.status_code, 200, response.data)
        item = response.data["results"][0]
        self.assertEqual(Decimal(item["stock_quantity"]), Decimal("6"))
        self.assertEqual(Decimal(item["frozen_quantity"]), Decimal("3"))
        self.assertEqual(Decimal(item["reserved_quantity"]), Decimal("3"))
        self.assertEqual(Decimal(item["available_quantity"]), Decimal("3"))


class ProductLastReceiptVisibilityTests(APITestCase):
    def setUp(self):
        from purchasing.models import InboundReceipt, InboundReceiptLine, InboundShipment, InboundShipmentLine

        self.user = get_user_model().objects.create_superuser(
            username="last-receipt-admin", password="test-password"
        )
        self.client.force_authenticate(self.user)
        self.product = Product.objects.create(
            sku="LAST-RECEIPT-1", name_zh="Last receipt product", active=True
        )
        self.product_without_receipt = Product.objects.create(
            sku="LAST-RECEIPT-NONE", name_zh="No receipt product", active=True
        )
        shipment = InboundShipment.objects.create(reference="LAST-RECEIPT-SHIPMENT")
        line_one = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=Decimal("200")
        )
        line_two = InboundShipmentLine.objects.create(
            shipment=shipment, product=self.product, quantity=Decimal("100")
        )
        older_receipt = InboundReceipt.objects.create(
            shipment=shipment, receipt_date=date(2026, 10, 8), received_by=self.user
        )
        InboundReceiptLine.objects.create(
            receipt=older_receipt,
            shipment_line=line_one,
            received_quantity=Decimal("99"),
        )
        latest_receipt = InboundReceipt.objects.create(
            shipment=shipment, receipt_date=date(2026, 10, 9), received_by=self.user
        )
        InboundReceiptLine.objects.create(
            receipt=latest_receipt,
            shipment_line=line_one,
            received_quantity=Decimal("5"),
            damaged_quantity=Decimal("1"),
            shortage_quantity=Decimal("100"),
        )
        InboundReceiptLine.objects.create(
            receipt=latest_receipt,
            shipment_line=line_two,
            received_quantity=Decimal("2"),
            damaged_quantity=Decimal("3"),
            shortage_quantity=Decimal("50"),
        )

    def test_product_list_uses_latest_receipt_and_sums_arrived_quantities(self):
        response = self.client.get("/api/v1/products/", {"search": self.product.sku})

        self.assertEqual(response.status_code, 200, response.data)
        item = response.data["results"][0]
        self.assertEqual(Decimal(item["last_receipt_quantity"]), Decimal("11"))
        self.assertEqual(item["last_receipt_date"], "2026-10-09")

    def test_product_without_receipt_returns_null_values(self):
        response = self.client.get(
            "/api/v1/products/", {"search": self.product_without_receipt.sku}
        )

        self.assertEqual(response.status_code, 200, response.data)
        item = response.data["results"][0]
        self.assertIsNone(item["last_receipt_quantity"])
        self.assertIsNone(item["last_receipt_date"])


class PriceListResolutionTests(APITestCase):
    def setUp(self):
        user = get_user_model().objects.create_superuser(username="pricing-admin", password="test-password")
        self.client.force_authenticate(user)
        self.product = Product.objects.create(
            sku="PRICE-1", name_zh="Pricing product", retail_price="12.50", discount_type_code=1
        )
        self.price_list = PriceList.objects.create(code="PL-1", name="Customer prices", currency="EUR")
        PriceListItem.objects.create(price_list=self.price_list, product=self.product, minimum_quantity=10, unit_price="9.90")
        self.customer = Customer.objects.create(code="C-PRICE", name="Pricing customer", default_price_list=self.price_list)

    def resolve(self):
        return self.client.get("/api/v1/price-lists/resolve/", {"customer": self.customer.id, "product": self.product.id, "quantity": 10})

    def test_resolve_uses_valid_customer_price_rule(self):
        response = self.resolve()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["unit_price"], "9.9000")
        self.assertEqual(response.data["price_source"], "price_list")

    def test_resolve_applies_versioned_commission_policy_and_exposes_snapshot_trace(self):
        from sales.models import CommissionPolicy

        today = timezone.localdate()
        CommissionPolicy.objects.create(
            code="COMM-BASE", version=1, name="Base policy", effective_from=today,
            commission_rate="3", priority=1,
        )
        specific = CommissionPolicy.objects.create(
            code="COMM-CUSTOMER", version=2, name="Customer policy", customer=self.customer,
            product=self.product, effective_from=today, commission_rate="6.5", priority=2,
        )

        response = self.resolve()

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["commission_rate"], "6.50")
        self.assertEqual(response.data["trace"]["commission_policy"], "COMM-CUSTOMER/V2")
        self.assertEqual(response.data["trace"]["commission_policy_id"], specific.pk)

    def test_resolve_ignores_price_list_outside_validity_period(self):
        self.price_list.valid_from = timezone.localdate() + timedelta(days=1)
        self.price_list.save(update_fields=["valid_from"])
        response = self.resolve()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["unit_price"], "12.5000")
        self.assertEqual(response.data["price_source"], "sales_price")

    def test_resolve_uses_lowest_active_promotion_and_reports_overlap(self):
        from sales.models import Promotion, PromotionItem

        today = timezone.localdate()
        first = Promotion.objects.create(
            code="PROMO-LOW", name="Lowest price", start_date=today - timedelta(days=1),
            end_date=today + timedelta(days=1), status=Promotion.Status.ACTIVE,
            default_discount_percent="10", commission_rate="3", priority=1,
        )
        PromotionItem.objects.create(
            promotion=first, product=self.product, promotional_price="8.50", commission_rate="4.5"
        )
        second = Promotion.objects.create(
            code="PROMO-HIGH", name="Higher price", start_date=today - timedelta(days=1),
            end_date=today + timedelta(days=1), status=Promotion.Status.ACTIVE,
            default_discount_percent="20", commission_rate="2", priority=9,
        )
        PromotionItem.objects.create(promotion=second, product=self.product, promotional_price="9.00")

        response = self.resolve()

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["unit_price"], "8.5000")
        self.assertEqual(response.data["price_source"], "promotion")
        self.assertEqual(response.data["promotion_code"], "PROMO-LOW")
        self.assertEqual(response.data["commission_rate"], "4.50")
        self.assertEqual(response.data["overlap_count"], 2)

    def test_no_discount_product_ignores_promotion(self):
        from sales.models import Promotion

        self.product.discount_type_code = 0
        self.product.save(update_fields=["discount_type_code"])
        today = timezone.localdate()
        Promotion.objects.create(
            code="PROMO-BLOCKED", name="Blocked", start_date=today, end_date=today,
            status=Promotion.Status.ACTIVE, default_discount_percent="90",
        )

        response = self.resolve()

        self.assertEqual(response.data["price_source"], "price_list")
        self.assertEqual(response.data["unit_price"], "9.9000")


    def test_customer_category_price_list_is_used_when_customer_has_no_override(self):
        category_list = PriceList.objects.create(code="PL-CATEGORY", name="Category prices", currency="EUR")
        PriceListItem.objects.create(
            price_list=category_list, product=self.product, minimum_quantity=1, unit_price="8.80"
        )
        category = CustomerCategory.objects.create(
            code="WHOLESALE", name="Wholesale", default_price_list=category_list
        )
        self.customer.default_price_list = None
        self.customer.category = category
        self.customer.save(update_fields=["default_price_list", "category"])

        response = self.resolve()

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["unit_price"], "8.8000")
        self.assertEqual(response.data["trace"]["price_list_source"], "customer_category")


class CommercialMasterDataTests(APITestCase):
    def setUp(self):
        user = get_user_model().objects.create_superuser(username="master-admin", password="test-password")
        self.client.force_authenticate(user)

    def test_product_tax_rate_selection_updates_legacy_snapshot_fields(self):
        tax_rate = TaxRate.objects.get(code="IVA10")

        response = self.client.post(
            "/api/v1/products/",
            {"sku": "VAT-10", "name_zh": "VAT product", "tax_rate": tax_rate.id},
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["vat_rate"], "10.00")
        self.assertEqual(response.data["tax_type_name"], "IVA10")

    def test_customer_returns_category_and_effective_price_list(self):
        price_list = PriceList.objects.create(code="SEGMENT", name="Segment price")
        category = CustomerCategory.objects.get(code="GROSSISTI")
        category.default_price_list = price_list
        category.save(update_fields=["default_price_list", "updated_at"])
        customer = Customer.objects.create(code="C-SEG", name="Segmented", category=category)

        response = self.client.get(f"/api/v1/customers/{customer.id}/")

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["category_name"], "Grossisti")
        self.assertEqual(response.data["effective_price_list"]["code"], "SEGMENT")


class ProductActiveFilterTests(APITestCase):
    def setUp(self):
        user = get_user_model().objects.create_superuser(
            username="catalog-admin", password="test-password"
        )
        self.client.force_authenticate(user)
        Product.objects.create(sku="ACTIVE-1", name_zh="Active product", active=True)
        Product.objects.create(sku="INACTIVE-1", name_zh="Inactive product", active=False)

    def test_products_default_to_active(self):
        response = self.client.get("/api/v1/products/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["sku"], "ACTIVE-1")

    def test_products_can_filter_inactive(self):
        response = self.client.get("/api/v1/products/", {"active": "false"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["sku"], "INACTIVE-1")

    def test_products_can_include_all_statuses(self):
        response = self.client.get("/api/v1/products/", {"active": "all"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 2)

    def test_product_api_creates_manual_product_and_protects_source_fields(self):
        response = self.client.post("/api/v1/products/", {
            "sku": "MANUAL-NEW-1",
            "name_zh": "Manual product",
            "source_system": "panda",
            "source_id": "forged-source-id",
            "stock_source_updated_at": "2026-10-09T10:00:00Z",
            "purchase_price": "1.2500",
            "retail_price": "2.5000",
            "units_per_case": 12,
        }, format="json")

        self.assertEqual(response.status_code, 201, response.data)
        product = Product.objects.get(sku="MANUAL-NEW-1")
        self.assertEqual(product.source_system, "manual")
        self.assertEqual(product.source_id, "")
        self.assertEqual(product.source_reference, "MANUAL-NEW-1")
        self.assertIsNone(product.stock_source_updated_at)

    def test_product_api_rejects_duplicate_sku(self):
        response = self.client.post("/api/v1/products/", {
            "sku": "ACTIVE-1",
            "name_zh": "Duplicate product",
        }, format="json")

        self.assertEqual(response.status_code, 400)


class ProductCommercialFieldTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("product-field-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.unit = UnitOfMeasure.objects.create(
            code="INNER", name_zh="中包", kind=UnitOfMeasure.Kind.INNER_PACK, base_multiplier=Decimal("6")
        )
        self.tax = TaxRate.objects.get(code="IVA10")

    def test_units_endpoint_and_complete_product_fields(self):
        units = self.client.get("/api/v1/units-of-measure/")
        self.assertEqual(units.status_code, 200, units.data)
        self.assertTrue(any(item["code"] == "INNER" for item in units.data["results"]))

        created = self.client.post("/api/v1/products/", {
            "sku": "COMPLETE-1",
            "source_reference": "ART-COMPLETE-1",
            "ean": "8050000099991",
            "name_zh": "完整商品",
            "purchase_price": "1.1000",
            "fob_price": "0.9000",
            "commission_rate": "5.50",
            "tax_rate": self.tax.pk,
            "sales_uom": self.unit.pk,
            "package_quantity": "6",
            "units_per_case": 24,
            "source_min_stock": "10",
            "source_max_stock": "100",
            "weight_kg": "0.2500",
            "gross_weight_kg": "6.5000",
            "net_weight_kg": "6.0000",
            "length_cm": "40",
            "width_cm": "30",
            "height_cm": "20",
            "volume_cbm": "0.024000",
            "remark": "field acceptance",
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["fob_price"], "0.9000")
        self.assertEqual(created.data["gross_weight_kg"], "6.5000")
        self.assertEqual(created.data["net_weight_kg"], "6.0000")
        self.assertEqual(created.data["sales_uom_code"], "INNER")
        self.assertEqual(created.data["vat_rate"], "10.00")

    def test_product_business_validation_rejects_invalid_ranges_and_duplicate_ean(self):
        Product.objects.create(sku="EAN-OWNER", ean="8050000011111", name_zh="已有条码")
        invalid = self.client.post("/api/v1/products/", {
            "sku": "INVALID-1",
            "ean": "8050000011111",
            "name_zh": "错误商品",
            "commission_rate": "101",
            "fob_price": "-1",
            "source_min_stock": "100",
            "source_max_stock": "10",
        }, format="json")
        self.assertEqual(invalid.status_code, 400, invalid.data)
        self.assertIn("ean", invalid.data)
        self.assertIn("commission_rate", invalid.data)
        self.assertIn("fob_price", invalid.data)
        self.assertIn("source_max_stock", invalid.data)

    def test_tax_master_can_be_changed_without_serializer_key_error(self):
        product = Product.objects.create(sku="TAX-UPDATE", name_zh="税率更新")
        updated = self.client.patch(
            f"/api/v1/products/{product.pk}/", {"tax_rate": self.tax.pk}, format="json"
        )
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(updated.data["vat_rate"], "10.00")
        self.assertEqual(updated.data["tax_type_name"], "IVA10")


class ProductImageTests(APITestCase):
    def setUp(self):
        user = get_user_model().objects.create_superuser(
            username="image-admin", password="test-password"
        )
        self.client.force_authenticate(user)
        self.temp_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_directory.cleanup)
        root = Path(self.temp_directory.name)
        self.media_settings = override_settings(MEDIA_ROOT=root / "media")
        self.media_settings.enable()
        self.addCleanup(self.media_settings.disable)
        self.database = root / "product-hub.sqlite"
        self.italian_image = root / "product-it.png"
        self.chinese_image = root / "product-zh.png"
        self.unsupported_file = root / "product.txt"
        self.italian_image.write_bytes(b"italian-image")
        self.chinese_image.write_bytes(b"chinese-image")
        self.unsupported_file.write_text("not-an-image", encoding="utf-8")
        with closing(sqlite3.connect(self.database)) as connection:
            connection.execute(
                """
                CREATE TABLE assets (
                    id INTEGER PRIMARY KEY,
                    panda_id TEXT NOT NULL,
                    source_path TEXT NOT NULL,
                    filename TEXT,
                    extension TEXT,
                    source_language TEXT,
                    is_latest INTEGER NOT NULL
                )
                """
            )
            connection.executemany(
                "INSERT INTO assets VALUES (?,?,?,?,?,?,?)",
                [
                    (1, "panda-image-1", str(self.italian_image), "product-it.png", ".png", "it", 1),
                    (2, "panda-image-1", str(self.chinese_image), "product-zh.png", ".png", "zh", 1),
                    (3, "panda-image-unsafe", str(self.unsupported_file), "product.txt", ".txt", "zh", 1),
                ],
            )
            connection.commit()
        self.environment = patch.dict(os.environ, {"PRODUCT_HUB_DB": str(self.database)})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.product = Product.objects.create(
            sku="IMAGE-1",
            name_zh="Image product",
            source_system="panda",
            source_id="panda-image-1",
            active=True,
        )

    def test_image_uses_panda_id_and_language_priority(self):
        listing = self.client.get("/api/v1/products/", {"search": "IMAGE-1"})
        image_url = listing.data["results"][0]["image_url"]

        response = self.client.get(image_url)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertEqual(response["X-Product-Image-Asset"], "2")
        self.assertEqual(b"".join(response.streaming_content), b"chinese-image")

    def test_image_uses_local_cache_when_source_is_unavailable(self):
        from catalog.product_images import product_image_record

        image = product_image_record(self.product.source_id)
        image["cache_path"].parent.mkdir(parents=True, exist_ok=True)
        image["cache_path"].write_bytes(b"cached-chinese-image")
        self.chinese_image.unlink()
        with closing(sqlite3.connect(self.database)) as connection:
            connection.execute("UPDATE assets SET id=22 WHERE id=2")
            connection.commit()

        response = self.client.get(f"/api/v1/products/{self.product.pk}/image/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertEqual(response["X-Product-Image-Asset"], "22")
        self.assertEqual(b"".join(response.streaming_content), b"cached-chinese-image")

    def test_cached_image_is_served_when_product_hub_database_is_unavailable(self):
        from catalog.product_images import product_image_cache_path

        cached = product_image_cache_path(self.product.source_id, ".png")
        cached.parent.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(b"orphaned-cache-image")
        with patch.dict(os.environ, {"PRODUCT_HUB_DB": str(self.database.with_name("missing.sqlite"))}):
            response = self.client.get(f"/api/v1/products/{self.product.pk}/image/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertTrue(response["X-Product-Image-Asset"].startswith("cache:"))
        self.assertEqual(b"".join(response.streaming_content), b"orphaned-cache-image")

    def test_missing_image_returns_404(self):
        product = Product.objects.create(
            sku="IMAGE-MISSING",
            name_zh="Missing image",
            source_system="panda",
            source_id="panda-image-missing",
            active=True,
        )

        response = self.client.get(f"/api/v1/products/{product.pk}/image/")

        self.assertEqual(response.status_code, 404)

    def test_missing_image_is_not_advertised_by_product_serializer(self):
        product = Product.objects.create(
            sku="IMAGE-MISSING-LIST",
            name_zh="Missing list image",
            source_system="panda",
            source_id="panda-image-missing-list",
            active=True,
        )

        listing = self.client.get("/api/v1/products/", {"search": product.sku})

        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.data["results"][0]["image_url"], "")

    def test_unsupported_image_type_is_rejected(self):
        product = Product.objects.create(
            sku="IMAGE-UNSAFE",
            name_zh="Unsafe image",
            source_system="panda",
            source_id="panda-image-unsafe",
            active=True,
        )

        response = self.client.get(f"/api/v1/products/{product.pk}/image/")

        self.assertEqual(response.status_code, 415)

    def test_manual_image_upload_is_returned_by_protected_image_endpoint(self):
        product = Product.objects.create(
            sku="MANUAL-IMAGE-1",
            name_zh="Manual image product",
            source_system="manual",
            active=True,
        )
        content = b"\x89PNG\r\n\x1a\nmanual-image-content"

        updated = self.client.patch(
            f"/api/v1/products/{product.pk}/",
            {"uploaded_image": SimpleUploadedFile("manual.png", content, content_type="image/png")},
            format="multipart",
        )

        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertNotIn("uploaded_image", updated.data)
        self.assertIn(f"/api/v1/products/{product.pk}/image/", updated.data["image_url"])
        image = self.client.get(updated.data["image_url"])
        self.assertEqual(image.status_code, 200)
        self.assertEqual(image["Content-Type"], "image/png")
        self.assertEqual(image["X-Product-Image-Asset"], "uploaded")
        self.assertEqual(b"".join(image.streaming_content), content)

    def test_manual_image_upload_rejects_fake_image_content(self):
        product = Product.objects.create(
            sku="MANUAL-IMAGE-BAD",
            name_zh="Bad manual image",
            source_system="manual",
            active=True,
        )

        response = self.client.patch(
            f"/api/v1/products/{product.pk}/",
            {"uploaded_image": SimpleUploadedFile("fake.png", b"not-a-png", content_type="image/png")},
            format="multipart",
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("uploaded_image", response.data)


class LabelTemplateAndImageMatchTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("catalog-tool-admin", password="test-password")
        self.client.force_authenticate(self.user)
        self.product = Product.objects.create(sku="NEW-001", name_zh="Matched product", retail_price="9.99")

    def test_label_template_can_drive_pdf_layout(self):
        template_response = self.client.post("/api/v1/label-templates/", {
            "name": "Retail shelf", "columns": 3, "rows": 6, "copies": 2,
            "show_qr": True, "show_barcode": True, "show_ean": True,
            "show_uom": True, "show_price": True, "price_field": "retail_price", "active": True,
        }, format="json")
        self.assertEqual(template_response.status_code, 201, template_response.data)
        template = LabelTemplate.objects.get()
        result = self.client.post("/api/v1/products/print-labels/", {
            "ids": [self.product.pk], "template_id": template.pk,
        }, format="json")
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.content.startswith(b"%PDF"))

    def test_old_sku_alias_matches_and_applies_uploaded_image(self):
        ProductAlias.objects.create(product=self.product, alias_type="previous_sku", value="OLD-001")
        image = SimpleUploadedFile(
            "OLD-001_main.png", b"\x89PNG\r\n\x1a\nmatched-image-content", content_type="image/png"
        )
        created = self.client.post("/api/v1/product-image-match-batches/", {
            "name": "Legacy image batch", "files": [image],
        }, format="multipart")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["items"][0]["status"], "matched")
        batch = ProductImageMatchBatch.objects.get()

        applied = self.client.post(f"/api/v1/product-image-match-batches/{batch.pk}/apply/")
        self.assertEqual(applied.status_code, 200, applied.data)
        self.assertEqual(applied.data["applied"], 1)
        self.product.refresh_from_db()
        self.assertTrue(bool(self.product.uploaded_image))

    def test_applied_image_batch_can_be_reverted_without_overwriting_later_changes(self):
        previous = SimpleUploadedFile(
            "previous.png", b"\x89PNG\r\n\x1a\nprevious-image-content", content_type="image/png"
        )
        self.product.uploaded_image = previous
        self.product.save(update_fields=["uploaded_image", "updated_at"])
        previous_name = self.product.uploaded_image.name
        ProductAlias.objects.create(product=self.product, alias_type="previous_sku", value="OLD-001")
        image = SimpleUploadedFile(
            "OLD-001_main.png", b"\x89PNG\r\n\x1a\nmatched-image-content", content_type="image/png"
        )
        created = self.client.post("/api/v1/product-image-match-batches/", {
            "name": "Reversible image batch", "files": [image],
        }, format="multipart")
        batch = ProductImageMatchBatch.objects.get(pk=created.data["id"])
        applied = self.client.post(f"/api/v1/product-image-match-batches/{batch.pk}/apply/")
        self.assertEqual(applied.status_code, 200, applied.data)
        self.product.refresh_from_db()
        self.assertNotEqual(self.product.uploaded_image.name, previous_name)

        reverted = self.client.post(f"/api/v1/product-image-match-batches/{batch.pk}/revert/")
        self.assertEqual(reverted.status_code, 200, reverted.data)
        self.assertEqual(reverted.data["reverted"], 1)
        self.product.refresh_from_db()
        batch.refresh_from_db()
        self.assertEqual(self.product.uploaded_image.name, previous_name)
        self.assertEqual(batch.status, ProductImageMatchBatch.Status.REVERTED)

        second_revert = self.client.post(f"/api/v1/product-image-match-batches/{batch.pk}/revert/")
        self.assertEqual(second_revert.status_code, 409)
