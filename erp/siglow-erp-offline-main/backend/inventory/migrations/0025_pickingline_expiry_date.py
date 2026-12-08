from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("inventory", "0024_pickinglist_priority")]
    operations = [
        migrations.AddField(model_name="pickingline", name="expiry_date", field=models.DateField(blank=True, null=True)),
    ]
