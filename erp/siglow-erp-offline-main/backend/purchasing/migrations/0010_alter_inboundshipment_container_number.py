from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("purchasing", "0009_supplier_terms_factory_inventory"),
    ]

    operations = [
        migrations.AlterField(
            model_name="inboundshipment",
            name="container_number",
            field=models.CharField(blank=True, max_length=80),
        ),
    ]
