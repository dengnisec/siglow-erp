from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def build_payment_receipt_pdf(receipt):
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=A4, leftMargin=32, rightMargin=32, topMargin=32, bottomMargin=32)
    styles = getSampleStyleSheet()
    rows = [
        ["Receipt number", receipt.number],
        ["Customer", f"{receipt.customer.code} - {receipt.customer.name}"],
        ["Payment date", str(receipt.payment_date)],
        ["Method", receipt.get_method_display()],
        ["Currency", receipt.currency],
        ["Amount", f"{receipt.amount:.2f}"],
        ["Reference", receipt.reference or "-"],
        ["Status", receipt.get_status_display()],
    ]
    allocation_rows = [["Invoice", "Allocated amount"]] + [
        [item.invoice.number, f"{item.amount:.2f} {receipt.currency}"]
        for item in receipt.allocations.select_related("invoice").all()
    ]
    story = [
        Paragraph("PAYMENT RECEIPT", styles["Title"]), Spacer(1, 14),
        Table(rows, colWidths=[130, 350]), Spacer(1, 18),
        Paragraph("Allocations", styles["Heading2"]), Spacer(1, 8),
        Table(allocation_rows, colWidths=[300, 180]), Spacer(1, 18),
        Paragraph(f"Notes: {receipt.notes or '-'}", styles["BodyText"]),
    ]
    for item in story:
        if isinstance(item, Table):
            item.setStyle(TableStyle([
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F1F5F9")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("PADDING", (0, 0), (-1, -1), 7),
            ]))
    document.build(story)
    output.seek(0)
    return output
