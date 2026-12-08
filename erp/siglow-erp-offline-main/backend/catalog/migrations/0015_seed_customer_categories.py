from django.db import migrations


def seed_customer_categories(apps, schema_editor):
    CustomerCategory = apps.get_model("catalog", "CustomerCategory")
    Customer = apps.get_model("catalog", "Customer")
    definitions = [
        ("DEFAULT", "Default"),
        ("YOLLGO", "YOLLGO"),
        ("GROSSISTI", "Grossisti"),
        ("CASH", "Cash"),
        ("VECCHIO", "Vecchio"),
    ]
    categories = {}
    for code, name in definitions:
        categories[code], _ = CustomerCategory.objects.get_or_create(code=code, defaults={"name": name})
    Customer.objects.filter(category__isnull=True, market_id="chinese").update(category=categories["YOLLGO"])
    Customer.objects.filter(category__isnull=True, market_id="italian").update(category=categories["GROSSISTI"])
    Customer.objects.filter(category__isnull=True).update(category=categories["DEFAULT"])


def unassign_customer_categories(apps, schema_editor):
    apps.get_model("catalog", "Customer").objects.update(category=None)


class Migration(migrations.Migration):
    dependencies = [("catalog", "0014_alter_taxrate_options_customer_credit_currency_and_more")]
    operations = [migrations.RunPython(seed_customer_categories, unassign_customer_categories)]