from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("purchasing", "0010_alter_inboundshipment_container_number")]

    operations = [
        migrations.AddField(model_name="purchaseorder", name="supplier_pi_number", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="purchaseorder", name="supplier_pi_date", field=models.DateField(blank=True, null=True)),
        migrations.AddField(model_name="purchaseorder", name="supplier_pi_confirmed", field=models.BooleanField(default=False)),
        migrations.AddField(model_name="purchaseorderline", name="target_unit_price", field=models.DecimalField(blank=True, decimal_places=4, max_digits=14, null=True)),
        migrations.AddField(model_name="purchaseorderline", name="price_tolerance_percent", field=models.DecimalField(decimal_places=2, default=0, max_digits=7)),
        migrations.AddField(model_name="purchaseorderline", name="supplier_sku", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="purchaseorderline", name="previous_sku", field=models.CharField(blank=True, max_length=80)),
    ]
