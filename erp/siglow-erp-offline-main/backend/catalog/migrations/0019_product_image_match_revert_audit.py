from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("catalog", "0018_sync_panda_product_categories"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="productimagematchbatch",
            name="reverted_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="productimagematchbatch",
            name="reverted_by",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="reverted_product_image_match_batches", to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name="productimagematchitem",
            name="applied_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="productimagematchitem",
            name="applied_uploaded_image_name",
            field=models.CharField(blank=True, max_length=500),
        ),
        migrations.AddField(
            model_name="productimagematchitem",
            name="previous_uploaded_image_name",
            field=models.CharField(blank=True, max_length=500),
        ),
        migrations.AddField(
            model_name="productimagematchitem",
            name="reverted_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AlterField(
            model_name="productimagematchbatch",
            name="status",
            field=models.CharField(
                choices=[
                    ("review", "待复核"), ("applied", "已应用"),
                    ("reverted", "已撤销"), ("cancelled", "已取消"),
                ],
                default="review", max_length=20,
            ),
        ),
        migrations.AlterField(
            model_name="productimagematchitem",
            name="status",
            field=models.CharField(
                choices=[
                    ("matched", "已匹配"), ("ambiguous", "匹配不唯一"),
                    ("unmatched", "未匹配"), ("applied", "已应用"),
                    ("reverted", "已撤销"), ("skipped", "已跳过"),
                ],
                default="unmatched", max_length=20,
            ),
        ),
    ]
