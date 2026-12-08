from django.db import migrations


def forwards(apps, schema_editor):
    PurchaseOrder = apps.get_model("purchasing", "PurchaseOrder")
    SupplierPI = apps.get_model("purchasing", "SupplierProformaInvoice")
    SupplierPILine = apps.get_model("purchasing", "SupplierProformaInvoiceLine")
    LandedCost = apps.get_model("purchasing", "LandedCost")
    FactoryDocument = apps.get_model("purchasing", "FactoryInventoryDocument")
    ReplenishmentLine = apps.get_model("purchasing", "ReplenishmentLine")
    ReplenishmentAllocation = apps.get_model("purchasing", "ReplenishmentPurchaseAllocation")

    for order in PurchaseOrder.objects.exclude(supplier_pi_number=""):
        record, _ = SupplierPI.objects.get_or_create(
            purchase_order=order,
            number=order.supplier_pi_number,
            revision=1,
            defaults={
                "pi_date": order.supplier_pi_date or order.order_date,
                "currency": order.currency,
                "exchange_rate_to_eur": order.exchange_rate_to_eur,
                "total_amount": sum(line.quantity * line.unit_price for line in order.lines.all()),
                "status": "confirmed" if order.supplier_pi_confirmed else "draft",
                "confirmed_at": order.supplier_confirmed_at if order.supplier_pi_confirmed else None,
                "notes": "Migrated from legacy purchase-order PI fields.",
            },
        )
        for line in order.lines.all():
            SupplierPILine.objects.get_or_create(
                supplier_pi=record,
                purchase_order_line=line,
                defaults={"quantity": line.quantity, "unit_price": line.unit_price},
            )
    for record in LandedCost.objects.exclude(shipment_id=None):
        record.shipments.add(record.shipment_id)
        record.components.filter(currency="EUR", exchange_rate_to_eur=1).update(
            currency=record.currency, exchange_rate_to_eur=record.exchange_rate_to_eur
        )
    for document in FactoryDocument.objects.exclude(purchase_order_id=None):
        document.purchase_orders.add(document.purchase_order_id)
    for line in ReplenishmentLine.objects.exclude(purchase_order_line_id=None):
        quantity = line.adjusted_quantity if line.adjusted_quantity is not None else line.recommended_quantity
        ReplenishmentAllocation.objects.get_or_create(
            replenishment_line=line,
            purchase_order_line_id=line.purchase_order_line_id,
            defaults={"quantity": quantity},
        )


def backwards(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [("purchasing", "0018_replenishmentpurchaseallocation_and_more")]
    operations = [migrations.RunPython(forwards, backwards)]
