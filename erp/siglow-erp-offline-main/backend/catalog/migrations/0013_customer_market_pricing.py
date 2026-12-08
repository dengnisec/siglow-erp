from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("catalog", "0012_tax_rate_uom_master")]
    operations = [
        migrations.AddField(model_name="customermarket", name="default_price_list", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="customer_markets", to="catalog.pricelist")),
        migrations.AddField(model_name="customermarket", name="discount_1", field=models.DecimalField(decimal_places=2, default=0, max_digits=5)),
        migrations.AddField(model_name="customermarket", name="discount_2", field=models.DecimalField(decimal_places=2, default=0, max_digits=5)),
        migrations.AddField(model_name="customermarket", name="discount_3", field=models.DecimalField(decimal_places=2, default=0, max_digits=5)),
        migrations.AddField(model_name="customermarket", name="no_discount", field=models.BooleanField(default=False)),
    ]
