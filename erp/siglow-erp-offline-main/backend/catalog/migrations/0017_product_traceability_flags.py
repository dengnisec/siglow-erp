from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0016_product_fob_and_logistics_weights")]
    operations = [
        migrations.AddField(model_name="product", name="requires_lot_tracking", field=models.BooleanField(default=False)),
        migrations.AddField(model_name="product", name="requires_expiry_date", field=models.BooleanField(default=False)),
    ]
