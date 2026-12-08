from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0002_panda_master_fields")]

    operations = [
        migrations.AddField(model_name="product", name="attach_barcodes", field=models.TextField(blank=True)),
        migrations.AddField(model_name="product", name="remark", field=models.TextField(blank=True)),
        migrations.AddField(model_name="product", name="discount_type_code", field=models.IntegerField(blank=True, null=True)),
        migrations.AddField(model_name="product", name="tax_type_name", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="product", name="sales_unit_code", field=models.IntegerField(blank=True, null=True)),
        migrations.AddField(model_name="product", name="package_quantity", field=models.DecimalField(blank=True, decimal_places=3, max_digits=14, null=True)),
        migrations.AddField(model_name="product", name="image_thumbnail_name", field=models.CharField(blank=True, max_length=255)),
        migrations.AddField(model_name="product", name="image_main_name", field=models.CharField(blank=True, max_length=255)),
        migrations.AddField(model_name="product", name="source_created_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="product", name="source_updated_at", field=models.DateTimeField(blank=True, null=True)),
    ]
