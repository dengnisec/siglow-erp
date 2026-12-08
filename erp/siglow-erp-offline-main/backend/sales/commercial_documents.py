from io import BytesIO
import re

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


NAVY = colors.HexColor("#0B2C5F")
BLUE = colors.HexColor("#1769D2")
PALE = colors.HexColor("#F2F7FD")
LINE = colors.HexColor("#D8E2EF")
MUTED = colors.HexColor("#66758A")


def _safe(value):
    return re.sub(r"[^A-Za-z0-9_-]+", "-", value or "DOCUMENT").strip("-")


def _styles():
    base = getSampleStyleSheet()
    return {
        "body": ParagraphStyle("DocBody", parent=base["Normal"], fontName="Helvetica", fontSize=8.5, leading=12, textColor=NAVY),
        "small": ParagraphStyle("DocSmall", parent=base["Normal"], fontName="Helvetica", fontSize=7.2, leading=10, textColor=MUTED),
        "title": ParagraphStyle("DocTitle", parent=base["Title"], fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=NAVY),
        "right": ParagraphStyle("DocRight", parent=base["Normal"], fontName="Helvetica", fontSize=8.5, leading=12, alignment=TA_RIGHT, textColor=NAVY),
    }


def _page(canvas, document, number):
    canvas.saveState()
    canvas.setStrokeColor(BLUE)
    canvas.setLineWidth(0.8)
    canvas.line(18 * mm, 14 * mm, 192 * mm, 14 * mm)
    canvas.setFillColor(MUTED)
    canvas.setFont("Helvetica", 7)
    canvas.drawString(18 * mm, 9 * mm, f"SIGLOW · {number}")
    canvas.drawRightString(192 * mm, 9 * mm, f"Page {document.page}")
    canvas.restoreState()


def _header(title, number, date_value, styles):
    return Table([
        [Paragraph("<b>SIGLOW</b><br/><font size='7' color='#66758A'>WHOLESALE ERP</font>", styles["title"]),
         Paragraph(f"<b>{title}</b><br/>{number}<br/>{date_value}", styles["right"])],
    ], colWidths=[92 * mm, 82 * mm], style=TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, 0), 1.6, BLUE),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))


def build_contract_pdf(contract):
    buffer = BytesIO(); styles = _styles()
    quote = contract.quotation
    customer = contract.customer
    story = [_header("SALES CONTRACT", contract.number, contract.start_date, styles), Spacer(1, 7 * mm)]
    story.append(Table([
        [Paragraph("<b>SELLER</b><br/>SIGLOW", styles["body"]),
         Paragraph(f"<b>BUYER</b><br/>{customer.name}<br/>{customer.billing_address or customer.shipping_address}<br/>VAT: {customer.vat_number or '-'}", styles["body"])],
    ], colWidths=[87 * mm, 87 * mm], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE), ("BOX", (0, 0), (-1, -1), .5, LINE),
        ("INNERGRID", (0, 0), (-1, -1), .5, LINE), ("PADDING", (0, 0), (-1, -1), 9), ("VALIGN", (0, 0), (-1, -1), "TOP")
    ])))
    story.extend([Spacer(1, 6 * mm), Paragraph(
        f"This contract is based on quotation <b>{quote.document_number if quote else '-'}</b>. "
        "The buyer confirms the products, quantities, prices and commercial terms listed below.", styles["body"]), Spacer(1, 5 * mm)])
    if quote:
        rows = [["SKU", "DESCRIPTION", "QTY", "UNIT PRICE", "AMOUNT"]]
        for line in quote.lines.all():
            rows.append([line.sku_snapshot or line.product.sku, line.product_name_snapshot or line.description,
                         f"{line.quantity:g}", f"{line.unit_price:,.2f} {quote.currency}", f"{line.net_total:,.2f} {quote.currency}"])
        story.append(Table(rows, repeatRows=1, colWidths=[28*mm, 66*mm, 18*mm, 31*mm, 31*mm], style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), BLUE), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
            ("FONTSIZE", (0, 0), (-1, -1), 7.5), ("GRID", (0, 0), (-1, -1), .35, LINE),
            ("PADDING", (0, 0), (-1, -1), 5), ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("ALIGN", (2, 1), (-1, -1), "RIGHT"),
        ])))
    terms = [
        ["Contract value", f"{contract.contract_value:,.2f} {contract.currency}"],
        ["Payment terms", contract.payment_terms or "-"], ["Delivery terms", contract.delivery_terms or "-"],
        ["Validity", f"{contract.start_date} – {contract.end_date or 'open'}"], ["Notes", contract.notes or "-"],
    ]
    story.extend([Spacer(1, 6 * mm), Table(terms, colWidths=[42*mm,132*mm], style=TableStyle([
        ("BACKGROUND", (0, 0), (0, -1), PALE), ("GRID", (0, 0), (-1, -1), .35, LINE),
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"), ("FONTNAME", (1, 0), (1, -1), "Helvetica"),
        ("FONTSIZE", (0, 0), (-1, -1), 8), ("PADDING", (0, 0), (-1, -1), 6),
    ])), Spacer(1, 12 * mm), KeepTogether(Table([
        ["For the Seller", "For the Buyer"], ["\n\n____________________________", "\n\n____________________________"],
    ], colWidths=[87*mm,87*mm], style=TableStyle([("FONTNAME",(0,0),(-1,-1),"Helvetica"),("FONTSIZE",(0,0),(-1,-1),8)])))])
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=18*mm, rightMargin=18*mm, topMargin=15*mm, bottomMargin=18*mm)
    doc.build(story, onFirstPage=lambda c,d:_page(c,d,contract.number), onLaterPages=lambda c,d:_page(c,d,contract.number))
    buffer.seek(0); return buffer


def build_commercial_invoice_pdf(invoice):
    buffer = BytesIO(); styles = _styles()
    story = [_header("COMMERCIAL INVOICE", invoice.number, invoice.issue_date, styles), Spacer(1, 7 * mm)]
    story.append(Table([
        [Paragraph("<b>EXPORTER</b><br/>SIGLOW", styles["body"]),
         Paragraph(f"<b>CONSIGNEE</b><br/>{invoice.customer_name_snapshot}<br/>{invoice.shipping_address_snapshot}<br/>VAT: {invoice.customer_vat_snapshot or '-'}", styles["body"])],
        [Paragraph(f"<b>QUOTATION</b><br/>{invoice.quotation.document_number}", styles["body"]),
         Paragraph(f"<b>INCOTERM</b><br/>{invoice.incoterm or '-'}<br/><b>PAYMENT</b><br/>{invoice.payment_terms or '-'}", styles["body"])],
    ], colWidths=[87*mm,87*mm], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE), ("GRID", (0, 0), (-1, -1), .5, LINE),
        ("PADDING", (0, 0), (-1, -1), 8), ("VALIGN", (0, 0), (-1, -1), "TOP")
    ])))
    rows = [["SKU", "DESCRIPTION", "QTY", "UOM", "UNIT PRICE", "NET"]]
    for line in invoice.lines.all():
        rows.append([line.sku_snapshot, line.description, f"{line.quantity:g}", line.uom_snapshot,
                     f"{line.unit_price:,.2f}", f"{line.net_total:,.2f}"])
    story.extend([Spacer(1, 6*mm), Table(rows, repeatRows=1, colWidths=[27*mm,63*mm,18*mm,15*mm,25*mm,26*mm], style=TableStyle([
        ("BACKGROUND",(0,0),(-1,0),BLUE),("TEXTCOLOR",(0,0),(-1,0),colors.white),
        ("FONTNAME",(0,0),(-1,0),"Helvetica-Bold"),("FONTNAME",(0,1),(-1,-1),"Helvetica"),
        ("FONTSIZE",(0,0),(-1,-1),7.5),("GRID",(0,0),(-1,-1),.35,LINE),("PADDING",(0,0),(-1,-1),5),
        ("ALIGN",(2,1),(-1,-1),"RIGHT"),("VALIGN",(0,0),(-1,-1),"TOP")
    ])), Spacer(1, 5*mm)])
    story.append(Table([
        ["Subtotal", f"{invoice.subtotal:,.2f} {invoice.currency}"],
        ["VAT", f"{invoice.vat_total:,.2f} {invoice.currency}"],
        ["TOTAL", f"{invoice.total:,.2f} {invoice.currency}"],
    ], colWidths=[42*mm,38*mm], hAlign="RIGHT", style=TableStyle([
        ("FONTNAME",(0,0),(-1,-2),"Helvetica"),("FONTNAME",(0,-1),(-1,-1),"Helvetica-Bold"),
        ("ALIGN",(1,0),(1,-1),"RIGHT"),("LINEABOVE",(0,-1),(-1,-1),1,BLUE),("PADDING",(0,0),(-1,-1),5)
    ])))
    story.extend([Spacer(1, 6*mm), Paragraph("This commercial invoice is a trade/shipping document and is not an Italian SDI tax invoice.", styles["small"])])
    doc=SimpleDocTemplate(buffer,pagesize=A4,leftMargin=18*mm,rightMargin=18*mm,topMargin=15*mm,bottomMargin=18*mm)
    doc.build(story,onFirstPage=lambda c,d:_page(c,d,invoice.number),onLaterPages=lambda c,d:_page(c,d,invoice.number))
    buffer.seek(0); return buffer


def build_credit_note_pdf(credit_note):
    buffer = BytesIO(); styles = _styles()
    story = [_header("CREDIT NOTE", credit_note.number, credit_note.issue_date, styles), Spacer(1, 7 * mm)]
    story.append(Table([
        [Paragraph("<b>SELLER</b><br/>SIGLOW", styles["body"]),
         Paragraph(
             f"<b>CUSTOMER</b><br/>{credit_note.customer.name}<br/>"
             f"VAT: {credit_note.customer.vat_number or '-'}", styles["body"]
         )],
        [Paragraph(f"<b>ORIGINAL INVOICE</b><br/>{credit_note.invoice.number}", styles["body"]),
         Paragraph(f"<b>RETURN</b><br/>{credit_note.sales_return.number}", styles["body"])],
    ], colWidths=[87*mm, 87*mm], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE), ("GRID", (0, 0), (-1, -1), .5, LINE),
        ("PADDING", (0, 0), (-1, -1), 8), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ])))
    rows = [["SKU", "DESCRIPTION", "QTY", "UNIT PRICE", "NET", "VAT"]]
    for line in credit_note.lines.all():
        rows.append([
            line.product.sku, line.description, f"{line.quantity:g}", f"{line.unit_price:,.2f}",
            f"{line.net_total:,.2f}", f"{line.vat_amount:,.2f}",
        ])
    story.extend([Spacer(1, 6*mm), Table(rows, repeatRows=1, colWidths=[28*mm,58*mm,17*mm,26*mm,24*mm,21*mm], style=TableStyle([
        ("BACKGROUND",(0,0),(-1,0),BLUE), ("TEXTCOLOR",(0,0),(-1,0),colors.white),
        ("FONTNAME",(0,0),(-1,0),"Helvetica-Bold"), ("FONTNAME",(0,1),(-1,-1),"Helvetica"),
        ("FONTSIZE",(0,0),(-1,-1),7.5), ("GRID",(0,0),(-1,-1),.35,LINE),
        ("PADDING",(0,0),(-1,-1),5), ("ALIGN",(2,1),(-1,-1),"RIGHT"),
    ])), Spacer(1, 5*mm)])
    story.append(Table([
        ["Net credit", f"{credit_note.subtotal:,.2f} {credit_note.currency}"],
        ["VAT credit", f"{credit_note.vat_total:,.2f} {credit_note.currency}"],
        ["TOTAL CREDIT", f"{credit_note.total:,.2f} {credit_note.currency}"],
    ], colWidths=[42*mm,38*mm], hAlign="RIGHT", style=TableStyle([
        ("FONTNAME",(0,0),(-1,-2),"Helvetica"), ("FONTNAME",(0,-1),(-1,-1),"Helvetica-Bold"),
        ("ALIGN",(1,0),(1,-1),"RIGHT"), ("LINEABOVE",(0,-1),(-1,-1),1,BLUE),
        ("PADDING",(0,0),(-1,-1),5),
    ])))
    story.extend([Spacer(1, 6*mm), Paragraph(f"Reason: {credit_note.reason}", styles["small"])])
    doc=SimpleDocTemplate(buffer,pagesize=A4,leftMargin=18*mm,rightMargin=18*mm,topMargin=15*mm,bottomMargin=18*mm)
    doc.build(story,onFirstPage=lambda c,d:_page(c,d,credit_note.number),onLaterPages=lambda c,d:_page(c,d,credit_note.number))
    buffer.seek(0); return buffer


def commercial_filename(kind, number, customer):
    return f"SIGLOW_{kind}_{_safe(number)}_{_safe(customer)}.pdf"
