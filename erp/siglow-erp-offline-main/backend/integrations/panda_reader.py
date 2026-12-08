import hashlib
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


DEFAULT_PANDA_PATH = (
    Path(os.getenv("LOCALAPPDATA", Path.home()))
    / "POSPandaSyncApp"
    / "Database"
    / "Panda_siglowit_Unencrypted.db"
)


def panda_path():
    return Path(os.getenv("PANDA_SQLITE_PATH", str(DEFAULT_PANDA_PATH))).resolve()


def _sha256(path, chunk_size=1024 * 1024):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _connection(path):
    if not path.is_file():
        raise ValueError(f"PANDA 数据库不存在: {path}")
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only = ON")
    return connection


def _text(value):
    return "" if value is None else str(value).strip()


def _number(value):
    return "0" if value is None else str(value)


def probe_panda():
    path = panda_path()
    stat = path.stat()
    with closing(_connection(path)) as connection:
        quick_check = connection.execute("PRAGMA quick_check").fetchone()[0]
        counts = {
            table: connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
            for table in ["Product", "ProductStock", "Customer", "Supplier"]
        }
        latest = {}
        for table in ["Product", "ProductStock", "Customer", "Supplier"]:
            latest[table] = connection.execute(
                f'SELECT MAX(UpdateDateTime) FROM "{table}"'
            ).fetchone()[0]
    return {
        "source_type": "panda",
        "source_path": str(path),
        "source_modified_at": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
        "source_size": stat.st_size,
        "source_sha256": _sha256(path),
        "quick_check": quick_check,
        "counts": counts,
        "latest_updates": latest,
        "read_only": True,
        "excluded": "未读取账号、密码、令牌或应用配置表",
    }


def iter_panda_records():
    path = panda_path()
    with closing(_connection(path)) as connection:
        product_sql = """
            SELECT p.*, pm.MinStock, pm.MaxStock, pm.SellPositionId,
                   ps.Quantity, ps.DepotQuantity, ps.DamagedQuantity,
                   ps.AveragePurchasePrice, ps.LastPurchaseQuantity, ps.LastPurchaseDate,
                   ps.UpdateDateTime AS StockUpdateDateTime,
                   pc.Code AS CategoryCode, pc.Name AS CategoryName,
                   s.Code AS SupplierCode, s.Name AS SupplierName,
                   pos.Code AS PositionCode,
                   tax.Name AS TaxTypeName, tax.Rate AS TaxRate,
                   img.Thumbnail AS ImageThumbnailName, img.MainImage AS ImageMainName
            FROM Product p
            LEFT JOIN ProductModel pm ON pm.Id = p.Id
            LEFT JOIN ProductStock ps ON ps.Id = p.Id
            LEFT JOIN ProductCategory pc ON pc.Id = p.CategoryId
            LEFT JOIN Supplier s ON s.Id = p.SupplierId
            LEFT JOIN Position pos ON pos.Id = pm.SellPositionId
            LEFT JOIN ProductTaxType tax ON tax.Id = p.TaxTypeId
            LEFT JOIN ProductImage img ON img.Id = p.Id AND img.IsEnable = 1 AND img.IsDeleted = 0
            ORDER BY p.Id
        """
        for row_number, row in enumerate(connection.execute(product_sql), start=1):
            raw = dict(row)
            warnings = []
            if raw.get("Quantity") is None:
                warnings.append("缺少 ProductStock 记录")
            elif float(raw["Quantity"]) < 0:
                warnings.append("库存为负数，禁止自动进入正式库存")
            if not _text(raw.get("Barcode")):
                warnings.append("缺少条码")
            normalized = {
                "source_id": raw["Id"],
                "sku": _text(raw.get("Reference")) or f"PANDA-{raw['Id']}",
                "ean": _text(raw.get("Barcode")),
                "name": _text(raw.get("Name")),
                "description": _text(raw.get("Description")),
                "purchase_price": _number(raw.get("FinalPurchasePrice")),
                "average_purchase_price": _number(raw.get("AveragePurchasePrice")),
                "last_purchase_quantity": _number(raw.get("LastPurchaseQuantity")),
                "last_purchase_date": _text(raw.get("LastPurchaseDate")),
                "stock_updated_at": _text(raw.get("StockUpdateDateTime")),
                "purchase_discount": _number(raw.get("PurchaseDiscount")),
                "no_stock": bool(raw.get("IsNoStock")),
                "wholesale_price": _number(raw.get("CustomerPrice")),
                "retail_price": _number(raw.get("RetailPrice")),
                "quantity": _number(raw.get("Quantity")),
                "depot_quantity": _number(raw.get("DepotQuantity")),
                "damaged_quantity": _number(raw.get("DamagedQuantity")),
                "min_stock": _number(raw.get("MinStock")),
                "max_stock": _number(raw.get("MaxStock")),
                "units_per_case": _number(raw.get("CaseQuantity")),
                "category_code": _text(raw.get("CategoryCode")),
                "category_name": _text(raw.get("CategoryName")),
                "supplier_code": _text(raw.get("SupplierCode")),
                "supplier_name": _text(raw.get("SupplierName")),
                "position_code": _text(raw.get("PositionCode")),
                "attach_barcodes": _text(raw.get("AttachBarcodes")),
                "remark": _text(raw.get("Remark")),
                "discount_type_code": raw.get("DiscountType"),
                "tax_type_name": _text(raw.get("TaxTypeName")),
                "tax_rate": _number(raw.get("TaxRate")),
                "sales_unit_code": raw.get("SalesUnit"),
                "package_quantity": _number(raw.get("PackageQuantity")),
                "image_thumbnail_name": _text(raw.get("ImageThumbnailName")),
                "image_main_name": _text(raw.get("ImageMainName")),
                "source_created_at": _text(raw.get("CreateDateTime")),
                "active": bool(raw.get("IsEnable")) and not bool(raw.get("IsDeleted")),
                "updated_at": _text(raw.get("UpdateDateTime")),
            }
            yield {
                "record_type": "product_stock",
                "external_key": f"panda:product:{raw['Id']}",
                "source_sheet": "Product+ProductModel+ProductStock",
                "row_number": row_number,
                "raw_data": raw,
                "normalized_data": normalized,
                "warnings": warnings,
                "errors": [],
            }

        table_names = {
            item[0] for item in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        customer_columns = {item[1] for item in connection.execute("PRAGMA table_info(Customer)")}
        category_rows = connection.execute(
            "SELECT * FROM CustomerCategory WHERE COALESCE(IsDeleted, 0) = 0 ORDER BY Id"
        ) if "CustomerCategory" in table_names else []
        for row_number, row in enumerate(category_rows, start=1):
            raw = dict(row)
            normalized = {
                "source_id": raw["Id"],
                "code": f"PANDA-CAT-{raw['Id']}",
                "name": _text(raw.get("Name")) or f"PANDA category {raw['Id']}",
                "discount_1": _number(raw.get("Discount")),
                "discount_2": _number(raw.get("Discount2")),
                "discount_3": _number(raw.get("Discount3")),
                "no_discount": bool(raw.get("IsNonDiscount")),
                "active": bool(raw.get("IsEnable")) and not bool(raw.get("IsDeleted")),
                "notes": _text(raw.get("Remark")),
            }
            yield {
                "record_type": "customer_category",
                "external_key": f"panda:customer-category:{raw['Id']}",
                "source_sheet": "CustomerCategory",
                "row_number": row_number,
                "raw_data": raw,
                "normalized_data": normalized,
                "warnings": [],
                "errors": [],
            }

        category_select = ", cc.Name AS CategoryName" if (
            "CustomerCategory" in table_names and "CategoryId" in customer_columns
        ) else ", NULL AS CategoryName"
        category_join = (
            "LEFT JOIN CustomerCategory cc ON cc.Id = c.CategoryId"
            if "CustomerCategory" in table_names and "CategoryId" in customer_columns else ""
        )
        customer_sql = f"""
            SELECT c.*, ic.BusinessName AS InvoiceBusinessName,
                   ic.NIF AS InvoiceNIF, ic.TaxCode AS InvoiceTaxCode,
                   ic.UniqueCode AS InvoiceUniqueCode, ic.PecMail AS InvoicePecMail,
                   ic.Address AS InvoiceAddress, ic.City AS InvoiceCity,
                   ic.Province AS InvoiceProvince, ic.Country AS InvoiceCountry,
                   ic.PostCode AS InvoicePostCode
                   {category_select}
            FROM Customer c
            LEFT JOIN InvoiceCustomer ic ON ic.Id = c.InvoiceCustomerId
            {category_join}
            ORDER BY c.Id
        """
        for row_number, row in enumerate(connection.execute(customer_sql), start=1):
            raw_source = dict(row)
            excluded_customer_fields = {
                "Account", "CardSerialNumber", "CardEPCode", "CardEPCodes", "VerifyCode", "HubId"
            }
            raw = {key: value for key, value in raw_source.items() if key not in excluded_customer_fields}
            normalized = {
                "source_id": raw["Id"],
                "code": _text(raw.get("Number")) or _text(raw.get("Code")) or f"PANDA-C-{raw['Id']}",
                "name": _text(raw.get("BusinessName")) or _text(raw.get("Name")),
                "vat_number": _text(raw.get("NIF")) or _text(raw.get("InvoiceNIF")),
                "fiscal_code": _text(raw.get("TaxCode")) or _text(raw.get("InvoiceTaxCode")),
                "recipient_code": _text(raw.get("UniqueCode")) or _text(raw.get("InvoiceUniqueCode")),
                "pec": _text(raw.get("PecMail")) or _text(raw.get("InvoicePecMail")),
                "email": _text(raw.get("Email")),
                "phone": _text(raw.get("Mobile")) or _text(raw.get("Tel")),
                "address": _text(raw.get("Address")) or _text(raw.get("InvoiceAddress")),
                "city": _text(raw.get("City")) or _text(raw.get("InvoiceCity")),
                "province": _text(raw.get("Province")) or _text(raw.get("InvoiceProvince")),
                "country": _text(raw.get("Country")) or _text(raw.get("InvoiceCountry")),
                "post_code": _text(raw.get("PostCode")) or _text(raw.get("InvoicePostCode")),
                "category_source_id": _text(raw.get("CategoryId")),
                "category_name": _text(raw.get("CategoryName")),
                "active": bool(raw.get("IsEnable")) and not bool(raw.get("IsDeleted")),
                "updated_at": _text(raw.get("UpdateDateTime")),
            }
            yield {
                "record_type": "customer",
                "external_key": f"panda:customer:{raw['Id']}",
                "source_sheet": "Customer+InvoiceCustomer",
                "row_number": row_number,
                "raw_data": raw,
                "normalized_data": normalized,
                "warnings": [] if normalized["vat_number"] else ["缺少增值税号"],
                "errors": [],
            }

        for row_number, row in enumerate(connection.execute("SELECT * FROM Supplier ORDER BY Id"), start=1):
            raw = {key: value for key, value in dict(row).items() if key != "ImportTemplateGZip"}
            normalized = {
                "source_id": raw["Id"],
                "code": _text(raw.get("Code")) or f"PANDA-S-{raw['Id']}",
                "name": _text(raw.get("BusinessName")) or _text(raw.get("Name")),
                "vat_number": _text(raw.get("NIF")) or _text(raw.get("CIF")),
                "email": _text(raw.get("Email")),
                "phone": _text(raw.get("Mobile")) or _text(raw.get("Tel")),
                "address": _text(raw.get("Address")),
                "country": _text(raw.get("Country")) or "CN",
                "active": bool(raw.get("IsEnable")) and not bool(raw.get("IsDeleted")),
                "updated_at": _text(raw.get("UpdateDateTime")),
            }
            yield {
                "record_type": "supplier",
                "external_key": f"panda:supplier:{raw['Id']}",
                "source_sheet": "Supplier",
                "row_number": row_number,
                "raw_data": raw,
                "normalized_data": normalized,
                "warnings": [] if normalized["name"] else ["缺少供应商名称"],
                "errors": [],
            }
