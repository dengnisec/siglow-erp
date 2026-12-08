from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("integrations", "0011_importbatch_validation_fields"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="WmsOfflineUpload",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("source_upload_id", models.CharField(max_length=80, unique=True)),
                ("warehouse_code", models.CharField(blank=True, db_index=True, max_length=40)),
                ("session_code", models.CharField(max_length=120)),
                ("device_id", models.CharField(max_length=128)),
                ("operator_name", models.CharField(blank=True, max_length=120)),
                ("uploaded_at", models.DateTimeField()),
                ("payload", models.JSONField(default=dict)),
                ("received_at", models.DateTimeField(auto_now_add=True)),
                ("recorded_by", models.ForeignKey(null=True, on_delete=django.db.models.deletion.SET_NULL, to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ["-received_at", "source_upload_id"]},
        ),
    ]
