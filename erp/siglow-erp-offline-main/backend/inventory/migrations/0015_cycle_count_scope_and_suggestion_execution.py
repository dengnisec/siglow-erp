from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ("catalog", "0008_email_contacts"),
        ("inventory", "0014_wms_automation_fields"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="inventorycount",
            name="category",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="inventory_counts",
                to="catalog.productcategory",
            ),
        ),
        migrations.AddField(
            model_name="inventorycount",
            name="storage_bin",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="inventory_counts",
                to="inventory.storagebin",
            ),
        ),
        migrations.AddField(
            model_name="cyclecountschedule",
            name="category",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                to="catalog.productcategory",
            ),
        ),
        migrations.AddField(
            model_name="cyclecountschedule",
            name="name",
            field=models.CharField(default="循环盘点计划", max_length=120),
            preserve_default=False,
        ),
        migrations.AddField(
            model_name="cyclecountschedule",
            name="notes",
            field=models.TextField(blank=True),
        ),
        migrations.AddField(
            model_name="cyclecountschedule",
            name="storage_bin",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                to="inventory.storagebin",
            ),
        ),
        migrations.AddField(
            model_name="warehousesuggestion",
            name="completed_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="warehousesuggestion",
            name="completed_by",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="warehouse_suggestions_completed",
                to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name="warehousesuggestion",
            name="executed_movement",
            field=models.OneToOneField(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="warehouse_suggestion",
                to="inventory.stockmovement",
            ),
        ),
    ]
