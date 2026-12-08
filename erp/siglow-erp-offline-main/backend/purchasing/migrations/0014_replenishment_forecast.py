from django.db import migrations, models
class Migration(migrations.Migration):
 dependencies=[("purchasing","0013_remove_factoryinventorytransaction_document_and_more")]
 operations=[
  migrations.AddField(model_name="replenishmentline",name="average_daily_sales",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
  migrations.AddField(model_name="replenishmentline",name="forecast_days",field=models.PositiveIntegerField(default=0)),
  migrations.AddField(model_name="replenishmentline",name="forecast_demand",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
  migrations.AddField(model_name="replenishmentline",name="reorder_point",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
  migrations.AddField(model_name="replenishmentline",name="effective_target_quantity",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
  migrations.AddField(model_name="replenishmentline",name="backorder_quantity",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
 ]
