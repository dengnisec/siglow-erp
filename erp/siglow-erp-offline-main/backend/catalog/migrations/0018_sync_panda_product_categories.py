from django.db import migrations
from django.db.models import Count


def _category_code(raw_code, raw_name):
    code = (raw_code or "").strip()
    if code:
        return code
    if (raw_name or "").strip().lower() == "default":
        return "PANDA-DEFAULT"
    return "PANDA-UNCLASSIFIED"


def forwards(apps, schema_editor):
    Product = apps.get_model("catalog", "Product")
    ProductCategory = apps.get_model("catalog", "ProductCategory")
    source_rows = (
        Product.objects.filter(source_system="panda")
        .values("category_code", "category_name")
        .annotate(product_total=Count("id"))
        .order_by("category_code", "category_name")
    )
    for row in source_rows.iterator():
        raw_code = row["category_code"] or ""
        raw_name = row["category_name"] or ""
        code = _category_code(raw_code, raw_name)
        name = raw_name.strip() or "PANDA 未分类"
        category, created = ProductCategory.objects.get_or_create(
            code=code,
            defaults={
                "name_zh": name,
                "name_it": name,
                "name_en": "",
                "sort_order": 100,
                "active": True,
                "level": 1,
            },
        )
        if not created and not category.name_zh:
            category.name_zh = name
            category.name_it = category.name_it or name
            category.save(update_fields=["name_zh", "name_it", "updated_at"])
        Product.objects.filter(
            source_system="panda",
            category_code=raw_code,
            category_name=raw_name,
            category__isnull=True,
        ).update(category=category)


def backwards(apps, schema_editor):
    Product = apps.get_model("catalog", "Product")
    ProductCategory = apps.get_model("catalog", "ProductCategory")
    codes = {
        _category_code(row["category_code"], row["category_name"])
        for row in Product.objects.filter(source_system="panda").values(
            "category_code", "category_name"
        )
    }
    Product.objects.filter(source_system="panda", category__code__in=codes).update(
        category=None
    )
    ProductCategory.objects.filter(code__in=codes, products__isnull=True).delete()


class Migration(migrations.Migration):
    dependencies = [("catalog", "0017_product_traceability_flags")]
    operations = [migrations.RunPython(forwards, backwards)]
