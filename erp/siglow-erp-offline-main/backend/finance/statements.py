import hashlib
from decimal import Decimal
from io import BytesIO

from django.db import transaction
from django.db.models import Max
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from sales.models import CreditNote, PaymentReceipt, PaymentRefund, SalesInvoice


def _aging_snapshot(customer, currency, as_of):
    buckets = {"current": Decimal("0"), "days_1_30": Decimal("0"), "days_31_60": Decimal("0"), "days_61_90": Decimal("0"), "days_90_plus": Decimal("0"), "no_due_date": Decimal("0")}
    details = []
    invoices = SalesInvoice.objects.filter(
        customer=customer, currency=currency, invoice_date__lte=as_of
    ).exclude(status__in=[SalesInvoice.Status.DRAFT, SalesInvoice.Status.CANCELLED])
    for invoice in invoices:
        allocated = sum((
            row.amount for row in invoice.payment_allocations.filter(
                receipt__status="posted", receipt__payment_date__lte=as_of
            )
        ), Decimal("0"))
        credited = sum((
            note.total for note in invoice.credit_notes.filter(issue_date__lte=as_of).exclude(
                status__in=["draft", "cancelled"]
            ).prefetch_related("lines")
        ), Decimal("0"))
        outstanding = max(invoice.total - allocated - credited, Decimal("0"))
        if outstanding <= 0:
            continue
        if invoice.due_date is None:
            key = "no_due_date"; overdue_days = None
        else:
            overdue_days = (as_of - invoice.due_date).days
            if overdue_days <= 0: key = "current"
            elif overdue_days <= 30: key = "days_1_30"
            elif overdue_days <= 60: key = "days_31_60"
            elif overdue_days <= 90: key = "days_61_90"
            else: key = "days_90_plus"
        buckets[key] += outstanding
        details.append({
            "invoice_id": invoice.id, "number": invoice.number,
            "invoice_date": invoice.invoice_date.isoformat(),
            "due_date": invoice.due_date.isoformat() if invoice.due_date else None,
            "overdue_days": overdue_days, "bucket": key,
            "outstanding": str(outstanding),
        })
    return {"as_of": as_of.isoformat(), "buckets": {key: str(value) for key, value in buckets.items()}, "details": details}


def build_statement_snapshot(customer, currency, period_start, period_end, bank_account=None):
    entries = []
    invoices = SalesInvoice.objects.filter(customer=customer, currency=currency).exclude(
        status__in=[SalesInvoice.Status.DRAFT, SalesInvoice.Status.CANCELLED]
    ).prefetch_related("lines")
    for item in invoices:
        entries.append({"date": item.invoice_date, "number": item.number, "kind": "invoice", "description": "销售发票", "debit": item.total, "credit": Decimal("0"), "source_id": item.id})
    for item in PaymentReceipt.objects.filter(customer=customer, currency=currency, status=PaymentReceipt.Status.POSTED):
        entries.append({"date": item.payment_date, "number": item.number, "kind": "receipt", "description": "客户回款", "debit": Decimal("0"), "credit": item.amount, "source_id": item.id})
    credit_notes = CreditNote.objects.filter(customer=customer, currency=currency).exclude(
        status__in=[CreditNote.Status.DRAFT, CreditNote.Status.CANCELLED]
    ).select_related("invoice").prefetch_related("lines")
    for item in credit_notes:
        entries.append({"date": item.issue_date, "number": item.number, "kind": "credit_note", "description": f"贷项通知单 · 原发票 {item.invoice.number}", "debit": Decimal("0"), "credit": item.total, "source_id": item.id})
    for item in PaymentRefund.objects.filter(
        customer=customer, currency=currency, status=PaymentRefund.Status.PAID
    ):
        entries.append({"date": item.refund_date, "number": item.number, "kind": "refund", "description": "客户退款", "debit": item.amount, "credit": Decimal("0"), "source_id": item.id})
    entries.sort(key=lambda row: (row["date"], row["kind"], row["number"]))
    opening = sum((row["debit"] - row["credit"] for row in entries if row["date"] < period_start), Decimal("0"))
    period = [row for row in entries if period_start <= row["date"] <= period_end]
    running = opening
    rows = []
    for row in period:
        running += row["debit"] - row["credit"]
        rows.append({**row, "date": row["date"].isoformat(), "debit": str(row["debit"]), "credit": str(row["credit"]), "balance": str(running)})
    debit = sum((row["debit"] for row in period), Decimal("0"))
    credit = sum((row["credit"] for row in period), Decimal("0"))
    return {
        "customer": customer.id, "customer_code": customer.code, "customer_name": customer.name,
        "vat_number": customer.vat_number, "email": customer.email, "phone": customer.phone,
        "legal_representative": customer.legal_representative,
        "billing_address": customer.billing_address,
        "bank_account": ({
            "id": bank_account.id, "code": bank_account.code,
            "beneficiary_name": bank_account.beneficiary_name, "bank_name": bank_account.bank_name,
            "iban": bank_account.iban, "bic_swift": bank_account.bic_swift,
            "currency": bank_account.currency, "bank_address": bank_account.bank_address,
        } if bank_account else None),
        "aging": _aging_snapshot(customer, currency, period_end),
        "currency": currency, "period_start": period_start.isoformat(), "period_end": period_end.isoformat(),
        "opening_balance": str(opening), "period_debit": str(debit), "period_credit": str(credit),
        "closing_balance": str(opening + debit - credit), "entries": rows,
    }


def build_statement_xlsx(statement):
    data = statement.snapshot
    workbook = Workbook(); sheet = workbook.active; sheet.title = "客户对账单"
    sheet.append(["SIGLOW 客户对账单", statement.number])
    sheet.append(["客户", f"{data['customer_code']} · {data['customer_name']}"])
    sheet.append(["VAT", data.get("vat_number", "")]); sheet.append(["地址", data.get("billing_address", "")])
    sheet.append(["联系人", data.get("legal_representative", "")]); sheet.append(["电话", data.get("phone", "")])
    bank = data.get("bank_account") or {}
    sheet.append(["收款账户", bank.get("beneficiary_name", "")]); sheet.append(["银行", bank.get("bank_name", "")])
    sheet.append(["IBAN", bank.get("iban", "")]); sheet.append(["BIC/SWIFT", bank.get("bic_swift", "")])
    sheet.append(["期间", f"{data['period_start']} 至 {data['period_end']}"]); sheet.append(["币种", data["currency"]])
    sheet.append(["期初余额", data["opening_balance"]]); sheet.append([])
    sheet.append(["日期", "单号", "类型", "说明", "借方", "贷方", "余额"])
    for row in data["entries"]:
        sheet.append([row["date"], row["number"], row["kind"], row["description"], Decimal(row["debit"]), Decimal(row["credit"]), Decimal(row["balance"])])
    sheet.append([]); sheet.append(["期末余额", data["closing_balance"]])
    aging = data.get("aging") or {}; buckets = aging.get("buckets") or {}
    sheet.append([]); sheet.append(["账龄截至", aging.get("as_of", "")])
    sheet.append(["未到期", buckets.get("current", "0"), "1-30天", buckets.get("days_1_30", "0"), "31-60天", buckets.get("days_31_60", "0")])
    sheet.append(["61-90天", buckets.get("days_61_90", "0"), "90天以上", buckets.get("days_90_plus", "0"), "无到期日", buckets.get("no_due_date", "0")])
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF"); cell.fill = PatternFill("solid", fgColor="4F46E5")
    for width, column in zip([16, 24, 16, 36, 16, 16, 16], "ABCDEFG"):
        sheet.column_dimensions[column].width = width
    output = BytesIO(); workbook.save(output); return output.getvalue()


def build_statement_pdf(statement):
    data = statement.snapshot
    try:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light")); font = "STSong-Light"
    except Exception:
        font = "Helvetica"
    output = BytesIO()
    document = SimpleDocTemplate(output, pagesize=A4, leftMargin=28, rightMargin=28, topMargin=28, bottomMargin=28)
    styles = getSampleStyleSheet()
    for style in styles.byName.values():
        style.fontName = font
    story = [Paragraph(f"SIGLOW 客户对账单 {statement.number}", styles["Title"]), Spacer(1, 8)]
    story.append(Paragraph(f"客户：{data['customer_code']} · {data['customer_name']}　VAT：{data.get('vat_number') or '-'}", styles["Normal"]))
    story.append(Paragraph(f"期间：{data['period_start']} 至 {data['period_end']}　币种：{data['currency']}", styles["Normal"]))
    bank = data.get("bank_account") or {}
    if bank:
        story.append(Paragraph(f"收款账户：{bank.get('beneficiary_name', '')}　{bank.get('bank_name', '')}　IBAN：{bank.get('iban', '')}　BIC/SWIFT：{bank.get('bic_swift', '')}", styles["Normal"]))
    story.append(Spacer(1, 8))
    table_data = [["日期", "单号", "类型", "说明", "借方", "贷方", "余额"]]
    for row in data["entries"]:
        table_data.append([row["date"], row["number"], row["kind"], row["description"], row["debit"], row["credit"], row["balance"]])
    table = Table(table_data, repeatRows=1, colWidths=[58, 76, 58, 132, 55, 55, 55])
    table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (-1, -1), font), ("FONTSIZE", (0, 0), (-1, -1), 7),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#4F46E5")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#CBD5E1")), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story.extend([table, Spacer(1, 8), Paragraph(f"期初：{data['opening_balance']}　期间借方：{data['period_debit']}　期间贷方：{data['period_credit']}　期末：{data['closing_balance']} {data['currency']}", styles["Normal"])])
    aging = data.get("aging") or {}; buckets = aging.get("buckets") or {}
    story.append(Paragraph(
        f"账龄截至 {aging.get('as_of', '')}：未到期 {buckets.get('current', '0')}　1-30天 {buckets.get('days_1_30', '0')}　31-60天 {buckets.get('days_31_60', '0')}　61-90天 {buckets.get('days_61_90', '0')}　90天以上 {buckets.get('days_90_plus', '0')}　无到期日 {buckets.get('no_due_date', '0')}",
        styles["Normal"],
    ))
    document.build(story); return output.getvalue()


@transaction.atomic
def archive_statement_document(statement, kind, actor):
    from .models import CustomerStatementDocument

    existing = statement.document_archives.filter(kind=kind).order_by("-version").first()
    if existing:
        return existing
    if kind == CustomerStatementDocument.Kind.PDF:
        content = build_statement_pdf(statement)
        extension = "pdf"
        content_type = "application/pdf"
    else:
        content = build_statement_xlsx(statement)
        extension = "xlsx"
        content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    version = (
        statement.document_archives.filter(kind=kind).aggregate(value=Max("version"))["value"] or 0
    ) + 1
    return CustomerStatementDocument.objects.create(
        statement=statement, kind=kind, version=version,
        filename=f"{statement.number}-V{version}.{extension}", content_type=content_type,
        content=content, sha256=hashlib.sha256(content).hexdigest(), generated_by=actor,
    )
