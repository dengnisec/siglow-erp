import csv
import re
from io import StringIO
from pathlib import Path

from django.conf import settings
from django.utils.dateparse import parse_date


def _safe_name(value):
    return re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "document"))


def _persist(content, entity_type, entity_id, label):
    relative = Path("generated") / _safe_name(entity_type) / _safe_name(entity_id) / _safe_name(label)
    target = Path(settings.MEDIA_ROOT) / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = content.getvalue() if hasattr(content, "getvalue") else content
    target.write_bytes(payload)
    return {"local_path": str(target), "url": f"{settings.MEDIA_URL.rstrip('/')}/{relative.as_posix()}"}


def materialize_generated_attachments(attachments, entity_type, entity_id, context_snapshot=None):
    context_snapshot = context_snapshot or {}
    result = []
    for original in attachments or []:
        item = dict(original)
        if item.get("local_path") or item.get("url"):
            result.append(item); continue
        kind = item.get("kind")
        try:
            if entity_type == "sales_invoice" and kind in {"sales_invoice_pdf", "sales_invoice_xlsx"}:
                from sales.models import SalesInvoice
                from sales.commercial_documents import build_sales_invoice_pdf, build_sales_invoice_xlsx
                invoice = SalesInvoice.objects.select_related("customer", "delivery_note").prefetch_related("lines__product").get(pk=entity_id)
                content = build_sales_invoice_pdf(invoice) if kind.endswith("pdf") else build_sales_invoice_xlsx(invoice)
                item.update(_persist(content, entity_type, entity_id, item.get("label") or f"{invoice.number}.{'pdf' if kind.endswith('pdf') else 'xlsx'}"))
            elif entity_type == "customer_statement" and kind in {"customer_statement_pdf", "customer_statement_csv"}:
                from catalog.models import Customer
                from sales.commercial_documents import build_customer_statement_pdf, statement_rows
                customer = Customer.objects.get(pk=entity_id)
                start = parse_date(str(context_snapshot.get("from") or "")) if context_snapshot.get("from") else None
                end = parse_date(str(context_snapshot.get("to") or "")) if context_snapshot.get("to") else None
                if kind.endswith("pdf"):
                    content = build_customer_statement_pdf(customer, start, end)
                else:
                    stream = StringIO(); writer = csv.writer(stream); writer.writerow(["Date","Document","Type","Debit","Credit","Status"])
                    for row in statement_rows(customer, start, end): writer.writerow(row)
                    content = ("\ufeff" + stream.getvalue()).encode("utf-8")
                item.update(_persist(content, entity_type, entity_id, item.get("label") or f"statement-{customer.code}.{'pdf' if kind.endswith('pdf') else 'csv'}"))
        except Exception as exc:
            item["generation_error"] = str(exc)
        result.append(item)
    return result
