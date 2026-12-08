from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("inventory", "0003_pickingline_order_line")]

    operations = [
        migrations.AlterField(
            model_name="inventorylocation",
            name="kind",
            field=models.CharField(
                choices=[
                    ("adjustment", "Inventory adjustment"),
                    ("internal", "\u5185\u90e8\u5e93\u4f4d"),
                    ("supplier", "\u4f9b\u5e94\u5546"),
                    ("customer", "\u5ba2\u6237"),
                    ("transit", "\u5728\u9014"),
                    ("quarantine", "\u51bb\u7ed3"),
                ],
                default="internal",
                max_length=20,
            ),
        )
    ]
