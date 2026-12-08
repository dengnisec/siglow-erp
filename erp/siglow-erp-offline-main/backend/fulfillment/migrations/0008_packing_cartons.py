from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("fulfillment", "0007_deliverynote_shipped_by")]
    operations = [
        migrations.CreateModel(
            name="PackingCarton",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("carton_number", models.CharField(max_length=80)),
                ("sscc", models.CharField(blank=True, db_index=True, max_length=18)),
                ("pallet_number", models.CharField(blank=True, max_length=80)),
                ("net_weight_kg", models.DecimalField(decimal_places=3, max_digits=14)),
                ("gross_weight_kg", models.DecimalField(decimal_places=3, max_digits=14)),
                ("length_cm", models.DecimalField(decimal_places=2, max_digits=10)),
                ("width_cm", models.DecimalField(decimal_places=2, max_digits=10)),
                ("height_cm", models.DecimalField(decimal_places=2, max_digits=10)),
                ("volume_cbm", models.DecimalField(decimal_places=4, default=0, max_digits=14)),
                ("label_printed", models.BooleanField(default=False)),
                ("packing_list", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="cartons", to="fulfillment.packinglist")),
            ],
            options={"ordering": ["carton_number", "id"]},
        ),
        migrations.CreateModel(
            name="PackingCartonItem",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=14)),
                ("carton", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="items", to="fulfillment.packingcarton")),
                ("packing_line", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="carton_items", to="fulfillment.packinglistline")),
                ("product", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="catalog.product")),
            ],
        ),
        migrations.AddConstraint(model_name="packingcarton", constraint=models.UniqueConstraint(fields=("packing_list", "carton_number"), name="uq_packing_carton_number")),
        migrations.AddConstraint(model_name="packingcarton", constraint=models.UniqueConstraint(condition=~models.Q(sscc=""), fields=("sscc",), name="uq_nonblank_packing_sscc")),
        migrations.AddConstraint(model_name="packingcartonitem", constraint=models.UniqueConstraint(fields=("carton", "packing_line"), name="uq_carton_packing_line")),
    ]
