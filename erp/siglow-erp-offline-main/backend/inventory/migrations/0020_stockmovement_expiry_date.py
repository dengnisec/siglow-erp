from django.db import migrations, models
class Migration(migrations.Migration):
    dependencies = [("inventory", "0019_warehouse_layout")]
    operations = [migrations.AddField(model_name="stockmovement", name="expiry_date", field=models.DateField(blank=True, db_index=True, null=True))]