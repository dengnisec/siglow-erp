import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("integrations", "0001_initial"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="SourceSnapshot",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("source_type", models.CharField(choices=[("panda", "PANDA SQLite"), ("archive", "SIGLOW ARCHIVIO")], max_length=20)),
                ("source_path", models.TextField()),
                ("source_modified_at", models.DateTimeField(blank=True, null=True)),
                ("source_size", models.BigIntegerField(default=0)),
                ("source_sha256", models.CharField(blank=True, max_length=64)),
                ("status", models.CharField(choices=[("staging", "暂存中"), ("complete", "暂存完成"), ("partial", "部分完成"), ("failed", "失败")], default="staging", max_length=20)),
                ("total_records", models.PositiveIntegerField(default=0)),
                ("matched_records", models.PositiveIntegerField(default=0)),
                ("warning_records", models.PositiveIntegerField(default=0)),
                ("error_records", models.PositiveIntegerField(default=0)),
                ("diagnostics", models.JSONField(default=dict)),
                ("created_by", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.CreateModel(
            name="SourceRecord",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("record_type", models.CharField(db_index=True, max_length=40)),
                ("external_key", models.CharField(max_length=255)),
                ("source_sheet", models.CharField(blank=True, max_length=120)),
                ("row_number", models.PositiveIntegerField(default=0)),
                ("raw_data", models.JSONField(default=dict)),
                ("normalized_data", models.JSONField(default=dict)),
                ("match_status", models.CharField(choices=[("matched", "已匹配"), ("unmatched", "未匹配"), ("ambiguous", "匹配不唯一"), ("not_applicable", "无需匹配"), ("error", "错误")], max_length=20)),
                ("matched_model", models.CharField(blank=True, max_length=80)),
                ("matched_object_id", models.CharField(blank=True, max_length=80)),
                ("warnings", models.JSONField(default=list)),
                ("errors", models.JSONField(default=list)),
                ("snapshot", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="records", to="integrations.sourcesnapshot")),
            ],
            options={"ordering": ["snapshot_id", "record_type", "source_sheet", "row_number", "id"]},
        ),
        migrations.AddConstraint(
            model_name="sourcerecord",
            constraint=models.UniqueConstraint(fields=("snapshot", "record_type", "external_key", "source_sheet", "row_number"), name="uq_source_snapshot_record"),
        ),
    ]
