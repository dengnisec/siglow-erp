from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion

class Migration(migrations.Migration):
    dependencies=[("inventory","0025_pickingline_expiry_date"),migrations.swappable_dependency(settings.AUTH_USER_MODEL)]
    operations=[
        migrations.AddField(model_name="inventorycount",name="task_group",field=models.CharField(blank=True,db_index=True,max_length=80)),
        migrations.AddField(model_name="inventorycount",name="risk_score",field=models.DecimalField(decimal_places=2,default=0,max_digits=8)),
        migrations.AddField(model_name="inventorycount",name="risk_reasons",field=models.JSONField(blank=True,default=list)),
        migrations.AddField(model_name="inventorycount",name="target_product_ids",field=models.JSONField(blank=True,default=list)),
        migrations.AddField(model_name="inventorycount",name="blind_count",field=models.BooleanField(default=False)),
        migrations.AddField(model_name="inventorycount",name="recount_required",field=models.BooleanField(default=False)),
        migrations.AddField(model_name="inventorycount",name="first_count_completed_at",field=models.DateTimeField(blank=True,null=True)),
        migrations.AddField(model_name="inventorycount",name="workload_limit",field=models.PositiveIntegerField(default=100)),
        migrations.AddField(model_name="inventorycountline",name="recount_quantity",field=models.DecimalField(blank=True,decimal_places=3,max_digits=14,null=True)),
        migrations.AddField(model_name="inventorycountline",name="recount_reason",field=models.TextField(blank=True)),
        migrations.AddField(model_name="cyclecountschedule",name="abc_class",field=models.CharField(blank=True,choices=[("A","A类"),("B","B类"),("C","C类")],max_length=1)),
        migrations.AddField(model_name="cyclecountschedule",name="risk_threshold",field=models.DecimalField(decimal_places=2,default=30,max_digits=8)),
        migrations.AddField(model_name="cyclecountschedule",name="max_lines_per_task",field=models.PositiveIntegerField(default=100)),
        migrations.AddField(model_name="cyclecountschedule",name="blind_count",field=models.BooleanField(default=True)),
        migrations.AddField(model_name="cyclecountschedule",name="require_recount_on_variance",field=models.BooleanField(default=True)),
        migrations.AddField(model_name="warehousesuggestion",name="generated_by_engine",field=models.BooleanField(default=False)),
        migrations.AddField(model_name="warehousesuggestion",name="scoring_factors",field=models.JSONField(blank=True,default=dict)),
        migrations.AddField(model_name="warehousesuggestion",name="baseline_metrics",field=models.JSONField(blank=True,default=dict)),
        migrations.AddField(model_name="warehousesuggestion",name="reviewed_at",field=models.DateTimeField(blank=True,null=True)),
        migrations.AddField(model_name="warehousesuggestion",name="review_note",field=models.TextField(blank=True)),
        migrations.CreateModel(name="InventoryAutomationRule",fields=[
            ("id",models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name="ID")),("created_at",models.DateTimeField(auto_now_add=True)),("updated_at",models.DateTimeField(auto_now=True)),
            ("rule_type",models.CharField(choices=[("aging","库龄与临期"),("cycle_count","风险盘点"),("slotting","移库优化")],max_length=24)),("code",models.CharField(max_length=60,unique=True)),("name",models.CharField(max_length=120)),("active",models.BooleanField(default=True)),("priority",models.PositiveSmallIntegerField(default=100)),("config",models.JSONField(blank=True,default=dict)),("last_run_at",models.DateTimeField(blank=True,null=True)),("last_result",models.JSONField(blank=True,default=dict))],options={"ordering":["rule_type","priority","code"]}),
        migrations.CreateModel(name="InventoryAgingRebuildBatch",fields=[
            ("id",models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name="ID")),("created_at",models.DateTimeField(auto_now_add=True)),("updated_at",models.DateTimeField(auto_now=True)),("number",models.CharField(max_length=50,unique=True)),("status",models.CharField(choices=[("preview","试算"),("applied","已执行"),("rolled_back","已回滚")],default="preview",max_length=20)),("changes",models.JSONField(blank=True,default=list)),("comparison",models.JSONField(blank=True,default=dict)),("applied_at",models.DateTimeField(blank=True,null=True)),("rolled_back_at",models.DateTimeField(blank=True,null=True)),("created_by",models.ForeignKey(null=True,on_delete=django.db.models.deletion.SET_NULL,related_name="aging_rebuilds_created",to=settings.AUTH_USER_MODEL)),("applied_by",models.ForeignKey(blank=True,null=True,on_delete=django.db.models.deletion.SET_NULL,related_name="aging_rebuilds_applied",to=settings.AUTH_USER_MODEL)),("rolled_back_by",models.ForeignKey(blank=True,null=True,on_delete=django.db.models.deletion.SET_NULL,related_name="aging_rebuilds_rolled_back",to=settings.AUTH_USER_MODEL))],options={"ordering":["-created_at"]}),
    ]
