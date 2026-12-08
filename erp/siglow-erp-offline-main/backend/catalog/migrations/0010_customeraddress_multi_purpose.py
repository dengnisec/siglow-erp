from django.db import migrations, models


def populate_address_purposes(apps, schema_editor):
    CustomerAddress = apps.get_model("catalog", "CustomerAddress")
    for address in CustomerAddress.objects.all().iterator():
        purpose = address.address_type or "shipping"
        address.purposes = [purpose]
        address.default_purposes = [purpose] if address.is_default else []
        address.save(update_fields=["purposes", "default_purposes"])


def restore_legacy_fields(apps, schema_editor):
    CustomerAddress = apps.get_model("catalog", "CustomerAddress")
    for address in CustomerAddress.objects.all().iterator():
        purposes = address.purposes or ["shipping"]
        address.address_type = purposes[0]
        address.is_default = bool(address.default_purposes)
        address.save(update_fields=["address_type", "is_default"])


class Migration(migrations.Migration):
    dependencies = [("catalog", "0009_labeltemplate_productimagematchbatch_and_more")]

    operations = [
        migrations.AddField(
            model_name="customeraddress",
            name="purposes",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="customeraddress",
            name="default_purposes",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.RunPython(populate_address_purposes, restore_legacy_fields),
        migrations.AlterModelOptions(
            name="customeraddress",
            options={"ordering": ["customer__code", "code"]},
        ),
    ]
