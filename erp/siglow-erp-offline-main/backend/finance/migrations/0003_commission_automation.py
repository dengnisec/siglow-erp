from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("sales", "0011_promotion_pricing_snapshots"),
        ("finance", "0002_payables_assets_cashbook"),
    ]

    operations = [
        migrations.AlterField(
            model_name="commissionsettlement", name="status",
            field=models.CharField(
                choices=[("draft", "草稿"), ("approved", "已审核"), ("paid", "已支付"), ("reversed", "已冲销")],
                default="draft", max_length=20,
            ),
        ),
        migrations.AddField(model_name="commissionsettlement", name="approved_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="commissionsettlement", name="paid_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="commissionsettlement", name="payment_reference", field=models.CharField(blank=True, max_length=120)),
        migrations.AddField(model_name="commissionsettlement", name="reversal_reason", field=models.TextField(blank=True)),
        migrations.AddField(model_name="commissionsettlement", name="reversed_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(
            model_name="commissionsettlement", name="paid_by",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                    related_name="commission_settlements_paid", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name="commissionsettlement", name="reversed_by",
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                                    related_name="commission_settlements_reversed", to=settings.AUTH_USER_MODEL),
        ),
        migrations.CreateModel(
            name="CommissionSettlementLine",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("sales_amount", models.DecimalField(decimal_places=2, max_digits=16)),
                ("commission_rate", models.DecimalField(decimal_places=2, default=0, max_digits=5)),
                ("commission_amount", models.DecimalField(decimal_places=2, default=0, max_digits=16)),
                ("commission_source", models.CharField(default="product", max_length=30)),
                ("promotion_code", models.CharField(blank=True, max_length=40)),
                ("invoice_line", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                                                   related_name="commission_lines", to="sales.salesinvoiceline")),
                ("payment_allocation", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,
                                                         related_name="commission_lines", to="sales.paymentallocation")),
                ("settlement", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                                                  related_name="lines", to="finance.commissionsettlement")),
            ],
            options={
                "ordering": ["payment_allocation__receipt__payment_date", "invoice_line__invoice__number", "id"],
            },
        ),
        migrations.AddConstraint(
            model_name="commissionsettlementline",
            constraint=models.UniqueConstraint(
                fields=("settlement", "payment_allocation", "invoice_line"),
                name="uq_commission_settlement_allocation_line",
            ),
        ),
    ]
