from django.db import migrations, models
import django.db.models.deletion

class Migration(migrations.Migration):
    dependencies = [("sales", "0011_promotion_pricing_snapshots"), ("fulfillment", "0005_logistics_cost_documents")]
    operations = [
        migrations.AddField(model_name="quotation", name="incoterm_place", field=models.CharField(blank=True, max_length=120)),
        migrations.AddField(model_name="quotationline", name="vat_override_reason", field=models.CharField(blank=True, max_length=255)),
        migrations.AlterField(model_name="commercialinvoice", name="quotation", field=models.OneToOneField(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="commercial_invoice", to="sales.quotation")),
        migrations.AddField(model_name="commercialinvoice", name="delivery_note", field=models.OneToOneField(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="commercial_invoice", to="fulfillment.deliverynote")),
    ]
