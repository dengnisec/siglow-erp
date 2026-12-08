import hashlib
import os
import sqlite3
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APITestCase
from openpyxl import Workbook
from catalog.models import Customer, CustomerCategory, Product, Supplier
from inventory.models import InventoryLocation, SafetyStockRule, StockMovement
from inventory.services import quantity_at
from sales.models import SalesOrder
from .models import ConnectorConfig, FieldMappingProfile, ImportedTradeDocument, SourceRecord, SourceSnapshot
from .services import enrich_panda_product_master, promote_archive_inbound


def workbook_file(rows, include_vat=False):
    workbook = Workbook()
    sheet = workbook.active
    headers = ["external_order_id", "customer_code", "customer_po", "order_date", "sku", "quantity", "unit_price"]
    if include_vat:
        headers.append("vat_rate")
    sheet.append(headers)
    for row in rows:
        sheet.append(row)
    output = BytesIO()
    workbook.save(output)
    return SimpleUploadedFile("orders.xlsx", output.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


class ExcelImportTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("importer", password="test-pass-123", is_superuser=True)
        self.client.force_authenticate(self.user)
        Customer.objects.create(code="C-1", name="客户", market="chinese")
        Product.objects.create(sku="P-1", name_zh="产品")

    def test_valid_workbook_can_convert_once(self):
        upload = self.client.post("/api/v1/imports/", {"source": "excel", "original_filename": "orders.xlsx", "file": workbook_file([["EXT-1", "C-1", "PO-1", "2026-10-09", "P-1", 2, 8.5]])}, format="multipart")
        self.assertEqual(upload.status_code, 201, upload.data)
        self.assertEqual(upload.data["status"], "ready")
        converted = self.client.post(f"/api/v1/imports/{upload.data['id']}/convert/")
        self.assertEqual(converted.status_code, 200, converted.data)
        self.assertTrue(SalesOrder.objects.filter(external_order_id="EXT-1").exists())
        repeated = self.client.post(f"/api/v1/imports/{upload.data['id']}/convert/")
        self.assertEqual(repeated.status_code, 400)

    def test_invalid_sku_stays_in_staging(self):
        upload = self.client.post("/api/v1/imports/", {"source": "excel", "original_filename": "bad.xlsx", "file": workbook_file([["EXT-2", "C-1", "", "2026-10-09", "MISSING", 1, 1]])}, format="multipart")
        self.assertEqual(upload.status_code, 201, upload.data)
        self.assertEqual(upload.data["status"], "validated")
        self.assertEqual(upload.data["error_rows"], 1)

    def test_explicit_vat_rate_is_preserved_when_converting_order(self):
        product = Product.objects.get(sku="P-1")
        product.vat_rate = Decimal("22")
        product.save(update_fields=["vat_rate"])
        upload = self.client.post(
            "/api/v1/imports/",
            {
                "source": "excel",
                "original_filename": "orders-with-vat.xlsx",
                "file": workbook_file(
                    [["EXT-VAT-1", "C-1", "PO-VAT-1", "2026-10-09", "P-1", 2, 8.5, 4]],
                    include_vat=True,
                ),
            },
            format="multipart",
        )
        self.assertEqual(upload.status_code, 201, upload.data)
        self.assertEqual(upload.data["status"], "ready")
        converted = self.client.post(f"/api/v1/imports/{upload.data['id']}/convert/")
        self.assertEqual(converted.status_code, 200, converted.data)
        order = SalesOrder.objects.get(external_order_id="EXT-VAT-1")
        self.assertEqual(order.lines.get().vat_rate, Decimal("4"))

    def test_missing_vat_rate_falls_back_to_product_master(self):
        product = Product.objects.get(sku="P-1")
        product.vat_rate = Decimal("10")
        product.save(update_fields=["vat_rate"])
        upload = self.client.post(
            "/api/v1/imports/",
            {
                "source": "excel",
                "original_filename": "orders-without-vat.xlsx",
                "file": workbook_file(
                    [["EXT-VAT-2", "C-1", "PO-VAT-2", "2026-10-09", "P-1", 1, 8.5]]
                ),
            },
            format="multipart",
        )
        self.assertEqual(upload.status_code, 201, upload.data)
        self.assertEqual(upload.data["status"], "ready")
        converted = self.client.post(f"/api/v1/imports/{upload.data['id']}/convert/")
        self.assertEqual(converted.status_code, 200, converted.data)
        order = SalesOrder.objects.get(external_order_id="EXT-VAT-2")
        self.assertEqual(order.lines.get().vat_rate, Decimal("10"))


def build_panda_database(path):
    connection = sqlite3.connect(path)
    connection.executescript("""
        CREATE TABLE Product (
            Id INTEGER PRIMARY KEY, IsEnable INTEGER, IsDeleted INTEGER, Barcode TEXT, Reference TEXT,
            Name TEXT, Description TEXT, FinalPurchasePrice REAL, RetailPrice REAL, CustomerPrice REAL,
            SellPrice3 REAL, SellPrice4 REAL, PurchaseDiscount REAL, IsNoStock INTEGER,
            CaseQuantity REAL, CategoryId INTEGER, SupplierId INTEGER, UpdateDateTime TEXT,
            AttachBarcodes TEXT, Remark TEXT, DiscountType INTEGER, TaxTypeId INTEGER,
            SalesUnit INTEGER, PackageQuantity REAL, CreateDateTime TEXT
        );
        CREATE TABLE ProductModel (Id INTEGER PRIMARY KEY, MinStock REAL, MaxStock REAL, SellPositionId INTEGER);
        CREATE TABLE ProductStock (
            Id INTEGER PRIMARY KEY, Quantity REAL, DepotQuantity REAL, DamagedQuantity REAL,
            AveragePurchasePrice REAL, LastPurchaseQuantity REAL, LastPurchaseDate TEXT, UpdateDateTime TEXT
        );
        CREATE TABLE ProductCategory (Id INTEGER PRIMARY KEY, Code TEXT, Name TEXT);
        CREATE TABLE Position (Id INTEGER PRIMARY KEY, Code TEXT);
        CREATE TABLE ProductTaxType (Id INTEGER PRIMARY KEY, Name TEXT, Rate REAL);
        CREATE TABLE ProductImage (
            Id INTEGER PRIMARY KEY, IsEnable INTEGER, IsDeleted INTEGER, Thumbnail TEXT, MainImage TEXT
        );
        CREATE TABLE Customer (
            Id INTEGER PRIMARY KEY, IsEnable INTEGER, IsDeleted INTEGER, Number TEXT, Code TEXT,
            BusinessName TEXT, Name TEXT, NIF TEXT, TaxCode TEXT, UniqueCode TEXT, PecMail TEXT,
            Email TEXT, Mobile TEXT, Tel TEXT, Address TEXT, City TEXT, Province TEXT, Country TEXT,
            PostCode TEXT, InvoiceCustomerId INTEGER, UpdateDateTime TEXT, Account TEXT, VerifyCode TEXT
        );
        CREATE TABLE InvoiceCustomer (
            Id INTEGER PRIMARY KEY, BusinessName TEXT, NIF TEXT, TaxCode TEXT, UniqueCode TEXT,
            PecMail TEXT, Address TEXT, City TEXT, Province TEXT, Country TEXT, PostCode TEXT
        );
        CREATE TABLE Supplier (
            Id INTEGER PRIMARY KEY, IsEnable INTEGER, IsDeleted INTEGER, Code TEXT, Name TEXT,
            BusinessName TEXT, NIF TEXT, CIF TEXT, Email TEXT, Mobile TEXT, Tel TEXT, Address TEXT,
            Country TEXT, UpdateDateTime TEXT, ImportTemplateGZip TEXT
        );
        INSERT INTO Product VALUES (1,1,0,'8050000000001','P-1','Lamp','LED lamp',2.5,5,4,3.5,3.2,0.68,1,12,1,1,'2026-10-09','8050000000001','note',0,1,0,6,'2026-01-02 03:04:05');
        INSERT INTO ProductModel VALUES (1,5,50,1);
        INSERT INTO ProductStock VALUES (1,-2,0,0.5,2.3,8,'2026-10-01','2026-10-09');
        INSERT INTO ProductCategory VALUES (1,'LIGHT','Lighting');
        INSERT INTO Position VALUES (1,'A-01');
        INSERT INTO ProductTaxType VALUES (1,'Iva22',0.22);
        INSERT INTO ProductImage VALUES (1,1,0,'thumb.webp','main.webp');
        INSERT INTO InvoiceCustomer VALUES (1,'Customer SRL','IT001','CF001','ABC1234','pec@example.test','Street 1','Milan','MI','IT','20100');
        INSERT INTO Customer VALUES (1,1,0,'C-1','1','Customer SRL','Customer','IT001','CF001','ABC1234','pec@example.test','mail@example.test','123','','Street 1','Milan','MI','IT','20100',1,'2026-10-09','secret-account','verify');
        INSERT INTO Supplier VALUES (1,1,0,'S-1','Factory','Factory Ltd','','','','','','','CN','2026-10-09','compressed-template');
    """)
    connection.commit()
    connection.close()


def build_archive(root):
    customs = root / "清关资料 DOCUMENTI PER SDOGANARE"
    customs.mkdir(parents=True)
    master = Workbook()
    sheet = master.active
    sheet.append(["柜号", "对应CI", "货物", "柜子金额", "海运费", "保险费", "出货时间", "ETD时间", "ETA时间", "清关情况", "免用箱时间", "总金额RMB", "付款日期", "金额euro", "备注"])
    sheet.append(["CONT-1", "CI-1", "灯具", 100, 10, 1, "2026-10-10", "2026-10-09", "2026-11-01", "", "", 111, "", "", ""])
    master.save(customs / "SIGLOW已出货柜子数据.xlsx")
    invoice_dir = customs / "20261009-CONT-1" / "Invoice & Packing List"
    invoice_dir.mkdir(parents=True)
    invoice = Workbook()
    ci = invoice.active
    ci.title = "CI"
    for _ in range(12):
        ci.append([])
    ci.append(["NO.", "Barcode", "Art No.", "DESCRIPTION OF PRODUCT", "QUANTITIES", "UNIT PRICE", "AMOUNT"])
    ci.append([1, "8050000000001", "P-1", "LED lamp", 20, 2.5, 50])
    pl = invoice.create_sheet("PL")
    for _ in range(12):
        pl.append([])
    pl.append(["NO.", "Barcode", "Art No.", "DESCRIPTION OF PRODUCT", "QUANTITIES PCS", "CARTONS", "GR.WT.(KGS)", "NET.WT.(KGS)", "CBM"])
    pl.append([1, "8050000000001", "P-1", "LED lamp", 20, 2, 12, 10, 0.1])
    invoice.save(invoice_dir / "CI-1.xlsx")


class SourceStagingTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("source-importer", password="test-pass-123", is_superuser=True)
        self.client.force_authenticate(self.user)

    def test_panda_preview_is_read_only_and_stage_does_not_create_business_records(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "panda.db"
            build_panda_database(database)
            before = hashlib.sha256(database.read_bytes()).hexdigest()
            with patch.dict(os.environ, {"PANDA_SQLITE_PATH": str(database)}):
                preview = self.client.post("/api/v1/imports/source-preview/", {"source": "panda"}, format="json")
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertTrue(preview.data["read_only"])
                staged = self.client.post("/api/v1/imports/source-stage/", {"source": "panda"}, format="json")
                self.assertEqual(staged.status_code, 201, staged.data)
            self.assertEqual(before, hashlib.sha256(database.read_bytes()).hexdigest())
            self.assertEqual(SourceSnapshot.objects.count(), 1)
            self.assertEqual(SourceRecord.objects.count(), 3)
            self.assertEqual(Product.objects.count(), 0)
            product_record = SourceRecord.objects.get(record_type="product_stock")
            self.assertIn("库存为负数", product_record.warnings[0])
            customer_record = SourceRecord.objects.get(record_type="customer")
            self.assertNotIn("Account", customer_record.raw_data)
            self.assertNotIn("VerifyCode", customer_record.raw_data)

    def test_archive_stages_date_anomaly_and_matches_existing_product(self):
        Product.objects.create(sku="P-1", ean="8050000000001", name_zh="LED lamp")
        with TemporaryDirectory() as directory:
            root = Path(directory)
            build_archive(root)
            with patch.dict(os.environ, {"SIGLOW_ARCHIVE_ROOT": str(root)}):
                preview = self.client.post("/api/v1/imports/source-preview/", {"source": "archive"}, format="json")
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertEqual(preview.data["shipment_rows"], 1)
                staged = self.client.post("/api/v1/imports/source-stage/", {"source": "archive"}, format="json")
                self.assertEqual(staged.status_code, 201, staged.data)
            shipment = SourceRecord.objects.get(record_type="inbound_shipment")
            self.assertIn("ETD 早于出货日期", shipment.warnings)
            self.assertIn("缺少清关状态", shipment.warnings)
            matched_lines = SourceRecord.objects.filter(
                record_type__in=["commercial_invoice_line", "packing_list_line"], match_status="matched"
            )
            self.assertEqual(matched_lines.count(), 2)

    def test_reconcile_links_archive_lines_to_panda_staging_without_domain_writes(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / "panda.db"
            archive = root / "archive"
            build_panda_database(database)
            build_archive(archive)
            with patch.dict(os.environ, {
                "PANDA_SQLITE_PATH": str(database),
                "SIGLOW_ARCHIVE_ROOT": str(archive),
            }):
                archive_stage = self.client.post(
                    "/api/v1/imports/source-stage/", {"source": "archive"}, format="json"
                )
                panda_stage = self.client.post(
                    "/api/v1/imports/source-stage/", {"source": "panda"}, format="json"
                )
                self.assertEqual(archive_stage.status_code, 201, archive_stage.data)
                self.assertEqual(panda_stage.status_code, 201, panda_stage.data)
                reconciled = self.client.post("/api/v1/imports/source-reconcile/", {
                    "archive_snapshot_id": archive_stage.data["id"],
                    "panda_snapshot_id": panda_stage.data["id"],
                }, format="json")
            self.assertEqual(reconciled.status_code, 200, reconciled.data)
            self.assertEqual(reconciled.data["matched_by_barcode"], 2)
            self.assertEqual(reconciled.data["matched_by_art_no"], 0)
            self.assertEqual(reconciled.data["matched_unique_panda_products"], 1)
            self.assertEqual(Product.objects.count(), 0)
            archive_lines = SourceRecord.objects.filter(
                snapshot_id=archive_stage.data["id"],
                record_type__in=["commercial_invoice_line", "packing_list_line"],
            )
            self.assertEqual(archive_lines.filter(match_status="matched").count(), 2)
            panda_product = SourceRecord.objects.get(
                snapshot_id=panda_stage.data["id"], record_type="product_stock"
            )
            self.assertEqual(panda_product.match_status, "matched")

    def test_panda_promotion_imports_negative_stock_and_is_idempotent(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "panda.db"
            build_panda_database(database)
            with patch.dict(os.environ, {"PANDA_SQLITE_PATH": str(database)}):
                staged = self.client.post(
                    "/api/v1/imports/source-stage/", {"source": "panda"}, format="json"
                )
            self.assertEqual(staged.status_code, 201, staged.data)
            preview = self.client.get("/api/v1/imports/panda-promotion-preview/")
            self.assertEqual(preview.status_code, 200, preview.data)
            self.assertEqual(preview.data["negative_stock"], 1)
            self.assertFalse(preview.data["already_promoted"])

            promoted = self.client.post(
                "/api/v1/imports/panda-promote/", {"snapshot_id": staged.data["id"]}, format="json"
            )
            self.assertEqual(promoted.status_code, 200, promoted.data)
            self.assertEqual(Product.objects.filter(source_system="panda").count(), 1)
            self.assertEqual(Customer.objects.filter(source_system="panda").count(), 1)
            self.assertEqual(Supplier.objects.filter(source_system="panda").count(), 1)
            product = Product.objects.get(source_system="panda", source_id="1")
            main = InventoryLocation.objects.get(code="MAIN")
            self.assertEqual(quantity_at(product.pk, main.pk), -2)
            self.assertEqual(product.source_reference, "P-1")
            self.assertEqual(product.source_units_per_case, 12)
            self.assertEqual(product.package_quantity, 6)
            self.assertEqual(product.purchase_price, Decimal("2.5"))
            self.assertEqual(product.average_purchase_price, Decimal("2.3"))
            self.assertEqual(product.last_purchase_quantity, Decimal("8"))
            self.assertEqual(product.last_purchase_date.isoformat(), "2026-10-01T00:00:00+00:00")
            self.assertEqual(product.damaged_quantity, Decimal("0.5"))
            self.assertEqual(product.stock_source_updated_at.isoformat(), "2026-10-09T00:00:00+00:00")
            self.assertEqual(product.purchase_discount, Decimal("0.68"))
            self.assertTrue(product.no_stock)
            self.assertEqual(product.sell_price_4, Decimal("3.2"))
            self.assertEqual(product.tax_type_name, "Iva22")
            self.assertEqual(product.image_thumbnail_name, "thumb.webp")
            self.assertEqual(product.source_created_at.isoformat(), "2026-01-02T03:04:05+00:00")
            self.assertFalse(product.safety_stock_pending)
            self.assertTrue(SafetyStockRule.objects.filter(product=product, location=main).exists())
            self.assertEqual(StockMovement.objects.filter(product=product).count(), 1)
            grid = self.client.get("/api/v1/products/?reference=P-1&page_size=10")
            self.assertEqual(grid.status_code, 200, grid.data)
            self.assertEqual(grid.data["count"], 1)
            self.assertEqual(grid.data["results"][0]["stock_quantity"], "-2.000")
            self.assertEqual(grid.data["results"][0]["average_purchase_price"], "2.3000")
            self.assertEqual(grid.data["results"][0]["damaged_quantity"], "0.500")
            self.assertTrue(grid.data["results"][0]["no_stock"])
            self.assertTrue(grid.data["results"][0]["no_discount"])
            after_preview = self.client.get("/api/v1/imports/panda-promotion-preview/")
            self.assertTrue(after_preview.data["already_promoted"])

            repeated = self.client.post(
                "/api/v1/imports/panda-promote/", {"snapshot_id": staged.data["id"]}, format="json"
            )
            self.assertEqual(repeated.status_code, 200, repeated.data)
            self.assertEqual(Product.objects.filter(source_system="panda").count(), 1)
            self.assertEqual(StockMovement.objects.filter(product=product).count(), 1)

    def test_panda_customer_category_mapping_blocks_ambiguous_promotion_and_is_audited(self):
        snapshot = SourceSnapshot.objects.create(
            source_type=SourceSnapshot.SourceType.PANDA,
            source_path="test",
            status=SourceSnapshot.Status.COMPLETE,
            created_by=self.user,
        )
        SourceRecord.objects.create(
            snapshot=snapshot,
            record_type="customer",
            external_key="panda:customer:1",
            row_number=1,
            raw_data={"CategoryId": 9001},
            normalized_data={
                "source_id": "1",
                "code": "C-MAP",
                "name": "Mapped customer",
                "category_source_id": "9001",
                "active": True,
            },
            match_status=SourceRecord.MatchStatus.UNMATCHED,
        )
        preview = self.client.get(
            f"/api/v1/imports/panda-promotion-preview/?snapshot_id={snapshot.pk}"
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertFalse(preview.data["can_promote"])
        self.assertEqual(preview.data["unresolved_customer_category_count"], 1)
        blocked = self.client.post(
            "/api/v1/imports/panda-promote/",
            {"snapshot_id": snapshot.pk},
            format="json",
        )
        self.assertEqual(blocked.status_code, 400, blocked.data)
        category = CustomerCategory.objects.get(code="YOLLGO")
        mapped = self.client.post(
            "/api/v1/imports/panda-category-mappings/",
            {"snapshot_id": snapshot.pk, "mappings": {"9001": category.pk}},
            format="json",
        )
        self.assertEqual(mapped.status_code, 200, mapped.data)
        self.assertTrue(mapped.data["can_promote_customers"])
        promoted = self.client.post(
            "/api/v1/imports/panda-promote/",
            {"snapshot_id": snapshot.pk},
            format="json",
        )
        self.assertEqual(promoted.status_code, 200, promoted.data)
        customer = Customer.objects.get(source_system="panda", source_id="1")
        self.assertEqual(customer.category, category)
        config = ConnectorConfig.objects.get(connector="panda_master_data")
        self.assertEqual(config.settings["customer_category_mappings"]["9001"], category.pk)

    def test_panda_promotion_keeps_inactive_master_but_skips_stock_and_safety_rule(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "panda.db"
            build_panda_database(database)
            connection = sqlite3.connect(database)
            connection.execute("UPDATE Product SET IsDeleted = 1 WHERE Id = 1")
            connection.commit()
            connection.close()

            with patch.dict(os.environ, {"PANDA_SQLITE_PATH": str(database)}):
                staged = self.client.post(
                    "/api/v1/imports/source-stage/", {"source": "panda"}, format="json"
                )
            preview = self.client.get("/api/v1/imports/panda-promotion-preview/")
            self.assertEqual(preview.data["active_products"], 0)
            self.assertEqual(preview.data["inactive_products"], 1)
            self.assertEqual(preview.data["negative_stock"], 0)

            promoted = self.client.post(
                "/api/v1/imports/panda-promote/", {"snapshot_id": staged.data["id"]}, format="json"
            )
            self.assertEqual(promoted.status_code, 200, promoted.data)
            product = Product.objects.get(source_system="panda", source_id="1")
            self.assertFalse(product.active)
            self.assertFalse(StockMovement.objects.filter(product=product).exists())
            self.assertFalse(SafetyStockRule.objects.filter(product=product).exists())

    def test_panda_enrichment_updates_procurement_and_stock_metadata(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "panda.db"
            build_panda_database(database)
            product = Product.objects.create(
                sku="P-1", name_zh="Lamp", source_system="panda", source_id="1"
            )

            with patch.dict(os.environ, {"PANDA_SQLITE_PATH": str(database)}):
                result = enrich_panda_product_master(self.user)

            product.refresh_from_db()
            self.assertEqual(result["products_updated"], 1)
            self.assertEqual(product.average_purchase_price, Decimal("2.3"))
            self.assertEqual(product.last_purchase_quantity, Decimal("8"))
            self.assertEqual(product.last_purchase_date.isoformat(), "2026-10-01T00:00:00+00:00")
            self.assertEqual(product.damaged_quantity, Decimal("0.5"))
            self.assertEqual(product.stock_source_updated_at.isoformat(), "2026-10-09T00:00:00+00:00")
            self.assertEqual(product.purchase_discount, Decimal("0.68"))
            self.assertTrue(product.no_stock)

    def test_panda_promotion_normalizes_zero_case_and_flags_invalid_safety_stock(self):
        with TemporaryDirectory() as directory:
            database = Path(directory) / "panda.db"
            build_panda_database(database)
            connection = sqlite3.connect(database)
            connection.execute("UPDATE Product SET CaseQuantity = 0 WHERE Id = 1")
            connection.execute("UPDATE ProductModel SET MinStock = -1, MaxStock = -2 WHERE Id = 1")
            connection.commit()
            connection.close()
            with patch.dict(os.environ, {"PANDA_SQLITE_PATH": str(database)}):
                staged = self.client.post(
                    "/api/v1/imports/source-stage/", {"source": "panda"}, format="json"
                )
            promoted = self.client.post(
                "/api/v1/imports/panda-promote/", {"snapshot_id": staged.data["id"]}, format="json"
            )
            self.assertEqual(promoted.status_code, 200, promoted.data)
            product = Product.objects.get(source_system="panda", source_id="1")
            self.assertEqual(product.units_per_case, 1)
            self.assertEqual(product.source_units_per_case, 0)
            self.assertTrue(product.safety_stock_pending)
            self.assertFalse(SafetyStockRule.objects.filter(product=product).exists())

    def test_archive_inbound_promotion_is_reference_only_and_idempotent(self):
        product = Product.objects.create(sku="ARCH-SKU", ean="6970000000001", name_zh="箱单商品")
        snapshot = SourceSnapshot.objects.create(
            source_type="archive", source_path="test", status="complete", created_by=self.user,
        )
        SourceRecord.objects.create(
            snapshot=snapshot, record_type="inbound_shipment", external_key="archive:container:ABCD1234567",
            source_sheet="Sheet1", row_number=2,
            raw_data={}, normalized_data={
                "container_number": "ABCD1234567", "etd": "2026-10-01", "eta": "2026-11-01",
                "customs_status": "in transit",
            }, match_status="unmatched", matched_model="purchasing.InboundShipment",
        )
        SourceRecord.objects.create(
            snapshot=snapshot, record_type="packing_list_line", external_key="archive:line:1",
            source_sheet="PL", row_number=5, raw_data={},
            normalized_data={
                "container_candidates": ["ABCD1234567"], "barcode": product.ean,
                "quantity": "20", "carton_count": "2", "volume_cbm": "1.2",
            }, match_status="matched", matched_model="catalog.Product", matched_object_id=str(product.pk),
        )
        first = promote_archive_inbound(snapshot.pk, self.user)
        second = promote_archive_inbound(snapshot.pk, self.user)
        self.assertEqual(first["shipments_created"], 1)
        self.assertEqual(second["shipments_existing"], 1)
        from purchasing.models import InboundShipment
        shipment = InboundShipment.objects.get(container_number="ABCD1234567")
        self.assertFalse(shipment.inventory_posting_enabled)
        self.assertEqual(shipment.lines.get().quantity, Decimal("20"))


class TradeDocumentMappingTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("mapping-admin", password="test-pass-123")
        self.client.force_authenticate(self.user)
        self.product = Product.objects.create(sku="CI-001", name_zh="CI product")
        self.snapshot = SourceSnapshot.objects.create(
            source_type=SourceSnapshot.SourceType.ARCHIVE, source_path="test.xlsx",
            status=SourceSnapshot.Status.COMPLETE, created_by=self.user,
        )
        self.record = SourceRecord.objects.create(
            snapshot=self.snapshot, record_type="commercial_invoice_line", external_key="ci-line-1",
            source_sheet="CI", row_number=2,
            raw_data={"Invoice No": "CI-2026-01", "Item": "CI-001", "Qty": "12", "Price": "3.50"},
            normalized_data={}, match_status=SourceRecord.MatchStatus.MATCHED,
            matched_model="catalog.Product", matched_object_id=str(self.product.pk),
        )

    def test_saved_mapping_can_validate_and_promote_ci(self):
        created = self.client.post("/api/v1/field-mapping-profiles/", {
            "name": "Supplier CI", "document_type": "CI",
            "mappings": {"commercial_invoice": "Invoice No", "art_no": "Item", "quantity": "Qty", "unit_price": "Price"},
            "required_fields": ["commercial_invoice", "art_no", "quantity"], "active": True, "is_default": True,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        profile_id = created.data["id"]

        applied = self.client.post(f"/api/v1/field-mapping-profiles/{profile_id}/apply/", {"snapshot_id": self.snapshot.pk}, format="json")
        self.assertEqual(applied.status_code, 200, applied.data)
        self.assertEqual(applied.data["valid"], 1)
        self.record.refresh_from_db()
        self.assertEqual(self.record.normalized_data["quantity"], "12")

        promoted = self.client.post(f"/api/v1/field-mapping-profiles/{profile_id}/promote/", {"snapshot_id": self.snapshot.pk}, format="json")
        self.assertEqual(promoted.status_code, 200, promoted.data)
        self.assertEqual(promoted.data, {"documents": 1, "lines": 1, "exceptions": 0})
        document = ImportedTradeDocument.objects.get()
        self.assertEqual(document.reference, "CI-2026-01")
        self.assertEqual(document.status, ImportedTradeDocument.Status.POSTED)
        self.assertEqual(document.lines.get().quantity, Decimal("12"))
