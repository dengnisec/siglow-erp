from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("core", "0006_customreport_customreportrun"),
    ]

    operations = [
        migrations.AddField(
            model_name="businessgoal",
            name="parent",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="children", to="core.businessgoal"),
        ),
        migrations.AddField(model_name="businessgoal", name="scope_type", field=models.CharField(choices=[("company", "公司"), ("department", "部门"), ("personal", "个人")], default="company", max_length=20)),
        migrations.AddField(model_name="businessgoal", name="aggregation_method", field=models.CharField(choices=[("manual", "人工维护"), ("weighted", "子目标加权"), ("metric", "业务指标")], default="manual", max_length=20)),
        migrations.AddField(model_name="businessgoal", name="metric_source", field=models.CharField(choices=[("manual", "人工录入"), ("sales_revenue", "销售收入"), ("collection_rate", "回款率"), ("purchase_completion", "采购完成率"), ("inventory_available", "可用库存")], default="manual", max_length=30)),
        migrations.AddField(model_name="businessgoal", name="metric_config", field=models.JSONField(blank=True, default=dict)),
        migrations.AddField(model_name="businessgoal", name="acceptance_criteria", field=models.TextField(blank=True)),
        migrations.AddField(model_name="businessgoal", name="acceptance_note", field=models.TextField(blank=True)),
        migrations.AddField(model_name="businessgoal", name="accepted_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="businessgoal", name="accepted_by", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="accepted_business_goals", to=settings.AUTH_USER_MODEL)),
        migrations.AddField(model_name="businessgoal", name="baseline_locked_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="businessgoal", name="baseline_locked_by", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="baseline_locked_business_goals", to=settings.AUTH_USER_MODEL)),
        migrations.AddField(model_name="businessgoal", name="version", field=models.PositiveIntegerField(default=1)),
        migrations.AddField(model_name="actionplan", name="parent", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="children", to="core.actionplan")),
        migrations.AddField(model_name="actionplan", name="predecessors", field=models.ManyToManyField(blank=True, related_name="successors", to="core.actionplan")),
        migrations.AddField(model_name="actionplan", name="weight", field=models.DecimalField(decimal_places=2, default=100, max_digits=5, validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))])),
        migrations.AddField(model_name="actionplan", name="acceptance_criteria", field=models.TextField(blank=True)),
        migrations.AddField(model_name="actionplan", name="acceptance_note", field=models.TextField(blank=True)),
        migrations.AddField(model_name="actionplan", name="accepted_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="actionplan", name="accepted_by", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="accepted_action_plans", to=settings.AUTH_USER_MODEL)),
        migrations.AddField(model_name="actionplan", name="override_reason", field=models.TextField(blank=True)),
        migrations.AddIndex(model_name="businessgoal", index=models.Index(fields=["parent", "display_order"], name="core_goal_parent_order_idx")),
        migrations.AddIndex(model_name="businessgoal", index=models.Index(fields=["scope_type", "status"], name="core_goal_scope_status_idx")),
        migrations.AddIndex(model_name="actionplan", index=models.Index(fields=["parent", "display_order"], name="core_task_parent_order_idx")),
    ]
