from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("inventory", "0015_cycle_count_scope_and_suggestion_execution"),
    ]

    operations = [
        migrations.CreateModel(
            name="PickingWave",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("number", models.CharField(max_length=40, unique=True)),
                ("strategy", models.CharField(choices=[("bin_route", "按库位路线"), ("order_priority", "按订单优先级")], default="bin_route", max_length=30)),
                ("status", models.CharField(choices=[("draft", "待开始"), ("in_progress", "执行中"), ("completed", "已完成"), ("cancelled", "已取消")], default="draft", max_length=20)),
                ("notes", models.TextField(blank=True)),
                ("started_at", models.DateTimeField(blank=True, null=True)),
                ("completed_at", models.DateTimeField(blank=True, null=True)),
                ("assigned_to", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="assigned_picking_waves", to=settings.AUTH_USER_MODEL)),
                ("created_by", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="picking_waves_created", to=settings.AUTH_USER_MODEL)),
                ("location", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="picking_waves", to="inventory.inventorylocation")),
            ],
            options={"ordering": ["-created_at", "number"]},
        ),
        migrations.AddField(
            model_name="pickinglist", name="wave",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="picking_lists", to="inventory.pickingwave"),
        ),
        migrations.AddField(model_name="pickinglist", name="wave_sequence", field=models.PositiveIntegerField(default=0)),
        migrations.CreateModel(
            name="PickingBackorder",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("number", models.CharField(max_length=50, unique=True)),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=14)),
                ("reason_code", models.CharField(blank=True, max_length=30)),
                ("reason", models.CharField(blank=True, max_length=255)),
                ("status", models.CharField(choices=[("open", "待补货"), ("released", "已生成补配"), ("closed", "已关闭"), ("cancelled", "已取消")], default="open", max_length=20)),
                ("resolved_at", models.DateTimeField(blank=True, null=True)),
                ("order_line", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="picking_backorders", to="sales.salesorderline")),
                ("resolved_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="picking_backorders_resolved", to=settings.AUTH_USER_MODEL)),
                ("source_picking_line", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT, related_name="backorder", to="inventory.pickingline")),
            ],
            options={"ordering": ["-created_at", "number"]},
        ),
    ]
