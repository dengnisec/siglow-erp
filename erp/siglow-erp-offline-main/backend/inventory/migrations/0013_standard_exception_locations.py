from django.db import migrations


STANDARD_LOCATIONS = [
    ("QUALITY-HOLD", "质量冻结区", "quarantine"),
    ("RETURN-INSPECTION", "销售退货待检区", "quarantine"),
    ("RETURN-DAMAGED", "销售退货残损区", "quarantine"),
    ("RETURN-REPACKAGE", "退货重新包装区", "quarantine"),
    ("RETURN-REPAIR", "退货维修区", "quarantine"),
    ("SCRAP", "报废调整库位", "adjustment"),
    ("SUPPLIER-RETURNS", "退供应商虚拟库位", "supplier"),
    ("CUSTOMER-RETURNS", "客户退货虚拟库位", "customer"),
]


def create_standard_locations(apps, schema_editor):
    Location = apps.get_model("inventory", "InventoryLocation")
    for code, name, kind in STANDARD_LOCATIONS:
        Location.objects.update_or_create(code=code, defaults={"name": name, "kind": kind, "active": True})


def remove_standard_locations(apps, schema_editor):
    # 历史流水可能已经引用这些库位，结构回滚时保留数据更安全。
    pass


class Migration(migrations.Migration):
    dependencies = [("inventory", "0012_inventory_hold_retail_return_workflow")]
    operations = [migrations.RunPython(create_standard_locations, remove_standard_locations)]
