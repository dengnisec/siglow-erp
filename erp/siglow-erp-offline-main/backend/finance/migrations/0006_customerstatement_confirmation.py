from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("finance", "0005_alter_commissionsettlementline_line_kind"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="customerstatement",
            name="confirmed_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="customerstatement",
            name="confirmed_by",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="confirmed_customer_statements", to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name="customerstatement",
            name="confirmation_note",
            field=models.TextField(blank=True),
        ),
        migrations.AddField(
            model_name="customerstatement",
            name="confirmation_reference",
            field=models.CharField(blank=True, max_length=120),
        ),
        migrations.AlterField(
            model_name="customerstatement",
            name="status",
            field=models.CharField(
                choices=[
                    ("draft", "草稿"), ("reviewed", "已复核"), ("queued", "待发送"),
                    ("sent", "已发送"), ("confirmed", "客户已确认"),
                    ("disputed", "有争议"), ("void", "已作废"),
                ],
                db_index=True, default="draft", max_length=20,
            ),
        ),
    ]
