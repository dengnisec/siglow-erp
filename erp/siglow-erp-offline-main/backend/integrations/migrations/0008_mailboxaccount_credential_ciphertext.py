from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("integrations", "0007_mailboxaccount_default_outbound_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="mailboxaccount",
            name="credential_ciphertext",
            field=models.TextField(blank=True),
        ),
    ]
