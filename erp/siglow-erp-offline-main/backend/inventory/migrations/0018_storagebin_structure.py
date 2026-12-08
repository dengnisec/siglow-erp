from django.db import migrations, models

class Migration(migrations.Migration):
    dependencies = [("inventory", "0017_storagebin_map_height_storagebin_map_width_and_more")]
    operations = [
        migrations.AddField(model_name="storagebin", name="aisle_code", field=models.CharField(blank=True, max_length=20)),
        migrations.AddField(model_name="storagebin", name="rack_code", field=models.CharField(blank=True, max_length=20)),
        migrations.AddField(model_name="storagebin", name="position_number", field=models.PositiveSmallIntegerField(blank=True, null=True)),
        migrations.AddIndex(model_name="storagebin", index=models.Index(fields=["zone", "aisle_code", "rack_code", "shelf_level", "position_number"], name="inv_bin_structure_idx")),
        migrations.AddConstraint(model_name="storagebin", constraint=models.CheckConstraint(condition=models.Q(("position_number__isnull", True), ("position_number__gte", 1), _connector="OR"), name="ck_bin_position_positive")),
        migrations.AddConstraint(model_name="storagebin", constraint=models.CheckConstraint(condition=models.Q(("capacity_quantity__isnull", True), ("capacity_quantity__gte", 0), _connector="OR"), name="ck_bin_capacity_nonnegative")),
        migrations.AddConstraint(model_name="storagebin", constraint=models.CheckConstraint(condition=models.Q(("map_x__gte", 0), ("map_x__lte", 100), ("map_y__gte", 0), ("map_y__lte", 100), ("map_width__gt", 0), ("map_width__lte", 100), ("map_height__gt", 0), ("map_height__lte", 100)), name="ck_bin_map_range")),
    ]
