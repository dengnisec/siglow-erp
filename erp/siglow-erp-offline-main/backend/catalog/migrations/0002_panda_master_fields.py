import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0001_initial")]

    operations = [
        migrations.AddField(model_name="product", name="retail_price", field=models.DecimalField(decimal_places=4, default=0, max_digits=14)),
        migrations.AddField(model_name="product", name="sell_price_3", field=models.DecimalField(decimal_places=4, default=0, max_digits=14)),
        migrations.AddField(model_name="product", name="sell_price_4", field=models.DecimalField(decimal_places=4, default=0, max_digits=14)),
        migrations.AddField(model_name="product", name="category_code", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="category_name", field=models.CharField(blank=True, max_length=255)),
        migrations.AddField(model_name="product", name="position_code", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="source_system", field=models.CharField(db_index=True, default="manual", max_length=20)),
        migrations.AddField(model_name="product", name="source_id", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="source_reference", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="source_units_per_case", field=models.DecimalField(blank=True, decimal_places=3, max_digits=14, null=True)),
        migrations.AddField(model_name="product", name="source_min_stock", field=models.DecimalField(blank=True, decimal_places=3, max_digits=14, null=True)),
        migrations.AddField(model_name="product", name="source_max_stock", field=models.DecimalField(blank=True, decimal_places=3, max_digits=14, null=True)),
        migrations.AddField(model_name="product", name="safety_stock_pending", field=models.BooleanField(default=False)),
        migrations.AddField(model_name="customer", name="source_system", field=models.CharField(db_index=True, default="manual", max_length=20)),
        migrations.AddField(model_name="customer", name="source_id", field=models.CharField(blank=True, max_length=80)),
        migrations.AlterField(model_name="customer", name="market", field=models.CharField(choices=[("unknown", "Unknown"), ("chinese", "\u534e\u4eba\u5e02\u573a"), ("italian", "\u610f\u5927\u5229\u5546\u8d85")], max_length=20)),
        migrations.AddField(model_name="supplier", name="vat_number", field=models.CharField(blank=True, max_length=32)),
        migrations.AddField(model_name="supplier", name="address", field=models.TextField(blank=True)),
        migrations.AddField(model_name="supplier", name="source_system", field=models.CharField(db_index=True, default="manual", max_length=20)),
        migrations.AddField(model_name="supplier", name="source_id", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="supplier", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="products", to="catalog.supplier")),
        migrations.AddConstraint(model_name="product", constraint=models.UniqueConstraint(condition=~models.Q(source_id=""), fields=("source_system", "source_id"), name="uq_product_source_identity")),
        migrations.AddConstraint(model_name="customer", constraint=models.UniqueConstraint(condition=~models.Q(source_id=""), fields=("source_system", "source_id"), name="uq_customer_source_identity")),
        migrations.AddConstraint(model_name="supplier", constraint=models.UniqueConstraint(condition=~models.Q(source_id=""), fields=("source_system", "source_id"), name="uq_supplier_source_identity")),
    ]
