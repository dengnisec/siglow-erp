from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("inventory", "0023_salesreturn_responsibility_code_and_more")]
    operations = [migrations.AddField(model_name="pickinglist", name="priority", field=models.PositiveSmallIntegerField(default=3, help_text="1 最高，5 最低"))]
