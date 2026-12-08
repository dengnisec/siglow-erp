from django.db import IntegrityError, connection, transaction
from django.test import TestCase
from django.utils import timezone

from .models import ExternalProductIdentifier, Product, Supplier


class ExternalProductIdentifierDatabaseConstraintTests(TestCase):
    def setUp(self):
        self.product_a = Product.objects.create(sku="EXT-ID-A", name_zh="Test product A")
        self.product_b = Product.objects.create(sku="EXT-ID-B", name_zh="Test product B")
        self.supplier_a = Supplier.objects.create(code="EXT-SUP-A", name="Test supplier A")
        self.supplier_b = Supplier.objects.create(code="EXT-SUP-B", name="Test supplier B")

    def insert_directly(self, *, kind, value, product, supplier=None):
        table = connection.ops.quote_name(ExternalProductIdentifier._meta.db_table)
        columns = ", ".join(
            connection.ops.quote_name(column)
            for column in ("created_at", "updated_at", "kind", "value", "source_system", "product_id", "supplier_id")
        )
        now = timezone.now()
        with connection.cursor() as cursor:
            cursor.execute(
                f"INSERT INTO {table} ({columns}) VALUES (%s, %s, %s, %s, %s, %s, %s)",
                [now, now, kind, value, "database-test", product.pk, supplier.pk if supplier else None],
            )

    def assert_rejected_by_database(self, **values):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                self.insert_directly(**values)

    def test_database_rejects_legacy_sku_with_supplier(self):
        self.assert_rejected_by_database(
            kind="legacy_sku", value="OLD-SKU", product=self.product_a, supplier=self.supplier_a
        )

    def test_database_rejects_legacy_ean_with_supplier(self):
        self.assert_rejected_by_database(
            kind="legacy_ean", value="8050000000301", product=self.product_a, supplier=self.supplier_a
        )

    def test_database_rejects_supplier_sku_without_supplier(self):
        self.assert_rejected_by_database(
            kind="supplier_sku", value="SUP-SKU", product=self.product_a
        )

    def test_legacy_sku_is_unique_across_products(self):
        self.insert_directly(kind="legacy_sku", value="SHARED-OLD-SKU", product=self.product_a)
        self.assert_rejected_by_database(
            kind="legacy_sku", value="SHARED-OLD-SKU", product=self.product_b
        )

    def test_legacy_ean_is_unique_across_products(self):
        self.insert_directly(kind="legacy_ean", value="8050000000302", product=self.product_a)
        self.assert_rejected_by_database(
            kind="legacy_ean", value="8050000000302", product=self.product_b
        )

    def test_legacy_identifier_cannot_be_repeated_under_another_supplier(self):
        for kind, value in (("legacy_sku", "CROSS-SUP-SKU"), ("legacy_ean", "8050000000303")):
            with self.subTest(kind=kind):
                self.insert_directly(kind=kind, value=value, product=self.product_a)
                self.assert_rejected_by_database(
                    kind=kind, value=value, product=self.product_b, supplier=self.supplier_b
                )

    def test_supplier_sku_is_unique_per_supplier_and_value_across_products(self):
        self.insert_directly(
            kind="supplier_sku", value="SUP-SHARED-1", product=self.product_a, supplier=self.supplier_a
        )
        self.assert_rejected_by_database(
            kind="supplier_sku", value="SUP-SHARED-1", product=self.product_b, supplier=self.supplier_a
        )

    def test_supplier_sku_value_may_repeat_for_a_different_supplier(self):
        self.insert_directly(
            kind="supplier_sku", value="SUP-SHARED-2", product=self.product_a, supplier=self.supplier_a
        )
        self.insert_directly(
            kind="supplier_sku", value="SUP-SHARED-2", product=self.product_b, supplier=self.supplier_b
        )
        self.assertEqual(
            ExternalProductIdentifier.objects.filter(kind="supplier_sku", value="SUP-SHARED-2").count(), 2
        )
