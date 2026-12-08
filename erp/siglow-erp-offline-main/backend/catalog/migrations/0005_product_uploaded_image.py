from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("catalog", "0004_product_procurement_stock_fields")]

    operations = [
        migrations.AddField(
            model_name="product",
            name="uploaded_image",
            field=models.FileField(blank=True, upload_to="products/%Y/%m/"),
        ),
    ]
