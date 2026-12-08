import hashlib
from io import BytesIO

from django.db import transaction
from django.db.models import Max
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .models import SalesInvoiceDocument


def invoice_snapshot(invoice):
    return {
        "number": invoice.number,
        "invoice_date": invoice.invoice_date.isoformat(),
        "due_date": invoice.due_date.isoformat() if invoice.due_date else None,
        "currency": invoice.currency,
        "exchange_rate_to_eur": str(invoice.exchange_rate_to_eur),
        "customer": {
            "code": invoice.customer.code,
            "name": invoice.customer.name,
            "vat_number": invoice.customer.vat_number,
            "fiscal_code": invoice.customer.fiscal_code,
            "billing_address": invoice.customer.billing_address,
            "recipient_code": invoice.customer.recipient_code,
            "pec": invoice.customer.pec,
        },
        "lines": [{
            "sku": line.product.sku if line.product else "",
            "description": line.description,
            "quantity": str(line.quantity),
            "unit_price": str(line.unit_price),
            "discount_percent": str(line.discount_percent),
            "vat_rate": str(line.vat_rate),
            "net_total": str(line.net_total),
            "vat_amount": str(line.vat_amount),
        } for line in invoice.lines.select_related("product")],
        "subtotal": str(invoice.subtotal),
        "vat_total": str(invoice.vat_total),
        "total": str(invoice.total),
    }


def build_invoice_xlsx(snapshot):
    workbook = Workbook(); sheet = workbook.active; sheet.title = "Invoice"
    sheet.append(["SIGLOW SALES INVOICE", snapshot["number"]])
    sheet.append(["Customer", f"{snapshot['customer']['code']} · {snapshot['customer']['name']}"])
    sheet.append(["VAT", snapshot["customer"]["vat_number"]]); sheet.append(["Address", snapshot["customer"]["billing_address"]])
    sheet.append(["Invoice date", snapshot["invoice_date"]]); sheet.append(["Due date", snapshot["due_date"] or ""])
    sheet.append(["Currency", snapshot["currency"]]); sheet.append([])
    sheet.append(["SKU", "Description", "Quantity", "Unit price", "Discount %", "VAT %", "Net", "VAT"])
    for line in snapshot["lines"]:
        sheet.append([line["sku"], line["description"], line["quantity"], line["unit_price"], line["discount_percent"], line["vat_rate"], line["net_total"], line["vat_amount"]])
    sheet.append([]); sheet.append(["Subtotal", snapshot["subtotal"]]); sheet.append(["VAT", snapshot["vat_total"]]); sheet.append(["TOTAL", snapshot["total"]])
    for cell in sheet[1]: cell.font=Font(bold=True,color="FFFFFF"); cell.fill=PatternFill("solid",fgColor="4F46E5")
    for column,width in zip("ABCDEFGH",[18,42,14,16,14,12,16,16]): sheet.column_dimensions[column].width=width
    output=BytesIO(); workbook.save(output); return output.getvalue()


def build_invoice_pdf(snapshot):
    output=BytesIO(); styles=getSampleStyleSheet()
    document=SimpleDocTemplate(output,pagesize=A4,leftMargin=28,rightMargin=28,topMargin=28,bottomMargin=28)
    story=[Paragraph(f"SIGLOW SALES INVOICE {snapshot['number']}",styles["Title"]),Spacer(1,8)]
    customer=snapshot["customer"]
    story.append(Paragraph(f"Customer: {customer['code']} · {customer['name']}　VAT: {customer['vat_number'] or customer['fiscal_code'] or '-'}",styles["Normal"]))
    story.append(Paragraph(f"Billing address: {customer['billing_address'] or '-'}",styles["Normal"]))
    story.append(Paragraph(f"Invoice date: {snapshot['invoice_date']}　Due: {snapshot['due_date'] or '-'}　Currency: {snapshot['currency']}",styles["Normal"]));story.append(Spacer(1,8))
    data=[["SKU","Description","Qty","Unit price","Disc.%","VAT%","Net","VAT"]]
    data.extend([[line["sku"],line["description"],line["quantity"],line["unit_price"],line["discount_percent"],line["vat_rate"],line["net_total"],line["vat_amount"]] for line in snapshot["lines"]])
    table=Table(data,repeatRows=1,colWidths=[54,150,42,55,44,40,55,48])
    table.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#4F46E5")),("TEXTCOLOR",(0,0),(-1,0),colors.white),("FONTSIZE",(0,0),(-1,-1),7),("GRID",(0,0),(-1,-1),.25,colors.HexColor("#CBD5E1")),("VALIGN",(0,0),(-1,-1),"TOP")]))
    story.extend([table,Spacer(1,8),Paragraph(f"Subtotal: {snapshot['subtotal']}　VAT: {snapshot['vat_total']}　TOTAL: {snapshot['total']} {snapshot['currency']}",styles["Heading3"])])
    document.build(story);return output.getvalue()


@transaction.atomic
def archive_invoice_document(invoice, kind, actor):
    existing = invoice.document_archives.filter(kind=kind).order_by("-version").first()
    if existing:
        return existing
    snapshot=invoice_snapshot(invoice)
    content=build_invoice_pdf(snapshot) if kind==SalesInvoiceDocument.Kind.PDF else build_invoice_xlsx(snapshot)
    version=(invoice.document_archives.filter(kind=kind).aggregate(value=Max("version"))["value"] or 0)+1
    extension="pdf" if kind==SalesInvoiceDocument.Kind.PDF else "xlsx"
    content_type="application/pdf" if kind==SalesInvoiceDocument.Kind.PDF else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return SalesInvoiceDocument.objects.create(
        invoice=invoice,kind=kind,version=version,filename=f"INVOICE-{invoice.number}-V{version}.{extension}",
        content_type=content_type,content=content,sha256=hashlib.sha256(content).hexdigest(),snapshot=snapshot,generated_by=actor,
    )
