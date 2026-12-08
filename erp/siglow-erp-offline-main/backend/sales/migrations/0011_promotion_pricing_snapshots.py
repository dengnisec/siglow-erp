from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("sales", "0010_promotions_commissions_customer_addresses")]

    operations = [
        migrations.AddField(
            model_name="promotion", name="priority",
            field=models.IntegerField(default=0, help_text="Higher values win when promotions overlap."),
        ),
        migrations.AddField(
            model_name="quotationline", name="applied_promotion",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                    related_name="quotation_lines", to="sales.promotion"),
        ),
        migrations.AddField(
            model_name="quotationline", name="commission_rate",
            field=models.DecimalField(decimal_places=2, default=0, max_digits=5),
        ),
        migrations.AddField(
            model_name="quotationline", name="pricing_trace",
            field=models.JSONField(blank=True, default=dict),
        ),
        migrations.AddField(
            model_name="salesorderline", name="applied_promotion",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                    related_name="sales_order_lines", to="sales.promotion"),
        ),
        migrations.AddField(
            model_name="salesorderline", name="commission_rate",
            field=models.DecimalField(decimal_places=2, default=0, max_digits=5),
        ),
        migrations.AddField(
            model_name="salesorderline", name="pricing_trace",
            field=models.JSONField(blank=True, default=dict),
        ),
    ]
