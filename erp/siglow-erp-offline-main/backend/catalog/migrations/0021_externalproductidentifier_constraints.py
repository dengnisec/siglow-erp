from django.db import migrations, models
from django.db.models import Count


def validate_existing_identifiers(apps, schema_editor):
    ExternalProductIdentifier = apps.get_model("catalog", "ExternalProductIdentifier")
    identifiers = ExternalProductIdentifier.objects.using(schema_editor.connection.alias)
    problems = []

    legacy_with_supplier = identifiers.filter(
        kind__in=["legacy_sku", "legacy_ean"], supplier_id__isnull=False
    )
    if legacy_with_supplier.exists():
        problems.append(
            f"legacy identifiers with a supplier: {legacy_with_supplier.count()} "
            f"(example IDs: {list(legacy_with_supplier.values_list('pk', flat=True)[:5])})"
        )

    supplier_sku_without_supplier = identifiers.filter(
        kind="supplier_sku", supplier_id__isnull=True
    )
    if supplier_sku_without_supplier.exists():
        problems.append(
            f"supplier SKUs without a supplier: {supplier_sku_without_supplier.count()} "
            f"(example IDs: {list(supplier_sku_without_supplier.values_list('pk', flat=True)[:5])})"
        )

    legacy_duplicates = (
        identifiers.filter(kind__in=["legacy_sku", "legacy_ean"])
        .values("kind", "value")
        .annotate(row_count=Count("pk"))
        .filter(row_count__gt=1)
    )
    if legacy_duplicates.exists():
        problems.append(f"duplicate legacy SKU/EAN mappings: {legacy_duplicates.count()} groups")

    supplier_sku_duplicates = (
        identifiers.filter(kind="supplier_sku", supplier_id__isnull=False)
        .values("supplier_id", "kind", "value")
        .annotate(row_count=Count("pk"))
        .filter(row_count__gt=1)
    )
    if supplier_sku_duplicates.exists():
        problems.append(f"duplicate supplier SKU mappings: {supplier_sku_duplicates.count()} groups")

    if problems:
        raise RuntimeError(
            "Cannot apply ExternalProductIdentifier constraints. Review and resolve these "
            "historical rows manually, then retry; this migration does not modify data: "
            + "; ".join(problems)
        )


class Migration(migrations.Migration):

    dependencies = [
        ("catalog", "0020_externalproductidentifier"),
    ]

    operations = [
        migrations.RunPython(validate_existing_identifiers, migrations.RunPython.noop),
        migrations.RemoveConstraint(
            model_name="externalproductidentifier",
            name="uq_external_product_identifier_global",
        ),
        migrations.RemoveConstraint(
            model_name="externalproductidentifier",
            name="uq_external_product_identifier_supplier",
        ),
        migrations.AddConstraint(
            model_name="externalproductidentifier",
            constraint=models.UniqueConstraint(
                condition=models.Q(("kind__in", ["legacy_sku", "legacy_ean"])),
                fields=("kind", "value"),
                name="uq_external_product_identifier_global",
            ),
        ),
        migrations.AddConstraint(
            model_name="externalproductidentifier",
            constraint=models.UniqueConstraint(
                condition=models.Q(("kind", "supplier_sku")),
                fields=("supplier", "kind", "value"),
                name="uq_external_product_identifier_supplier",
            ),
        ),
        migrations.AddConstraint(
            model_name="externalproductidentifier",
            constraint=models.CheckConstraint(
                condition=(
                    ~models.Q(("kind__in", ["legacy_sku", "legacy_ean"]))
                    | models.Q(("supplier__isnull", True))
                ),
                name="ck_legacy_identifier_without_supplier",
            ),
        ),
    ]
