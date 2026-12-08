from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("integrations", "0010_importedtradedocument_importedtradedocumentline_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="importbatch",
            name="detected_template",
            field=models.CharField(blank=True, max_length=40),
        ),
        migrations.AddField(
            model_name="importbatch",
            name="file_sha256",
            field=models.CharField(blank=True, db_index=True, max_length=64),
        ),
        migrations.AddField(
            model_name="importbatch",
            name="validation_error",
            field=models.TextField(blank=True),
        ),
    ]
