from django.db import migrations, models
import django.db.models.deletion
class Migration(migrations.Migration):
    dependencies=[("inventory","0020_stockmovement_expiry_date")]
    operations=[
      migrations.CreateModel(name="WarehouseLayoutElement",fields=[
        ("id",models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name="ID")),("created_at",models.DateTimeField(auto_now_add=True)),("updated_at",models.DateTimeField(auto_now=True)),
        ("code",models.CharField(max_length=80)),("element_type",models.CharField(choices=[("passage","通道"),("pillar","柱子")],max_length=20)),
        ("aisle_code",models.CharField(blank=True,max_length=20)),("zone_code",models.CharField(blank=True,max_length=20)),("shelf_level",models.PositiveSmallIntegerField(default=1)),("position_number",models.PositiveSmallIntegerField(default=1)),
        ("display_order",models.PositiveIntegerField(default=0)),("source_reference",models.CharField(blank=True,max_length=120)),
        ("location",models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,related_name="layout_elements",to="inventory.inventorylocation")),
      ],options={"ordering":["display_order","code"]}),
      migrations.AddConstraint(model_name="warehouselayoutelement",constraint=models.UniqueConstraint(fields=("location","code"),name="uq_layout_element_location_code")),
    ]
