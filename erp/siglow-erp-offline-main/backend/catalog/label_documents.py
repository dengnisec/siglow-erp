from io import BytesIO

from reportlab.graphics import renderPDF
from reportlab.graphics.barcode import code128
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas


def _font_name():
    name = "STSong-Light"
    if name not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(UnicodeCIDFont(name))
    return name


def render_product_labels(products, columns=2, rows=5, copies=1, template=None):
    if template:
        columns, rows, copies = template.columns, template.rows, template.copies
    columns = max(1, min(int(columns), 4))
    rows = max(1, min(int(rows), 10))
    copies = max(1, min(int(copies), 20))
    items = [product for product in products for _ in range(copies)]
    output = BytesIO()
    document = canvas.Canvas(output, pagesize=A4)
    width, height = A4
    margin = 8 * mm
    gap = 2 * mm
    cell_width = (width - 2 * margin - (columns - 1) * gap) / columns
    cell_height = (height - 2 * margin - (rows - 1) * gap) / rows
    font = _font_name()
    per_page = columns * rows

    for index, product in enumerate(items):
        if index and index % per_page == 0:
            document.showPage()
        slot = index % per_page
        row, column = divmod(slot, columns)
        x = margin + column * (cell_width + gap)
        y = height - margin - (row + 1) * cell_height - row * gap
        document.roundRect(x, y, cell_width, cell_height, 2 * mm, stroke=1, fill=0)
        padding = 4 * mm
        show_qr = not template or template.show_qr
        qr_size = min(cell_height - 2 * padding, 27 * mm) if show_qr else 0
        if show_qr:
            qr = QrCodeWidget(f"SIGLOW|PRODUCT|{product.pk}|{product.sku}|{product.ean or ''}")
            bounds = qr.getBounds()
            drawing = Drawing(qr_size, qr_size, transform=[qr_size/(bounds[2]-bounds[0]), 0, 0, qr_size/(bounds[3]-bounds[1]), 0, 0])
            drawing.add(qr)
            renderPDF.draw(drawing, document, x + cell_width - padding - qr_size, y + cell_height - padding - qr_size)

        text_width = cell_width - qr_size - 3 * padding
        document.setFont(font, 11)
        document.drawString(x + padding, y + cell_height - 9 * mm, str(product.sku)[:28])
        document.setFont(font, 8)
        name = product.name_zh or product.name_it or product.name_en or ""
        document.drawString(x + padding, y + cell_height - 15 * mm, name[:max(12, int(text_width / 4.5))])
        if not template or template.show_ean:
            document.drawString(x + padding, y + cell_height - 21 * mm, f"EAN: {product.ean or '-'}")
        if not template or template.show_uom:
            document.drawString(x + padding, y + cell_height - 26 * mm, f"单位: {product.base_uom}  每箱: {product.units_per_case}")
        if template and template.show_price:
            document.drawString(x + padding, y + cell_height - 31 * mm, f"EUR {getattr(product, template.price_field, 0)}")
        barcode_value = (product.ean or product.sku).strip()
        if barcode_value and (not template or template.show_barcode):
            barcode = code128.Code128(barcode_value, barHeight=7 * mm, barWidth=0.28 * mm, humanReadable=False)
            barcode.drawOn(document, x + padding, y + padding + 3 * mm)
            document.setFont("Helvetica", 6)
            document.drawString(x + padding, y + padding, barcode_value[:36])
    document.save()
    output.seek(0)
    return output.getvalue()
