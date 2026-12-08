from django.db import migrations, models
import django.db.models.deletion


def migrate_legacy_rates(apps, schema_editor):
    Policy=apps.get_model("sales","CommissionPolicy")
    Promotion=apps.get_model("sales","Promotion")
    Item=apps.get_model("sales","PromotionItem")
    for promo in Promotion.objects.filter(commission_rate__gt=0).iterator():
        policy,_=Policy.objects.get_or_create(code=f"LEGACY-PROMO-{promo.pk}",version=1,defaults={"name":f"历史促销佣金 {promo.code}","effective_from":promo.start_date,"effective_until":promo.end_date,"commission_rate":promo.commission_rate,"priority":promo.priority,"active":promo.status=="active","notes":"由促销历史佣金率迁移；后续只维护统一佣金政策。","created_by_id":promo.created_by_id})
        promo.commission_policy_id=policy.pk;promo.save(update_fields=["commission_policy"])
    for item in Item.objects.filter(commission_rate__isnull=False).exclude(commission_rate=0).select_related("promotion").iterator():
        promo=item.promotion
        policy,_=Policy.objects.get_or_create(code=f"LEGACY-PROMO-ITEM-{item.pk}",version=1,defaults={"name":f"历史商品促销佣金 {promo.code}","product_id":item.product_id,"effective_from":promo.start_date,"effective_until":promo.end_date,"commission_rate":item.commission_rate,"priority":promo.priority+1,"active":promo.status=="active","notes":"由商品促销历史佣金率迁移；后续只维护统一佣金政策。","created_by_id":promo.created_by_id})
        item.commission_policy_id=policy.pk;item.save(update_fields=["commission_policy"])


class Migration(migrations.Migration):
    dependencies=[("sales","0017_sales_workflow_unified_controls")]
    operations=[
        migrations.AddField(model_name="promotion",name="commission_policy",field=models.ForeignKey(blank=True,help_text="促销只引用版本化佣金政策，不另建佣金规则。",null=True,on_delete=django.db.models.deletion.PROTECT,related_name="promotions",to="sales.commissionpolicy")),
        migrations.AddField(model_name="promotionitem",name="commission_policy",field=models.ForeignKey(blank=True,null=True,on_delete=django.db.models.deletion.PROTECT,related_name="promotion_items",to="sales.commissionpolicy")),
        migrations.AlterField(model_name="promotion",name="commission_rate",field=models.DecimalField(decimal_places=2,default=0,help_text="历史兼容字段；新记录请使用 commission_policy。",max_digits=5)),
        migrations.AlterField(model_name="promotionitem",name="commission_rate",field=models.DecimalField(blank=True,decimal_places=2,help_text="历史兼容字段；新记录请使用 commission_policy。",max_digits=5,null=True)),
        migrations.RunPython(migrate_legacy_rates,migrations.RunPython.noop),
    ]
