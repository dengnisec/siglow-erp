from django.db import migrations, models
import django.db.models.deletion


SYSTEM_PURPOSES = {
    "IN-TRANSIT": "采购及物流在途库存",
    "QUALITY-HOLD": "质量异常冻结与复核",
    "RETURN-INSPECTION": "销售退货收货待检",
    "RETURN-DAMAGED": "退货残损隔离",
    "RETURN-REPACKAGE": "退货重新包装",
    "RETURN-REPAIR": "退货维修处理",
    "SCRAP": "报废调整",
    "SUPPLIER-RETURNS": "退供应商暂存",
    "CUSTOMER-RETURNS": "客户退货虚拟来源",
    "INVENTORY-ADJUSTMENT": "盘点差异调整",
}


def mark_system_locations(apps, schema_editor):
    Location = apps.get_model("inventory", "InventoryLocation")
    for code, purpose in SYSTEM_PURPOSES.items():
        Location.objects.filter(code=code).update(system_managed=True)
        Location.objects.filter(code=code, purpose="").update(purpose=purpose)


class Migration(migrations.Migration):
    dependencies = [("inventory", "0018_storagebin_structure")]
    operations = [
        migrations.AddField(model_name="inventorylocation", name="purpose", field=models.CharField(blank=True, max_length=240)),
        migrations.AddField(model_name="inventorylocation", name="parent_location", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="child_locations", to="inventory.inventorylocation")),
        migrations.AddField(model_name="inventorylocation", name="system_managed", field=models.BooleanField(default=False)),
        migrations.AddField(model_name="inventorylocation", name="display_order", field=models.PositiveIntegerField(default=0)),
        migrations.AddField(model_name="inventorylocation", name="map_x", field=models.DecimalField(decimal_places=2, default=0, max_digits=8)),
        migrations.AddField(model_name="inventorylocation", name="map_y", field=models.DecimalField(decimal_places=2, default=0, max_digits=8)),
        migrations.AddField(model_name="inventorylocation", name="map_width", field=models.DecimalField(decimal_places=2, default=20, max_digits=8)),
        migrations.AddField(model_name="inventorylocation", name="map_height", field=models.DecimalField(decimal_places=2, default=15, max_digits=8)),
        migrations.AddField(model_name="inventorylocation", name="map_color", field=models.CharField(default="#E8EEF8", max_length=20)),
        migrations.AddField(model_name="warehousezone", name="description", field=models.CharField(blank=True, max_length=240)),
        migrations.AddField(model_name="warehousezone", name="display_order", field=models.PositiveIntegerField(default=0)),
        migrations.AddField(model_name="warehousezone", name="map_x", field=models.DecimalField(decimal_places=2, default=0, max_digits=8)),
        migrations.AddField(model_name="warehousezone", name="map_y", field=models.DecimalField(decimal_places=2, default=0, max_digits=8)),
        migrations.AddField(model_name="warehousezone", name="map_width", field=models.DecimalField(decimal_places=2, default=30, max_digits=8)),
        migrations.AddField(model_name="warehousezone", name="map_height", field=models.DecimalField(decimal_places=2, default=30, max_digits=8)),
        migrations.AddField(model_name="warehousezone", name="map_color", field=models.CharField(default="#DDE7F7", max_length=20)),
        migrations.CreateModel(
            name="WarehouseRack",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("aisle_code", models.CharField(max_length=20)),
                ("code", models.CharField(max_length=20)),
                ("name", models.CharField(blank=True, max_length=120)),
                ("orientation", models.CharField(choices=[("horizontal", "横向"), ("vertical", "纵向")], default="horizontal", max_length=20)),
                ("active", models.BooleanField(default=True)),
                ("display_order", models.PositiveIntegerField(default=0)),
                ("levels", models.PositiveSmallIntegerField(default=4)),
                ("map_x", models.DecimalField(decimal_places=2, default=5, max_digits=8)),
                ("map_y", models.DecimalField(decimal_places=2, default=5, max_digits=8)),
                ("map_width", models.DecimalField(decimal_places=2, default=20, max_digits=8)),
                ("map_height", models.DecimalField(decimal_places=2, default=8, max_digits=8)),
                ("zone", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="racks", to="inventory.warehousezone")),
            ],
            options={"ordering": ["zone__location__code", "zone__display_order", "aisle_code", "display_order", "code"]},
        ),
        migrations.AddConstraint(model_name="warehouserack", constraint=models.UniqueConstraint(fields=("zone", "aisle_code", "code"), name="uq_rack_zone_aisle_code")),
        migrations.AddField(model_name="storagebin", name="rack", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name="bins", to="inventory.warehouserack")),
        migrations.RunPython(mark_system_locations, migrations.RunPython.noop),
    ]