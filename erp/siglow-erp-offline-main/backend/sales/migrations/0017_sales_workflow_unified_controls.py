from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("sales", "0016_salescommissionassignment_locked_at_and_more"),
    ]
    operations = [
        migrations.AddField(
            model_name="quotation",
            name="sales_owner",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="assigned_quotations", to=settings.AUTH_USER_MODEL),
        ),
    ]
