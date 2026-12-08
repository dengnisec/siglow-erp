from decimal import Decimal
from django.db import migrations, models
import django.db.models.deletion


def seed_masters(apps, schema_editor):
    TaxRate = apps.get_model("catalog", "TaxRate")
    Unit = apps.get_model("catalog", "UnitOfMeasure")
    Product = apps.get_model("catalog", "Product")
    taxes = {}
    for code, name, rate in [("IVA0", "IVA 0%", "0"), ("IVA4", "IVA 4%", "4"), ("IVA10", "IVA 10%", "10"), ("IVA22", "IVA 22%", "22")]:
        taxes[Decimal(rate)] = TaxRate.objects.create(code=code, name=name, rate=Decimal(rate), system=True)
    units = {}
    for code, name, kind, multiplier in [("PCS", "个", "piece", "1"), ("PACK", "中包", "inner_pack", "1"), ("CASE", "外箱", "case", "1")]:
        units[code] = Unit.objects.create(code=code, name_zh=name, kind=kind, base_multiplier=Decimal(multiplier))
    # Existing products retain their legacy vat_rate/base_uom values. Do not bulk
    # update legacy rows here: production contains a stale/corrupt historical
    # source-identity index entry, and unrelated row updates can trip that index.
    # New or edited products can link to these masters through normal validation.
    return



def reverse_seed(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [("catalog", "0011_customer_market_master")]
    operations = [
        migrations.CreateModel(name="TaxRate", fields=[
            ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
            ("created_at", models.DateTimeField(auto_now_add=True)), ("updated_at", models.DateTimeField(auto_now=True)),
            ("code", models.CharField(max_length=30, unique=True)), ("name", models.CharField(max_length=100)),
            ("rate", models.DecimalField(decimal_places=2, max_digits=5)), ("surcharge_rate", models.DecimalField(decimal_places=2, default=0, max_digits=5)),
            ("exemption_code", models.CharField(blank=True, max_length=30)), ("description", models.CharField(blank=True, max_length=255)),
            ("system", models.BooleanField(default=False)), ("active", models.BooleanField(default=True)),
        ], options={"ordering": ["rate", "code"]}),
        migrations.CreateModel(name="UnitOfMeasure", fields=[
            ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
            ("created_at", models.DateTimeField(auto_now_add=True)), ("updated_at", models.DateTimeField(auto_now=True)),
            ("code", models.CharField(max_length=20, unique=True)), ("name_zh", models.CharField(max_length=80)),
            ("name_it", models.CharField(blank=True, max_length=80)),
            ("kind", models.CharField(choices=[("piece", "个"), ("inner_pack", "中包"), ("case", "外箱"), ("weight", "重量"), ("other", "其他")], default="piece", max_length=20)),
            ("base_multiplier", models.DecimalField(decimal_places=3, default=1, max_digits=14)), ("active", models.BooleanField(default=True)),
        ], options={"ordering": ["kind", "code"]}),
        migrations.AddField(model_name="product", name="sales_uom", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="products", to="catalog.unitofmeasure")),
        migrations.AddField(model_name="product", name="tax_rate_master", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="products", to="catalog.taxrate")),
        migrations.RunPython(seed_masters, reverse_seed),
    ]