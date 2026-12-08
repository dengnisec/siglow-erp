from django.db import migrations, models
import django.db.models.deletion

class Migration(migrations.Migration):
    dependencies=[("purchasing","0015_factory_supply_chain_flow")]
    operations=[
        migrations.AddField(model_name="factoryproductionupdate",name="source_stage",field=models.CharField(blank=True,max_length=32)),
        migrations.AddField(model_name="factoryproductionupdate",name="target_stage",field=models.CharField(blank=True,max_length=32)),
        migrations.AddField(model_name="factoryproductionupdate",name="quantity_delta",field=models.DecimalField(decimal_places=3,default=0,max_digits=14)),
        migrations.AddField(model_name="factoryproductionupdate",name="factory_site",field=models.ForeignKey(blank=True,null=True,on_delete=django.db.models.deletion.PROTECT,related_name="production_updates",to="purchasing.supplierfactorysite")),
        migrations.AlterField(model_name="factoryproductiontask",name="status",field=models.CharField(choices=[("pending","未开工"),("in_production","生产中"),("completed","已完工"),("staged","验收待发"),("partially_dispatched","部分发运"),("dispatched","已发运"),("rejected","全部不合格"),("cancelled","已取消")],default="pending",max_length=32)),
        migrations.AlterField(model_name="factoryproductionupdate",name="status",field=models.CharField(choices=[("pending","未开工"),("in_production","生产中"),("completed","已完工"),("staged","验收待发"),("partially_dispatched","部分发运"),("dispatched","已发运"),("rejected","全部不合格"),("cancelled","已取消")],max_length=32)),
    ]
