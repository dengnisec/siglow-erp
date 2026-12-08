from django.db import migrations, models
import django.db.models.deletion


def backfill(apps, schema_editor):
    PI=apps.get_model("purchasing","SupplierProformaInvoice")
    for pi in PI.objects.exclude(purchase_order_id=None).iterator():
        pi.purchase_orders.add(pi.purchase_order_id)


class Migration(migrations.Migration):
    dependencies=[("purchasing","0019_backfill_procurement_relationships")]
    operations=[
        migrations.AlterModelOptions(name="supplierproformainvoice", options={"ordering": ["-pi_date", "number", "-revision", "-id"]}),
        migrations.AlterField(model_name="supplierproformainvoice",name="purchase_order",field=models.ForeignKey(blank=True,null=True,on_delete=django.db.models.deletion.PROTECT,related_name="legacy_supplier_proformas",to="purchasing.purchaseorder")),
        migrations.AddField(model_name="supplierproformainvoice",name="purchase_orders",field=models.ManyToManyField(blank=True,related_name="supplier_proformas",to="purchasing.purchaseorder")),
        migrations.RemoveConstraint(model_name="supplierproformainvoice",name="uq_supplier_pi_order_number_revision"),
        migrations.AddConstraint(model_name="supplierproformainvoice",constraint=models.UniqueConstraint(fields=("number","revision"),name="uq_supplier_pi_number_revision")),
        migrations.RunPython(backfill,migrations.RunPython.noop),
    ]
