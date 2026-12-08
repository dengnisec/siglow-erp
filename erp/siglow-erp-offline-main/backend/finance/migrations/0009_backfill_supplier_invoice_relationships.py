from django.db import migrations


def forwards(apps, schema_editor):
    SupplierInvoice = apps.get_model("finance", "SupplierInvoice")
    for invoice in SupplierInvoice.objects.all():
        if invoice.purchase_order_id:
            invoice.purchase_orders.add(invoice.purchase_order_id)
        if invoice.inbound_receipt_id:
            invoice.inbound_receipts.add(invoice.inbound_receipt_id)
        if invoice.logistics_charge_id:
            invoice.logistics_charges.add(invoice.logistics_charge_id)


def backwards(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [("finance", "0008_remove_supplierinvoice_uq_supplier_invoice_receipt_po_and_more")]
    operations = [migrations.RunPython(forwards, backwards)]
