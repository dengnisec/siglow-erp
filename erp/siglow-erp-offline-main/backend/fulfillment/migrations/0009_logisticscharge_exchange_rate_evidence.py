from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("fulfillment", "0008_packing_cartons")]
    operations = [
        migrations.AddField(model_name="logisticscharge", name="exchange_rate_source", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="logisticscharge", name="exchange_rate_date", field=models.DateField(blank=True, null=True)),
    ]
