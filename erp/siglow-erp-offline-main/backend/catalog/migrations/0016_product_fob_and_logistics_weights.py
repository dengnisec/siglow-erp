from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0015_seed_customer_categories")]

    operations = [
        migrations.AddField(
            model_name="product",
            name="fob_price",
            field=models.DecimalField(blank=True, decimal_places=4, max_digits=14, null=True),
        ),
        migrations.AddField(
            model_name="product",
            name="gross_weight_kg",
            field=models.DecimalField(blank=True, decimal_places=4, max_digits=12, null=True),
        ),
        migrations.AddField(
            model_name="product",
            name="net_weight_kg",
            field=models.DecimalField(blank=True, decimal_places=4, max_digits=12, null=True),
        ),
    ]
