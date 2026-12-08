from django.db import migrations, models
import django.db.models.deletion


MARKETS = [
    {
        "code": "chinese", "name_zh": "华人市场", "name_it": "Mercato cinese",
        "name_en": "Chinese market", "default_language": "zh", "sort_order": 10,
    },
    {
        "code": "italian", "name_zh": "意大利本地市场", "name_it": "Mercato italiano",
        "name_en": "Italian local market", "default_language": "it", "sort_order": 20,
    },
    {
        "code": "unknown", "name_zh": "未分类", "name_it": "Non classificato",
        "name_en": "Unclassified", "default_language": "zh", "sort_order": 999,
        "system": True,
    },
]


def seed_markets(apps, schema_editor):
    CustomerMarket = apps.get_model("catalog", "CustomerMarket")
    for data in MARKETS:
        CustomerMarket.objects.update_or_create(code=data["code"], defaults=data)


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [("catalog", "0010_customeraddress_multi_purpose")]

    operations = [
        migrations.CreateModel(
            name="CustomerMarket",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("code", models.CharField(max_length=40, unique=True)),
                ("name_zh", models.CharField(max_length=120)),
                ("name_it", models.CharField(blank=True, max_length=120)),
                ("name_en", models.CharField(blank=True, max_length=120)),
                ("default_language", models.CharField(default="zh", max_length=5)),
                ("default_currency", models.CharField(default="EUR", max_length=3)),
                ("sort_order", models.PositiveIntegerField(default=100)),
                ("system", models.BooleanField(default=False)),
                ("active", models.BooleanField(default=True)),
            ],
            options={"ordering": ["sort_order", "code"]},
        ),
        migrations.RunPython(seed_markets, noop_reverse),
        migrations.AlterField(
            model_name="customer",
            name="market",
            field=models.ForeignKey(
                db_column="market", default="unknown", on_delete=django.db.models.deletion.PROTECT,
                related_name="customers", to="catalog.customermarket", to_field="code",
            ),
        ),
    ]
