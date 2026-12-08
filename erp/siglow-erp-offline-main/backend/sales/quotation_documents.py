from io import BytesIO
import base64
import mimetypes
import re

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Image as ReportImage, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from catalog.product_images import primary_product_image, UnsupportedProductImage


TEXT = {
    "it": {
        "title": "OFFERTA COMMERCIALE", "customer": "Cliente", "vat": "P. IVA",
        "date": "Data", "valid": "Validità", "reference": "Riferimento cliente",
        "sku": "Codice", "description": "Descrizione", "qty": "Quantità", "uom": "U.M.",
        "price": "Prezzo", "discount": "Sconto", "tax": "IVA", "net": "Imponibile",
        "subtotal": "Totale imponibile", "vat_total": "Totale IVA", "total": "Totale",
        "payment": "Condizioni di pagamento", "delivery": "Condizioni di consegna",
        "incoterm": "Incoterm", "notes": "Note", "draft": "BOZZA", "customer_quotation": "OFFERTA CLIENTE",
        "currency": "Valuta", "ship_to": "Destinazione", "terms": "CONDIZIONI COMMERCIALI",
        "prepared": "Preparato da SIGLOW", "accepted": "Accettato dal cliente", "signature": "Nome / Firma", "page": "Pagina",
        "version": "Versione", "print": "Stampa o salva come PDF",
    },
    "en": {
        "title": "COMMERCIAL QUOTATION", "customer": "Customer", "vat": "VAT No.",
        "date": "Date", "valid": "Valid until", "reference": "Customer reference",
        "sku": "SKU", "description": "Description", "qty": "Quantity", "uom": "UOM",
        "price": "Unit price", "discount": "Discount", "tax": "VAT", "net": "Net amount",
        "subtotal": "Subtotal", "vat_total": "VAT total", "total": "Total",
        "payment": "Payment terms", "delivery": "Delivery terms", "incoterm": "Incoterm",
        "notes": "Notes", "draft": "DRAFT", "customer_quotation": "CUSTOMER QUOTATION",
        "currency": "Currency", "ship_to": "Ship to", "terms": "COMMERCIAL TERMS",
        "prepared": "Prepared by SIGLOW", "accepted": "Accepted by Customer", "signature": "Name / Signature", "page": "Page",
        "version": "Version", "print": "Print or save as PDF",
    },
    "zh": {
        "title": "正式报价单", "customer": "客户", "vat": "VAT税号", "date": "报价日期",
        "valid": "有效期至", "reference": "客户参考号", "sku": "货号", "description": "商品描述",
        "qty": "数量", "uom": "单位", "price": "单价", "discount": "折扣", "tax": "VAT",
        "net": "未税金额", "subtotal": "未税合计", "vat_total": "VAT合计", "total": "含税总额",
        "payment": "付款条件", "delivery": "交货条件", "incoterm": "贸易术语",
        "notes": "备注", "draft": "草稿", "customer_quotation": "客户报价",
        "currency": "币种", "ship_to": "收货地址", "terms": "商务条款",
        "prepared": "SIGLOW 制表", "accepted": "客户确认", "signature": "姓名 / 签字", "page": "页码",
        "version": "版本", "print": "打印或另存为 PDF",
    },
}


def _money(value, currency):
    return f"{value:,.2f} {currency}"


def quotation_filename(quotation, extension):
    customer = quotation.customer_name_snapshot or quotation.customer.name
    safe_customer = re.sub(r"[^A-Za-z0-9_-]+", "-", customer).strip("-") or "CUSTOMER"
    return f"SIGLOW_QUOTE_{quotation.number}_V{quotation.version}_{safe_customer}_{quotation.language}.{extension}"


def product_image_asset(product):
    if product.uploaded_image:
        try:
            return {"path": product.uploaded_image.path, "content_type": mimetypes.guess_type(product.uploaded_image.name)[0] or "image/jpeg"}
        except (ValueError, OSError):
            return None
    if product.source_system == "panda" and product.source_id:
        try:
            return primary_product_image(product.source_id)
        except (UnsupportedProductImage, OSError):
            return None
    return None


def product_image_data_uri(product):
    asset = product_image_asset(product)
    if not asset:
        return ""
    try:
        raw = open(asset["path"], "rb").read()
    except OSError:
        return ""
    return f"data:{asset.get('content_type') or 'image/jpeg'};base64,{base64.b64encode(raw).decode('ascii')}"


def build_quotation_pdf(quotation):
    buffer = BytesIO()
    language = quotation.language if quotation.language in TEXT else "en"
    text = TEXT[language]
    font = "Helvetica"
    bold_font = "Helvetica-Bold"
    if language == "zh":
        try:
            pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
            font = bold_font = "STSong-Light"
        except KeyError:
            pass
    styles = getSampleStyleSheet()
    navy = colors.HexColor("#0B2C5F")
    blue = colors.HexColor("#1769D2")
    pale = colors.HexColor("#F2F7FD")
    line_color = colors.HexColor("#D8E2EF")
    normal = ParagraphStyle("QuoteNormal", parent=styles["Normal"], fontName=font, fontSize=8.5, leading=12, textColor=navy)
    small = ParagraphStyle("QuoteSmall", parent=normal, fontSize=7, textColor=colors.HexColor("#667085"))
    title = ParagraphStyle("QuoteTitle", parent=normal, fontName=bold_font, fontSize=21, leading=25, textColor=navy)
    right = ParagraphStyle("QuoteRight", parent=normal, alignment=TA_RIGHT)
    center = ParagraphStyle("QuoteCenter", parent=normal, alignment=TA_CENTER)

    def page(canvas, document):
        canvas.saveState()
        canvas.setFont(font, 7)
        canvas.setStrokeColor(blue)
        canvas.setLineWidth(0.8)
        canvas.line(18 * mm, 14 * mm, 192 * mm, 14 * mm)
        canvas.setFillColor(colors.HexColor("#66758A"))
        canvas.drawString(18 * mm, 9 * mm, f"SIGLOW · {quotation.document_number} · V{quotation.version}")
        canvas.drawRightString(192 * mm, 9 * mm, f"{text['page']} {document.page}")
        if quotation.status in {"draft", "pending_approval"}:
            canvas.setFillColor(colors.Color(0.55, 0.55, 0.55, alpha=0.12))
            canvas.setFont(bold_font, 52)
            canvas.translate(105 * mm, 145 * mm)
            canvas.rotate(35)
            canvas.drawCentredString(0, 0, text["draft"])
        canvas.restoreState()

    doc = SimpleDocTemplate(
        buffer, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
        topMargin=16 * mm, bottomMargin=18 * mm, title=quotation.document_number,
    )
    story = [
        Table([
            [Paragraph("<b>SIGLOW</b><br/><font size='7' color='#66758A'>WHOLESALE ERP</font>", title), Paragraph(f"<b>{text['title']}</b><br/><font size='10'>{quotation.document_number}</font>", right)],
            [Paragraph(text["customer_quotation"], small), Paragraph(f"{text['date']}: {quotation.issue_date} &nbsp;&nbsp; {text['valid']}: {quotation.valid_until or '-'}", right)],
        ], colWidths=[80 * mm, 94 * mm], style=TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 1), (-1, 1), 1.5, blue),
            ("BOTTOMPADDING", (0, 1), (-1, 1), 9),
        ])),
        Spacer(1, 8 * mm),
    ]
    customer_name = quotation.customer_name_snapshot or quotation.customer.name
    meta_rows = [
        [Paragraph(f"<b>{text['customer']}</b><br/><font size='11'><b>{customer_name}</b></font><br/>{quotation.billing_address_snapshot}<br/>{quotation.contact_name or '-'} · {quotation.contact_email or '-'}", normal),
         Paragraph(f"<b>{text['reference']}</b>: {quotation.customer_reference or '-'}<br/><b>{text['incoterm']}</b>: {quotation.incoterm or '-'}<br/><b>{text['currency']}</b>: {quotation.currency}<br/><b>{text['ship_to']}</b>: {quotation.shipping_address_snapshot or '-'}", normal)],
    ]
    if quotation.customer_vat_snapshot:
        meta_rows[0][0] = Paragraph(
            f"<b>{text['customer']}</b><br/>{customer_name}<br/>{quotation.billing_address_snapshot}<br/>{text['vat']}: {quotation.customer_vat_snapshot}", normal
        )
    story.extend([Table(meta_rows, colWidths=[105 * mm, 69 * mm], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), pale), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOX", (0, 0), (-1, -1), 0.5, line_color), ("INNERGRID", (0, 0), (-1, -1), 0.5, line_color),
        ("PADDING", (0, 0), (-1, -1), 9),
    ])), Spacer(1, 7 * mm)])

    rows = [[Paragraph(f"<b>{text['sku']}</b>", center), Paragraph(f"<b>{text['description']}</b>", normal),
             Paragraph(f"<b>{text['qty']}</b>", center), Paragraph(f"<b>{text['uom']}</b>", center),
             Paragraph(f"<b>{text['price']}</b>", right), Paragraph(f"<b>{text['discount']}</b>", right),
             Paragraph(f"<b>{text['tax']}</b>", right), Paragraph(f"<b>{text['net']}</b>", right)]]
    for line in quotation.lines.all():
        description = Paragraph(line.product_name_snapshot or line.description or line.product.name_zh, normal)
        asset = product_image_asset(line.product)
        if asset:
            try:
                image = ReportImage(str(asset["path"]), width=10*mm, height=10*mm, kind="proportional")
                description = Table([[image, description]], colWidths=[12*mm, 37*mm], style=TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0)]))
            except Exception:
                pass
        rows.append([
            Paragraph(line.sku_snapshot or line.product.sku, small),
            description,
            Paragraph(f"{line.quantity:g}", right), Paragraph(line.uom_snapshot or line.product.base_uom, center),
            Paragraph(_money(line.unit_price, quotation.currency), right), Paragraph(f"{line.discount_percent:g}%", right),
            Paragraph(f"{line.vat_rate:g}%", right), Paragraph(_money(line.net_total, quotation.currency), right),
        ])
    table = Table(rows, repeatRows=1, colWidths=[25*mm, 49*mm, 15*mm, 12*mm, 24*mm, 17*mm, 14*mm, 24*mm])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), blue), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), bold_font), ("LINEBELOW", (0, 1), (-1, -1), 0.35, line_color),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("PADDING", (0, 0), (-1, -1), 5),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFD")]),
    ]))
    story.extend([table, Spacer(1, 6 * mm)])
    totals = Table([
        [text["subtotal"], _money(quotation.subtotal, quotation.currency)],
        [text["vat_total"], _money(quotation.vat_total, quotation.currency)],
        [Paragraph(f"<b>{text['total']}</b>", normal), Paragraph(f"<b>{_money(quotation.total, quotation.currency)}</b>", right)],
    ], colWidths=[42 * mm, 37 * mm], hAlign="RIGHT", style=TableStyle([
        ("ALIGN", (1, 0), (1, -1), "RIGHT"), ("FONTNAME", (0, 0), (-1, -1), font),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5), ("LINEABOVE", (0, 2), (-1, 2), 1.2, blue),
        ("BACKGROUND", (0, 2), (-1, 2), pale),
        ("PADDING", (0, 0), (-1, -1), 5),
    ]))
    story.extend([totals, Spacer(1, 7 * mm)])
    terms = [
        (text["payment"], quotation.payment_terms), (text["delivery"], quotation.delivery_terms),
        (text["incoterm"], quotation.incoterm), (text["notes"], quotation.notes),
    ]
    story.extend([Paragraph(f"<b>{text['terms']}</b>", normal), Spacer(1, 2 * mm), Table([
        [Paragraph(f"<b>{label}</b>", normal), Paragraph(value or "-", normal)] for label, value in terms
    ], colWidths=[42 * mm, 132 * mm], style=TableStyle([
        ("GRID", (0, 0), (-1, -1), 0.35, line_color),
        ("BACKGROUND", (0, 0), (0, -1), pale), ("PADDING", (0, 0), (-1, -1), 6),
    ])), Spacer(1, 10 * mm), KeepTogether(Table([
        [Paragraph(f"<b>{text['prepared']}</b>", normal), Paragraph(f"<b>{text['accepted']}</b>", normal)],
        [Paragraph(f"<br/><br/>{text['signature']}: ____________________", small), Paragraph(f"<br/><br/>{text['signature']}: ____________________", small)],
        [Paragraph(f"{text['date']}: ____________________", small), Paragraph(f"{text['date']}: ____________________", small)],
    ], colWidths=[87 * mm, 87 * mm], style=TableStyle([
        ("BOX", (0, 0), (-1, -1), .5, line_color), ("INNERGRID", (0, 0), (-1, -1), .5, line_color),
        ("PADDING", (0, 0), (-1, -1), 8), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ])))])
    doc.build(story, onFirstPage=page, onLaterPages=page)
    buffer.seek(0)
    return buffer


def build_quotation_xlsx(quotation):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Quotation"
    sheet.append(["SIGLOW QUOTATION", quotation.document_number])
    sheet.append(["Customer", quotation.customer_name_snapshot or quotation.customer.name])
    sheet.append(["Customer reference", quotation.customer_reference])
    sheet.append(["Issue date", str(quotation.issue_date), "Valid until", str(quotation.valid_until or "")])
    sheet.append([])
    headers = ["SKU", "EAN", "Description", "Quantity", "UOM", "Unit price", "Discount %", "VAT %", "Net", "VAT", "Gross"]
    sheet.append(headers)
    for cell in sheet[6]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="5B4DE6")
        cell.alignment = Alignment(horizontal="center")
    for line in quotation.lines.all():
        sheet.append([
            line.sku_snapshot or line.product.sku, line.ean_snapshot or line.product.ean,
            line.product_name_snapshot or line.description or line.product.name_zh, float(line.quantity),
            line.uom_snapshot or line.product.base_uom, float(line.unit_price), float(line.discount_percent),
            float(line.vat_rate), float(line.net_total), float(line.vat_amount), float(line.net_total + line.vat_amount),
        ])
    sheet.append([])
    sheet.append(["Subtotal", float(quotation.subtotal), "VAT", float(quotation.vat_total), "Total", float(quotation.total), quotation.currency])
    widths = {"A": 22, "B": 18, "C": 48, "D": 13, "E": 10, "F": 14, "G": 13, "H": 10, "I": 14, "J": 14, "K": 14}
    for column, width in widths.items():
        sheet.column_dimensions[column].width = width
    sheet.freeze_panes = "A7"
    output = BytesIO()
    workbook.save(output)
    output.seek(0)
    return output
