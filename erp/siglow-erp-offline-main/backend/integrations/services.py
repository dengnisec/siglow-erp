from collections import Counter, defaultdict
import re
from datetime import date, datetime, timezone as datetime_timezone
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.utils import timezone
from openpyxl import load_workbook

from catalog.models import Customer, CustomerCategory, Product, Supplier
from core.models import AuditEvent
from inventory.models import InventoryLocation, SafetyStockRule, StockMovement
from inventory.services import create_movement
from purchasing.models import InboundShipment, InboundShipmentLine, ReplenishmentLine, ReplenishmentRun
from sales.models import SalesOrder, SalesOrderLine
from .archive_reader import iter_archive_records, probe_archive
from .models import (
    ConnectorConfig,
    ImportBatch,
    ImportRow,
    IntegrationJob,
    IntegrationReceipt,
    OutboundEmail,
    SourceRecord,
    SourceSnapshot,
)
from .panda_reader import iter_panda_records, probe_panda


REQUIRED_COLUMNS = {
    "external_order_id", "customer_code", "order_date", "sku", "quantity", "unit_price"
}


SUCCESS_RECEIPT_STATUSES = {"accepted", "success", "succeeded", "delivered"}
FAILED_RECEIPT_STATUSES = {"rejected", "failed", "error"}


@transaction.atomic
def mark_integration_job_submitted(*, job, user, external_reference="", response_payload=None):
    """Record gateway/manual acceptance without claiming final delivery.

    Both a future live connector worker and the controlled manual fallback use
    this transition.  Final business status is still driven exclusively by a
    separately recorded external receipt.
    """
    job = IntegrationJob.objects.select_for_update().get(pk=job.pk)
    if job.status != IntegrationJob.Status.READY:
        raise ValueError("只有待发送任务可以登记提交。")
    submitted_at = timezone.now()
    external_reference = str(external_reference or "").strip()
    job.status = IntegrationJob.Status.WAITING_RECEIPT
    job.attempt_count += 1
    job.last_attempt_at = submitted_at
    job.last_error = ""
    job.response_payload = {
        **(job.response_payload or {}),
        **(response_payload or {}),
        "submission_reference": external_reference,
        "submitted_by": getattr(user, "username", "") or "connector-worker",
    }
    job.save(update_fields=[
        "status", "attempt_count", "last_attempt_at", "last_error",
        "response_payload", "updated_at",
    ])

    if job.connector == "sdi" and job.entity_type in {"SalesInvoice", "CreditNote"}:
        from sales.models import CreditNote, SalesInvoice

        model = SalesInvoice if job.entity_type == "SalesInvoice" else CreditNote
        document = model.objects.select_for_update().filter(pk=job.entity_id).first()
        if document:
            document.sdi_status = SalesInvoice.SdiStatus.SENT
            document.sdi_submitted_at = submitted_at
            document.sdi_last_error = ""
            document.save(update_fields=[
                "sdi_status", "sdi_submitted_at", "sdi_last_error", "updated_at",
            ])

    AuditEvent.objects.create(
        actor=user,
        action="integration.job.submitted",
        entity_type="IntegrationJob",
        entity_id=str(job.pk),
        after={
            "job": job.number,
            "connector": job.connector,
            "external_reference": external_reference,
            "status": job.status,
        },
    )
    return job


@transaction.atomic
def record_integration_receipt(*, job, user, receipt_type, status, received_at,
                               external_reference="", message="", payload=None, file=None):
    """Persist external evidence and advance its business document atomically.

    This service is intentionally not exposed as generic receipt CRUD.  The
    caller must first prove that a connector task reached the receipt-waiting
    state, and manual workflows must carry a distinct external reference or an
    uploaded evidence file.
    """
    job = IntegrationJob.objects.select_for_update().get(pk=job.pk)
    if job.status != IntegrationJob.Status.WAITING_RECEIPT:
        raise ValueError("只有等待外部回执的任务可以登记回执。")
    normalized = str(status or "").strip().lower()
    if normalized not in SUCCESS_RECEIPT_STATUSES | FAILED_RECEIPT_STATUSES:
        raise ValueError("回执状态必须是成功、送达、接受、失败或拒绝。")
    external_reference = str(external_reference or "").strip()
    if not external_reference and not file:
        raise ValueError("人工回执必须填写外部参考号或上传回执文件。")
    if external_reference and IntegrationReceipt.objects.filter(
        job__connector=job.connector, external_reference=external_reference
    ).exists():
        raise ValueError("该外部回执参考号已经登记。")

    receipt = IntegrationReceipt.objects.create(
        job=job,
        receipt_type=str(receipt_type or "").strip(),
        external_reference=external_reference,
        status=normalized,
        message=str(message or "").strip(),
        payload=payload or {},
        file=file,
        received_at=received_at,
        recorded_by=user,
    )
    if normalized in SUCCESS_RECEIPT_STATUSES:
        job.status = IntegrationJob.Status.SUCCEEDED
        job.last_error = ""
    else:
        job.status = IntegrationJob.Status.FAILED
        job.last_error = receipt.message
    job.save(update_fields=["status", "last_error", "updated_at"])

    if job.connector == "sdi" and job.entity_type in {"SalesInvoice", "CreditNote"}:
        from sales.models import CreditNote, SalesInvoice

        model = SalesInvoice if job.entity_type == "SalesInvoice" else CreditNote
        document = model.objects.select_for_update().filter(pk=job.entity_id).first()
        if document:
            document.sdi_status = (
                SalesInvoice.SdiStatus.DELIVERED
                if normalized in SUCCESS_RECEIPT_STATUSES
                else SalesInvoice.SdiStatus.REJECTED
            )
            document.sdi_external_id = receipt.external_reference
            document.sdi_last_error = "" if normalized in SUCCESS_RECEIPT_STATUSES else receipt.message
            document.sdi_receipt_at = receipt.received_at
            document.save(update_fields=[
                "sdi_status", "sdi_external_id", "sdi_last_error", "sdi_receipt_at", "updated_at",
            ])

    email = OutboundEmail.objects.select_for_update().filter(integration_job=job).first()
    if email:
        email.status = (
            OutboundEmail.Status.SUCCEEDED
            if normalized in SUCCESS_RECEIPT_STATUSES
            else OutboundEmail.Status.FAILED
        )
        if email.status == OutboundEmail.Status.SUCCEEDED and not email.sent_at:
            email.sent_at = receipt.received_at
        email.save(update_fields=["status", "sent_at", "updated_at"])

    if job.connector == "email" and job.entity_type == "CustomerStatement":
        from finance.models import CustomerStatement

        statement = CustomerStatement.objects.select_for_update().filter(pk=job.entity_id).first()
        if statement:
            if normalized in SUCCESS_RECEIPT_STATUSES:
                statement.status = CustomerStatement.Status.SENT
                statement.sent_at = receipt.received_at
                fields = ["status", "sent_at", "updated_at"]
            else:
                statement.status = CustomerStatement.Status.QUEUED
                fields = ["status", "updated_at"]
            statement.save(update_fields=fields)

    AuditEvent.objects.create(
        actor=user,
        action="integration.receipt.recorded",
        entity_type="IntegrationJob",
        entity_id=str(job.pk),
        after={
            "job": job.number,
            "connector": job.connector,
            "receipt": receipt.pk,
            "status": normalized,
            "external_reference": external_reference,
        },
    )
    return receipt


def _text(value):
    return "" if value is None else str(value).strip()


def _date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return datetime.strptime(_text(value), "%Y-%m-%d").date()


def validate_workbook(batch):
    workbook = load_workbook(batch.file.path, read_only=True, data_only=True)
    sheet = workbook.active
    rows = sheet.iter_rows(values_only=True)
    headers = [str(v).strip() if v is not None else "" for v in next(rows, [])]
    missing = sorted(REQUIRED_COLUMNS - set(headers))
    if missing:
        batch.status = ImportBatch.Status.FAILED
        batch.total_rows = batch.valid_rows = batch.error_rows = 0
        batch.save(update_fields=["status", "total_rows", "valid_rows", "error_rows", "updated_at"])
        raise ValueError(f"缺少必填列: {', '.join(missing)}")

    batch.rows.all().delete()
    staged = []
    valid_count = 0
    for row_number, values in enumerate(rows, start=2):
        raw = dict(zip(headers, values))
        if not any(v not in (None, "") for v in values):
            continue
        errors = []
        normalized = {}
        external_id = _text(raw.get("external_order_id"))
        customer_code = _text(raw.get("customer_code"))
        sku = _text(raw.get("sku"))
        if not external_id:
            errors.append("external_order_id 不能为空")
        if not customer_code or not Customer.objects.filter(code=customer_code, active=True).exists():
            errors.append("客户编码不存在或未启用")
        if not sku or not Product.objects.filter(sku=sku, active=True).exists():
            errors.append("SKU 不存在或未启用")
        try:
            order_date = _date(raw.get("order_date"))
            normalized["order_date"] = order_date.isoformat()
        except (ValueError, TypeError):
            errors.append("order_date 必须是日期或 YYYY-MM-DD")
        try:
            quantity = Decimal(str(raw.get("quantity")))
            if quantity <= 0:
                raise InvalidOperation
            normalized["quantity"] = str(quantity)
        except (InvalidOperation, TypeError, ValueError):
            errors.append("quantity 必须大于 0")
        try:
            unit_price = Decimal(str(raw.get("unit_price")))
            if unit_price < 0:
                raise InvalidOperation
            normalized["unit_price"] = str(unit_price)
        except (InvalidOperation, TypeError, ValueError):
            errors.append("unit_price 必须大于或等于 0")
        raw_vat_rate = raw.get("vat_rate")
        if raw_vat_rate not in (None, ""):
            try:
                vat_rate = Decimal(str(raw_vat_rate))
                if vat_rate < 0 or vat_rate > 100:
                    raise InvalidOperation
                normalized["vat_rate"] = str(vat_rate)
            except (InvalidOperation, TypeError, ValueError):
                errors.append("vat_rate 必须在 0 到 100 之间")

        normalized.update({
            "external_order_id": external_id,
            "customer_code": customer_code,
            "customer_po": _text(raw.get("customer_po")),
            "sku": sku,
        })
        is_valid = not errors
        valid_count += int(is_valid)
        staged.append(ImportRow(
            batch=batch,
            row_number=row_number,
            raw_data={k: _text(v) for k, v in raw.items()},
            normalized_data=normalized,
            errors=errors,
            is_valid=is_valid,
        ))
    ImportRow.objects.bulk_create(staged)
    batch.total_rows = len(staged)
    batch.valid_rows = valid_count
    batch.error_rows = len(staged) - valid_count
    batch.status = ImportBatch.Status.READY if staged and batch.error_rows == 0 else ImportBatch.Status.VALIDATED
    batch.save(update_fields=["status", "total_rows", "valid_rows", "error_rows", "updated_at"])
    return batch


@transaction.atomic
def convert_batch(batch, user):
    locked = ImportBatch.objects.select_for_update().get(pk=batch.pk)
    if locked.status != ImportBatch.Status.READY:
        raise ValueError("只有校验通过的批次可以转为订单")
    groups = defaultdict(list)
    for row in locked.rows.filter(is_valid=True).order_by("row_number"):
        groups[row.normalized_data["external_order_id"]].append(row.normalized_data)

    created = []
    for external_id, rows in groups.items():
        if SalesOrder.objects.filter(external_order_id=external_id).exists():
            raise ValueError(f"外部订单 {external_id} 已存在")
        customer_codes = {row["customer_code"] for row in rows}
        dates = {row["order_date"] for row in rows}
        if len(customer_codes) != 1 or len(dates) != 1:
            raise ValueError(f"外部订单 {external_id} 的客户或日期不一致")
        customer = Customer.objects.get(code=rows[0]["customer_code"])
        order = SalesOrder.objects.create(
            number=f"SO-{timezone.now():%Y%m%d}-{locked.pk:04d}-{len(created)+1:03d}",
            customer=customer,
            customer_po=rows[0].get("customer_po", ""),
            external_order_id=external_id,
            source="excel",
            order_date=rows[0]["order_date"],
            created_by=user,
        )
        order_lines = []
        for row in rows:
            product = Product.objects.get(sku=row["sku"])
            order_lines.append(SalesOrderLine(
                order=order,
                product=product,
                quantity=Decimal(row["quantity"]),
                unit_price=Decimal(row["unit_price"]),
                vat_rate=Decimal(row["vat_rate"]) if row.get("vat_rate") not in (None, "") else product.vat_rate,
            ))
        SalesOrderLine.objects.bulk_create(order_lines)
        created.append(order)
    locked.status = ImportBatch.Status.IMPORTED
    locked.save(update_fields=["status", "updated_at"])
    return created


SOURCE_HANDLERS = {
    "panda": (probe_panda, iter_panda_records),
    "archive": (probe_archive, iter_archive_records),
}


def preview_source(source_type):
    try:
        probe, _ = SOURCE_HANDLERS[source_type]
    except KeyError as exc:
        raise ValueError("source 必须是 panda 或 archive") from exc
    return probe()


def _match_source_record(record):
    normalized = record["normalized_data"]
    record_type = record["record_type"]
    if record_type == "product_stock":
        matches = Product.objects.filter(ean=normalized.get("ean", "")) if normalized.get("ean") else Product.objects.none()
        if not matches.exists() and normalized.get("sku"):
            matches = Product.objects.filter(sku=normalized["sku"])
        model = "catalog.Product"
    elif record_type == "customer":
        matches = Customer.objects.filter(code=normalized.get("code", ""))
        model = "catalog.Customer"
    elif record_type == "supplier":
        from catalog.models import Supplier
        matches = Supplier.objects.filter(code=normalized.get("code", ""))
        model = "catalog.Supplier"
    elif record_type in {"commercial_invoice_line", "packing_list_line"}:
        matches = Product.objects.filter(ean=normalized.get("barcode", "")) if normalized.get("barcode") else Product.objects.none()
        if not matches.exists() and normalized.get("art_no"):
            matches = Product.objects.filter(sku=normalized["art_no"])
        model = "catalog.Product"
    elif record_type == "inbound_shipment":
        matches = InboundShipment.objects.filter(container_number=normalized.get("container_number", ""))
        model = "purchasing.InboundShipment"
    else:
        return SourceRecord.MatchStatus.NOT_APPLICABLE, "", ""
    count = matches.count()
    if count == 1:
        return SourceRecord.MatchStatus.MATCHED, model, str(matches.values_list("pk", flat=True).first())
    if count > 1:
        return SourceRecord.MatchStatus.AMBIGUOUS, model, ""
    return SourceRecord.MatchStatus.UNMATCHED, model, ""


@transaction.atomic
def stage_source(source_type, user):
    try:
        probe, reader = SOURCE_HANDLERS[source_type]
    except KeyError as exc:
        raise ValueError("source 必须是 panda 或 archive") from exc
    metadata = probe()
    snapshot = SourceSnapshot.objects.create(
        source_type=source_type,
        source_path=metadata["source_path"],
        source_modified_at=metadata.get("source_modified_at") or None,
        source_size=metadata.get("source_size", 0),
        source_sha256=metadata.get("source_sha256", ""),
        diagnostics=metadata,
        created_by=user,
    )
    records = []
    matched = warnings = errors = 0
    try:
        for item in reader():
            match_status, matched_model, matched_object_id = _match_source_record(item)
            if match_status == SourceRecord.MatchStatus.MATCHED:
                matched += 1
            warnings += int(bool(item["warnings"]))
            errors += int(bool(item["errors"]))
            records.append(SourceRecord(
                snapshot=snapshot,
                record_type=item["record_type"],
                external_key=item["external_key"],
                source_sheet=item.get("source_sheet", ""),
                row_number=item.get("row_number", 0),
                raw_data=item["raw_data"],
                normalized_data=item["normalized_data"],
                match_status=SourceRecord.MatchStatus.ERROR if item["errors"] else match_status,
                matched_model=matched_model,
                matched_object_id=matched_object_id,
                warnings=item["warnings"],
                errors=item["errors"],
            ))
            if len(records) >= 500:
                SourceRecord.objects.bulk_create(records)
                records.clear()
        if records:
            SourceRecord.objects.bulk_create(records)
        snapshot.total_records = snapshot.records.count()
        snapshot.matched_records = matched
        snapshot.warning_records = warnings
        snapshot.error_records = errors
        snapshot.status = SourceSnapshot.Status.PARTIAL if errors else SourceSnapshot.Status.COMPLETE
        snapshot.save(update_fields=[
            "total_records", "matched_records", "warning_records", "error_records", "status", "updated_at"
        ])
    except Exception as exc:
        snapshot.status = SourceSnapshot.Status.FAILED
        snapshot.diagnostics = {**snapshot.diagnostics, "failure": str(exc)}
        snapshot.save(update_fields=["status", "diagnostics", "updated_at"])
        raise
    return snapshot


def _unique_index(records, field):
    index = defaultdict(list)
    for record in records:
        value = _text(record.normalized_data.get(field))
        if value:
            index[value].append(record)
    return index


def _set_source_record_match(record, status, target=None):
    record.match_status = status
    if target is None:
        record.matched_model = ""
        record.matched_object_id = ""
    else:
        record.matched_model = "integrations.SourceRecord"
        record.matched_object_id = str(target.pk)


def _refresh_snapshot_counters(snapshot):
    records = snapshot.records.all()
    snapshot.total_records = records.count()
    snapshot.matched_records = records.filter(match_status=SourceRecord.MatchStatus.MATCHED).count()
    snapshot.warning_records = records.exclude(warnings=[]).count()
    snapshot.error_records = records.exclude(errors=[]).count()
    snapshot.status = SourceSnapshot.Status.PARTIAL if snapshot.error_records else SourceSnapshot.Status.COMPLETE
    snapshot.save(update_fields=[
        "total_records", "matched_records", "warning_records", "error_records", "status", "updated_at"
    ])


@transaction.atomic
def reconcile_source_snapshots(archive_snapshot_id=None, panda_snapshot_id=None):
    archive_query = SourceSnapshot.objects.select_for_update().filter(
        source_type=SourceSnapshot.SourceType.ARCHIVE,
        status__in=[SourceSnapshot.Status.COMPLETE, SourceSnapshot.Status.PARTIAL],
    )
    panda_query = SourceSnapshot.objects.select_for_update().filter(
        source_type=SourceSnapshot.SourceType.PANDA,
        status__in=[SourceSnapshot.Status.COMPLETE, SourceSnapshot.Status.PARTIAL],
    )
    if archive_snapshot_id:
        archive_query = archive_query.filter(pk=archive_snapshot_id)
    if panda_snapshot_id:
        panda_query = panda_query.filter(pk=panda_snapshot_id)
    archive_snapshot = archive_query.order_by("-created_at").first()
    panda_snapshot = panda_query.order_by("-created_at").first()
    if not archive_snapshot or not panda_snapshot:
        raise ValueError("需要至少一个已完成的 ARCHIVIO 批次和一个已完成的 PANDA 批次")

    panda_products = list(
        panda_snapshot.records.select_for_update().filter(record_type="product_stock").order_by("pk")
    )
    archive_lines = list(
        archive_snapshot.records.select_for_update().filter(
            record_type__in=["commercial_invoice_line", "packing_list_line"]
        ).order_by("pk")
    )
    by_ean = _unique_index(panda_products, "ean")
    by_sku = _unique_index(panda_products, "sku")
    linked_panda_ids = set()
    result = defaultdict(int)

    for line in archive_lines:
        barcode = _text(line.normalized_data.get("barcode"))
        art_no = _text(line.normalized_data.get("art_no"))
        candidates = by_ean.get(barcode, []) if barcode else []
        method = "barcode"
        if not candidates and art_no:
            candidates = by_sku.get(art_no, [])
            method = "art_no"
        if len(candidates) == 1:
            target = candidates[0]
            _set_source_record_match(line, SourceRecord.MatchStatus.MATCHED, target)
            linked_panda_ids.add(target.pk)
            result[f"matched_by_{method}"] += 1
        elif len(candidates) > 1:
            _set_source_record_match(line, SourceRecord.MatchStatus.AMBIGUOUS)
            result["ambiguous"] += 1
        else:
            _set_source_record_match(line, SourceRecord.MatchStatus.UNMATCHED)
            result["unmatched"] += 1

    SourceRecord.objects.bulk_update(
        archive_lines, ["match_status", "matched_model", "matched_object_id"], batch_size=500
    )

    for product in panda_products:
        if product.pk in linked_panda_ids:
            _set_source_record_match(product, SourceRecord.MatchStatus.MATCHED)
        else:
            _set_source_record_match(product, SourceRecord.MatchStatus.UNMATCHED)
    SourceRecord.objects.bulk_update(
        panda_products, ["match_status", "matched_model", "matched_object_id"], batch_size=500
    )

    _refresh_snapshot_counters(archive_snapshot)
    _refresh_snapshot_counters(panda_snapshot)
    return {
        "archive_snapshot_id": archive_snapshot.pk,
        "panda_snapshot_id": panda_snapshot.pk,
        "archive_line_count": len(archive_lines),
        "matched_by_barcode": result["matched_by_barcode"],
        "matched_by_art_no": result["matched_by_art_no"],
        "ambiguous": result["ambiguous"],
        "unmatched": result["unmatched"],
        "matched_unique_panda_products": len(linked_panda_ids),
    }


def _archive_snapshot(snapshot_id=None, lock=False):
    query = SourceSnapshot.objects.filter(
        source_type=SourceSnapshot.SourceType.ARCHIVE,
        status__in=[SourceSnapshot.Status.COMPLETE, SourceSnapshot.Status.PARTIAL],
    )
    if lock:
        query = query.select_for_update()
    if snapshot_id:
        query = query.filter(pk=snapshot_id)
    snapshot = query.order_by("-created_at").first()
    if not snapshot:
        raise ValueError("没有可用的 ARCHIVIO 暂存批次")
    return snapshot


def _archive_product(record):
    if record.matched_model == "catalog.Product" and record.matched_object_id:
        return Product.objects.filter(pk=record.matched_object_id).first()
    if record.matched_model == "integrations.SourceRecord" and record.matched_object_id:
        target = SourceRecord.objects.filter(pk=record.matched_object_id).first()
        if target:
            if target.matched_model == "catalog.Product" and target.matched_object_id:
                product = Product.objects.filter(pk=target.matched_object_id).first()
                if product:
                    return product
            source_id = _text(target.normalized_data.get("source_id"))
            if source_id:
                product = Product.objects.filter(source_system="panda", source_id=source_id).first()
                if product:
                    return product
    data = record.normalized_data
    matches = Product.objects.filter(ean=_text(data.get("barcode"))) if data.get("barcode") else Product.objects.none()
    if not matches.exists() and data.get("art_no"):
        matches = Product.objects.filter(sku=_text(data.get("art_no")))
    return matches.first() if matches.count() == 1 else None


def _archive_container_candidates(data):
    candidates = data.get("container_candidates") or []
    if candidates:
        return sorted({str(value).upper() for value in candidates})
    return sorted(set(re.findall(r"\b[A-Z]{4}\d{7}\b", _text(data.get("workbook")).upper())))


def preview_archive_inbound(snapshot_id=None):
    snapshot = _archive_snapshot(snapshot_id)
    shipment_records = snapshot.records.filter(record_type="inbound_shipment")
    packing_records = snapshot.records.filter(record_type="packing_list_line")
    valid_lines = ambiguous_lines = unmatched_lines = invalid_quantity = 0
    for record in packing_records:
        candidates = _archive_container_candidates(record.normalized_data)
        if len(candidates) != 1:
            ambiguous_lines += 1
        elif not _archive_product(record):
            unmatched_lines += 1
        elif (_decimal_or_none(record.normalized_data.get("quantity")) or Decimal("0")) <= 0:
            invalid_quantity += 1
        else:
            valid_lines += 1
    return {
        "snapshot_id": snapshot.pk,
        "shipment_records": shipment_records.count(),
        "packing_lines": packing_records.count(),
        "valid_lines": valid_lines,
        "ambiguous_container_lines": ambiguous_lines,
        "unmatched_product_lines": unmatched_lines,
        "invalid_quantity_lines": invalid_quantity,
        "inventory_posting_enabled": False,
    }


def _archive_status(value):
    text = _text(value).lower()
    if any(token in text for token in ["done", "到仓", "received", "已入库"]):
        return InboundShipment.Status.RECEIVED
    if any(token in text for token in ["arrived", "到港"]):
        return InboundShipment.Status.ARRIVED
    if any(token in text for token in ["custom", "清关"]):
        return InboundShipment.Status.CUSTOMS
    if any(token in text for token in ["transit", "运输", "在途"]):
        return InboundShipment.Status.IN_TRANSIT
    if any(token in text for token in ["depart", "离港"]):
        return InboundShipment.Status.DEPARTED
    return InboundShipment.Status.PLANNED


@transaction.atomic
def promote_archive_inbound(snapshot_id=None, user=None):
    snapshot = _archive_snapshot(snapshot_id, lock=True)
    result = defaultdict(int)
    shipments = {}
    for record in snapshot.records.select_for_update().filter(record_type="inbound_shipment").order_by("pk"):
        data = record.normalized_data
        container = _text(data.get("container_number")).upper()
        if not container:
            result["shipment_errors"] += 1
            continue
        shipment = InboundShipment.objects.filter(container_number__iexact=container).order_by("pk").first()
        if shipment is None:
            reference = container[:80]
            if InboundShipment.objects.filter(reference=reference).exists():
                reference = f"ARCH-{snapshot.pk}-{container}"[:80]
            shipment = InboundShipment.objects.create(
                reference=reference, container_number=container,
                source_system="archive", source_key=record.external_key,
                etd=data.get("etd") or None, eta=data.get("eta") or None,
                actual_departure=data.get("ship_date") or None,
                status=_archive_status(data.get("customs_status")),
                inventory_posting_enabled=False,
                notes="Imported as reference-only from SIGLOW ARCHIVIO; no inventory posting.",
            )
            result["shipments_created"] += 1
        else:
            if not shipment.etd and data.get("etd"):
                shipment.etd = data["etd"]
            if not shipment.eta and data.get("eta"):
                shipment.eta = data["eta"]
            shipment.save(update_fields=["etd", "eta", "updated_at"])
            result["shipments_existing"] += 1
        shipments[container] = shipment

    for record in snapshot.records.select_for_update().filter(record_type="packing_list_line").order_by("pk"):
        data = record.normalized_data
        candidates = _archive_container_candidates(data)
        if len(candidates) != 1:
            result["lines_ambiguous_container"] += 1
            continue
        container = candidates[0]
        shipment = shipments.get(container) or InboundShipment.objects.filter(container_number__iexact=container).first()
        product = _archive_product(record)
        quantity = _decimal_or_none(data.get("quantity"))
        if not shipment:
            result["lines_missing_shipment"] += 1
        elif not product:
            result["lines_unmatched_product"] += 1
        elif quantity is None or quantity <= 0:
            result["lines_invalid_quantity"] += 1
        else:
            _, created = InboundShipmentLine.objects.update_or_create(
                shipment=shipment, source_key=record.external_key,
                defaults={
                    "product": product,
                    "quantity": quantity,
                    "carton_count": int(_decimal_or_none(data.get("carton_count")) or 0),
                    "gross_weight_kg": _decimal_or_none(data.get("gross_weight_kg")),
                    "net_weight_kg": _decimal_or_none(data.get("net_weight_kg")),
                    "volume_cbm": _decimal_or_none(data.get("volume_cbm")),
                },
            )
            result["lines_created" if created else "lines_updated"] += 1
    AuditEvent.objects.create(
        actor=user, action="integrations.archive.inbound_promoted", entity_type="SourceSnapshot",
        entity_id=str(snapshot.pk), after=dict(result),
    )
    return {"snapshot_id": snapshot.pk, **dict(result), "inventory_posting_enabled": False}


def _decimal_or_none(value):
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return None


def _percentage(value):
    decimal_value = _decimal_or_none(value)
    if decimal_value is None:
        return Decimal("0")
    if Decimal("0") <= decimal_value <= Decimal("1"):
        decimal_value *= Decimal("100")
    if decimal_value < 0 or decimal_value > 100:
        raise ValueError(f"PANDA 客户分类折扣超出 0% 到 100%：{value}")
    return decimal_value


def _source_datetime(value):
    text = _text(value)
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    # PANDA stores these source timestamps without an offset. Its desktop UI
    # treats them as UTC before rendering in the operator's local timezone.
    return parsed.replace(tzinfo=datetime_timezone.utc) if timezone.is_naive(parsed) else parsed


def _panda_snapshot(snapshot_id=None, *, lock=False):
    query = SourceSnapshot.objects.filter(
        source_type=SourceSnapshot.SourceType.PANDA,
        status__in=[SourceSnapshot.Status.COMPLETE, SourceSnapshot.Status.PARTIAL],
    )
    if lock:
        query = query.select_for_update()
    if snapshot_id:
        query = query.filter(pk=snapshot_id)
    snapshot = query.order_by("-created_at").first()
    if not snapshot:
        raise ValueError("No completed PANDA staging snapshot is available")
    return snapshot


PANDA_MASTER_DATA_CONNECTOR = "panda_master_data"


def panda_customer_category_mapping_state(snapshot_id=None):
    snapshot = _panda_snapshot(snapshot_id)
    counts = Counter(
        _text(record.normalized_data.get("category_source_id"))
        for record in snapshot.records.filter(record_type="customer")
        if _text(record.normalized_data.get("category_source_id"))
    )
    config = ConnectorConfig.objects.filter(connector=PANDA_MASTER_DATA_CONNECTOR).first()
    configured = ((config.settings or {}).get("customer_category_mappings", {}) if config else {})
    category_ids = []
    for value in configured.values():
        try:
            category_ids.append(int(value))
        except (TypeError, ValueError):
            continue
    categories = {
        str(category.pk): category
        for category in CustomerCategory.objects.filter(pk__in=category_ids, active=True)
    }
    mappings = []
    unresolved = []
    for source_id, customer_count in sorted(counts.items()):
        target_id = str(configured.get(source_id, ""))
        category = categories.get(target_id)
        row = {
            "source_id": source_id,
            "customer_count": customer_count,
            "category_id": category.pk if category else None,
            "category_code": category.code if category else "",
            "category_name": category.name if category else "",
            "mapped": bool(category),
        }
        mappings.append(row)
        if not category:
            unresolved.append(source_id)
    return {
        "snapshot_id": snapshot.pk,
        "customer_category_mappings": mappings,
        "unresolved_customer_category_source_ids": unresolved,
        "unresolved_customer_category_count": sum(counts[source_id] for source_id in unresolved),
        "can_promote_customers": not unresolved,
    }


@transaction.atomic
def save_panda_customer_category_mappings(snapshot_id, mappings, user=None):
    snapshot = _panda_snapshot(snapshot_id, lock=True)
    if not isinstance(mappings, dict):
        raise ValueError("客户分类映射必须是源分类 ID 到 ERP 分类 ID 的对象。")
    source_ids = {
        _text(record.normalized_data.get("category_source_id"))
        for record in snapshot.records.filter(record_type="customer")
        if _text(record.normalized_data.get("category_source_id"))
    }
    supplied = {str(key).strip(): value for key, value in mappings.items() if str(key).strip()}
    unknown_sources = sorted(set(supplied) - source_ids)
    if unknown_sources:
        raise ValueError(f"存在不属于该 PANDA 批次的分类 ID：{', '.join(unknown_sources)}")
    target_ids = set()
    for source_id in source_ids:
        value = supplied.get(source_id)
        try:
            target_ids.add(int(value))
        except (TypeError, ValueError):
            raise ValueError(f"PANDA 分类 {source_id} 尚未选择 ERP 客户分类。")
    categories = {
        category.pk: category
        for category in CustomerCategory.objects.filter(pk__in=target_ids, active=True)
    }
    missing_targets = sorted(target_ids - set(categories))
    if missing_targets:
        raise ValueError(f"ERP 客户分类不存在或未启用：{', '.join(map(str, missing_targets))}")
    config, _ = ConnectorConfig.objects.get_or_create(
        connector=PANDA_MASTER_DATA_CONNECTOR,
        defaults={"display_name": "PANDA 主数据", "mode": ConnectorConfig.Mode.MANUAL, "active": True},
    )
    settings = dict(config.settings or {})
    settings["customer_category_mappings"] = {
        source_id: int(supplied[source_id]) for source_id in sorted(source_ids)
    }
    config.settings = settings
    config.active = True
    if config.mode == ConnectorConfig.Mode.OFFLINE:
        config.mode = ConnectorConfig.Mode.MANUAL
    config.save(update_fields=["settings", "active", "mode", "updated_at"])
    AuditEvent.objects.create(
        actor=user,
        action="integrations.panda.customer_category_mapping_updated",
        entity_type="SourceSnapshot",
        entity_id=str(snapshot.pk),
        after={"customer_category_mappings": settings["customer_category_mappings"]},
    )
    return panda_customer_category_mapping_state(snapshot.pk)


def preview_panda_promotion(snapshot_id=None):
    snapshot = _panda_snapshot(snapshot_id)
    records = snapshot.records.all()
    product_records = list(records.filter(record_type="product_stock"))
    reference_counts = Counter(_text(r.normalized_data.get("sku")) for r in product_records)
    result = {
        "snapshot_id": snapshot.pk,
        "products": len(product_records),
        "active_products": sum(1 for record in product_records if bool(record.normalized_data.get("active"))),
        "inactive_products": sum(1 for record in product_records if not bool(record.normalized_data.get("active"))),
        "customers": records.filter(record_type="customer").count(),
        "suppliers": records.filter(record_type="supplier").count(),
        "negative_stock": 0,
        "zero_stock": 0,
        "positive_stock": 0,
        "missing_stock": 0,
        "invalid_safety_stock": 0,
        "zero_case_quantity": 0,
        "duplicate_reference_groups": sum(1 for count in reference_counts.values() if count > 1),
        "promoted_products": records.filter(
            record_type="product_stock", matched_model="catalog.Product"
        ).exclude(
            matched_object_id=""
        ).count(),
        "promoted_customers": records.filter(
            record_type="customer", matched_model="catalog.Customer"
        ).exclude(
            matched_object_id=""
        ).count(),
        "promoted_suppliers": records.filter(
            record_type="supplier", matched_model="catalog.Supplier"
        ).exclude(
            matched_object_id=""
        ).count(),
    }
    for record in product_records:
        raw = record.raw_data
        if not bool(record.normalized_data.get("active")):
            continue
        quantity = _decimal_or_none(raw.get("Quantity"))
        if quantity is None:
            result["missing_stock"] += 1
        elif quantity < 0:
            result["negative_stock"] += 1
        elif quantity > 0:
            result["positive_stock"] += 1
        else:
            result["zero_stock"] += 1
        minimum = _decimal_or_none(raw.get("MinStock"))
        maximum = _decimal_or_none(raw.get("MaxStock"))
        if minimum is None or maximum is None or minimum < 0 or maximum < minimum:
            result["invalid_safety_stock"] += 1
        case_quantity = _decimal_or_none(raw.get("CaseQuantity"))
        if case_quantity is None or case_quantity <= 0:
            result["zero_case_quantity"] += 1
    result.update(panda_customer_category_mapping_state(snapshot.pk))
    result["already_promoted"] = (
        result["promoted_products"] == result["products"]
        and result["promoted_customers"] == result["customers"]
        and result["promoted_suppliers"] == result["suppliers"]
    )
    result["can_promote"] = result["can_promote_customers"]
    return result


def _unique_code(model, proposed, source_id, max_length):
    proposed = (proposed or f"PANDA-{source_id}")[:max_length]
    if not model.objects.filter(code=proposed).exists():
        return proposed
    suffix = f"-P{source_id}"
    return f"{proposed[:max_length-len(suffix)]}{suffix}"


def _unique_sku(proposed, source_id, duplicate):
    proposed = (proposed or f"PANDA-{source_id}")[:80]
    if not duplicate and not Product.objects.filter(sku=proposed).exists():
        return proposed
    suffix = f"-P{source_id}"
    return f"{proposed[:80-len(suffix)]}{suffix}"


@transaction.atomic
def promote_panda_snapshot(snapshot_id=None, user=None):
    snapshot = _panda_snapshot(snapshot_id, lock=True)
    records = list(snapshot.records.select_for_update().order_by("record_type", "row_number", "pk"))
    mapping_state = panda_customer_category_mapping_state(snapshot.pk)
    if mapping_state["unresolved_customer_category_source_ids"]:
        unresolved = ", ".join(mapping_state["unresolved_customer_category_source_ids"])
        raise ValueError(f"PANDA 客户分类尚未完成显式映射：{unresolved}")
    configured_categories = {
        row["source_id"]: CustomerCategory.objects.get(pk=row["category_id"])
        for row in mapping_state["customer_category_mappings"]
    }
    product_records = [record for record in records if record.record_type == "product_stock"]
    reference_counts = Counter(_text(r.normalized_data.get("sku")) for r in product_records)
    result = defaultdict(int)

    supplier_by_code = {}
    for record in (r for r in records if r.record_type == "supplier"):
        data = record.normalized_data
        source_id = _text(data.get("source_id"))
        supplier = Supplier.objects.filter(source_system="panda", source_id=source_id).first()
        if supplier is None:
            supplier = Supplier(source_system="panda", source_id=source_id)
            supplier.code = _unique_code(Supplier, _text(data.get("code")), source_id, 40)
            result["suppliers_created"] += 1
        else:
            result["suppliers_updated"] += 1
        supplier.name = _text(data.get("name")) or supplier.code
        supplier.country = (_text(data.get("country")) or "CN")[:2].upper()
        supplier.email = _text(data.get("email"))
        supplier.phone = _text(data.get("phone"))[:40]
        supplier.vat_number = _text(data.get("vat_number"))[:32]
        supplier.address = _text(data.get("address"))
        supplier.active = bool(data.get("active"))
        supplier.save()
        supplier_by_code[_text(data.get("code"))] = supplier
        record.match_status = SourceRecord.MatchStatus.MATCHED
        record.matched_model = "catalog.Supplier"
        record.matched_object_id = str(supplier.pk)

    customer_categories = dict(configured_categories)
    for record in (r for r in records if r.record_type == "customer_category"):
        data = record.normalized_data
        source_id = _text(data.get("source_id"))
        category, created = CustomerCategory.objects.update_or_create(
            code=_text(data.get("code"))[:40] or f"PANDA-CAT-{source_id}"[:40],
            defaults={
                "name": _text(data.get("name"))[:120] or f"PANDA category {source_id}",
                "discount_1": _percentage(data.get("discount_1")),
                "discount_2": _percentage(data.get("discount_2")),
                "discount_3": _percentage(data.get("discount_3")),
                "no_discount": bool(data.get("no_discount")),
                "notes": _text(data.get("notes")),
                "active": bool(data.get("active")),
            },
        )
        customer_categories[source_id] = category
        result["customer_categories_created" if created else "customer_categories_updated"] += 1
        record.match_status = SourceRecord.MatchStatus.MATCHED
        record.matched_model = "catalog.CustomerCategory"
        record.matched_object_id = str(category.pk)

    for record in (r for r in records if r.record_type == "customer"):
        data = record.normalized_data
        source_id = _text(data.get("source_id"))
        customer = Customer.objects.filter(source_system="panda", source_id=source_id).first()
        is_new = customer is None
        if is_new:
            customer = Customer(source_system="panda", source_id=source_id)
            customer.code = _unique_code(Customer, _text(data.get("code")), source_id, 40)
            result["customers_created"] += 1
        else:
            result["customers_updated"] += 1
        address_parts = [
            _text(data.get("address")), _text(data.get("post_code")), _text(data.get("city")),
            _text(data.get("province")), _text(data.get("country")),
        ]
        address = ", ".join(part for part in address_parts if part)
        customer.name = _text(data.get("name")) or customer.code
        if is_new:
            customer.market = Customer.Market.UNKNOWN
        category_source_id = _text(data.get("category_source_id"))
        if category_source_id and category_source_id in customer_categories:
            customer.category = customer_categories[category_source_id]
        customer.vat_number = _text(data.get("vat_number"))[:32]
        customer.fiscal_code = _text(data.get("fiscal_code"))[:32]
        customer.recipient_code = _text(data.get("recipient_code"))[:7]
        customer.pec = _text(data.get("pec"))
        customer.email = _text(data.get("email"))
        customer.phone = _text(data.get("phone"))[:40]
        customer.billing_address = address
        customer.shipping_address = address
        customer.active = bool(data.get("active"))
        customer.save()
        record.match_status = SourceRecord.MatchStatus.MATCHED
        record.matched_model = "catalog.Customer"
        record.matched_object_id = str(customer.pk)

    main_location, _ = InventoryLocation.objects.get_or_create(
        code="MAIN", defaults={"name": "Main warehouse", "kind": InventoryLocation.Kind.INTERNAL}
    )
    adjustment_location, _ = InventoryLocation.objects.get_or_create(
        code="PANDA-ADJUSTMENT",
        defaults={"name": "PANDA opening balance", "kind": InventoryLocation.Kind.ADJUSTMENT},
    )

    for record in product_records:
        data = record.normalized_data
        raw = record.raw_data
        source_id = _text(data.get("source_id"))
        source_reference = _text(raw.get("Reference")) or _text(data.get("sku"))
        product = Product.objects.filter(source_system="panda", source_id=source_id).first()
        if product is None:
            product = Product(source_system="panda", source_id=source_id)
            product.sku = _unique_sku(
                _text(data.get("sku")), source_id, reference_counts[_text(data.get("sku"))] > 1
            )
            result["products_created"] += 1
        else:
            result["products_updated"] += 1

        case_quantity = _decimal_or_none(raw.get("CaseQuantity"))
        minimum = _decimal_or_none(raw.get("MinStock"))
        maximum = _decimal_or_none(raw.get("MaxStock"))
        valid_safety = minimum is not None and maximum is not None and minimum >= 0 and maximum >= minimum
        name = _text(data.get("name")) or product.sku
        product.ean = _text(data.get("ean"))[:32]
        product.name_zh = name
        product.name_it = name
        product.name_en = _text(data.get("description"))
        product.units_per_case = int(case_quantity) if case_quantity is not None and case_quantity > 0 else 1
        product.source_units_per_case = case_quantity
        product.purchase_price = _decimal_or_none(data.get("purchase_price")) or Decimal("0")
        product.average_purchase_price = _decimal_or_none(data.get("average_purchase_price"))
        product.last_purchase_quantity = _decimal_or_none(data.get("last_purchase_quantity"))
        product.last_purchase_date = _source_datetime(data.get("last_purchase_date"))
        product.damaged_quantity = _decimal_or_none(data.get("damaged_quantity"))
        product.stock_source_updated_at = _source_datetime(data.get("stock_updated_at"))
        product.purchase_discount = _decimal_or_none(data.get("purchase_discount"))
        product.no_stock = bool(data.get("no_stock"))
        product.wholesale_price = _decimal_or_none(data.get("wholesale_price")) or Decimal("0")
        product.retail_price = _decimal_or_none(data.get("retail_price")) or Decimal("0")
        product.sell_price_3 = _decimal_or_none(raw.get("SellPrice3")) or Decimal("0")
        product.sell_price_4 = _decimal_or_none(raw.get("SellPrice4")) or Decimal("0")
        product.category_code = _text(data.get("category_code"))[:80]
        product.category_name = _text(data.get("category_name"))[:255]
        product.position_code = _text(data.get("position_code"))[:80]
        product.attach_barcodes = _text(data.get("attach_barcodes"))
        product.remark = _text(data.get("remark"))
        product.discount_type_code = data.get("discount_type_code")
        product.tax_type_name = _text(data.get("tax_type_name"))[:80]
        product.sales_unit_code = data.get("sales_unit_code")
        product.package_quantity = _decimal_or_none(data.get("package_quantity"))
        product.image_thumbnail_name = _text(data.get("image_thumbnail_name"))[:255]
        product.image_main_name = _text(data.get("image_main_name"))[:255]
        product.source_created_at = _source_datetime(data.get("source_created_at"))
        product.source_updated_at = _source_datetime(data.get("updated_at"))
        tax_rate = _decimal_or_none(data.get("tax_rate"))
        if tax_rate is not None:
            product.vat_rate = tax_rate * Decimal("100")
        product.supplier = supplier_by_code.get(_text(data.get("supplier_code")))
        product.source_reference = source_reference[:80]
        product.source_min_stock = minimum
        product.source_max_stock = maximum
        product.safety_stock_pending = not valid_safety
        product.active = bool(data.get("active"))
        product.save()

        if product.active and valid_safety:
            _, created = SafetyStockRule.objects.update_or_create(
                product=product,
                location=main_location,
                defaults={"minimum_quantity": minimum, "target_quantity": maximum},
            )
            result["safety_rules_created" if created else "safety_rules_updated"] += 1
        elif product.active:
            result["safety_rules_pending"] += 1
        else:
            result["inactive_products_skipped"] += 1

        quantity = _decimal_or_none(raw.get("Quantity"))
        reference = f"PANDA-OPENING-S{snapshot.pk}-P{source_id}"[:80]
        prior_opening_exists = StockMovement.objects.filter(
            product=product,
            reference__startswith="PANDA-OPENING-",
        ).exists()
        if not product.active:
            result["inactive_stock_skipped"] += 1
        elif quantity is None:
            result["missing_stock_as_zero"] += 1
        elif quantity == 0:
            result["zero_stock"] += 1
        elif not prior_opening_exists:
            if quantity > 0:
                source_location, destination_location = adjustment_location, main_location
                result["positive_stock_movements"] += 1
            else:
                source_location, destination_location = main_location, adjustment_location
                result["negative_stock_movements"] += 1
            create_movement(
                product=product,
                source_location=source_location,
                destination_location=destination_location,
                quantity=abs(quantity),
                reference=reference,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                user=user,
                notes=f"Opening balance from PANDA snapshot {snapshot.pk}",
                allow_negative=True,
            )
        else:
            result["stock_movements_existing"] += 1

        record.match_status = SourceRecord.MatchStatus.MATCHED
        record.matched_model = "catalog.Product"
        record.matched_object_id = str(product.pk)

    SourceRecord.objects.bulk_update(
        records, ["match_status", "matched_model", "matched_object_id"], batch_size=500
    )
    _refresh_snapshot_counters(snapshot)
    AuditEvent.objects.create(
        actor=user,
        action="integrations.panda.promoted",
        entity_type="SourceSnapshot",
        entity_id=str(snapshot.pk),
        after=dict(result),
        source="panda",
        correlation_id=f"panda-promotion-{snapshot.pk}",
    )
    return {"snapshot_id": snapshot.pk, **dict(result)}


def _product_identity_tokens(product):
    tokens = set()
    for value in (product.source_reference, product.ean, product.attach_barcodes):
        for candidate in re.findall(r"[A-Za-z0-9_-]+", _text(value)):
            normalized = re.sub(r"[^A-Z0-9]", "", candidate.upper())
            if normalized and normalized not in {"0", "00", "000", "0000", "000000"}:
                tokens.add(normalized)
    return tokens


def panda_product_repair_plan():
    from fulfillment.models import DeliveryNoteLine
    from inventory.models import InventoryCount, PickingLine
    from purchasing.models import PurchaseOrderLine

    active_products = list(Product.objects.filter(source_system="panda", active=True))
    token_index = defaultdict(set)
    for product in active_products:
        for token in _product_identity_tokens(product):
            token_index[token].add(product.pk)

    business_product_ids = set(
        StockMovement.objects.filter(product__source_system="panda", product__active=False)
        .exclude(reference__startswith="PANDA-OPENING-")
        .filter(reversal_of__isnull=True)
        .values_list("product_id", flat=True)
    )
    for model in (PurchaseOrderLine, InboundShipmentLine, SalesOrderLine, PickingLine, DeliveryNoteLine):
        business_product_ids.update(
            model.objects.filter(product__source_system="panda", product__active=False)
            .values_list("product_id", flat=True)
        )

    mappings = []
    unresolved = []
    for product in Product.objects.filter(pk__in=business_product_ids).order_by("pk"):
        candidates = set()
        for token in _product_identity_tokens(product):
            candidates.update(token_index.get(token, set()))
        item = {
            "source_product_id": product.pk,
            "source_sku": product.sku,
            "target_product_ids": sorted(candidates),
        }
        if len(candidates) == 1:
            item["target_product_id"] = next(iter(candidates))
            mappings.append(item)
        else:
            unresolved.append(item)

    bad_openings = StockMovement.objects.filter(
        product__source_system="panda",
        product__active=False,
        reference__startswith="PANDA-OPENING-",
        reversal__isnull=True,
    )
    active_counts = InventoryCount.objects.filter(
        status__in=[InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW]
    )
    draft_replenishment_lines = ReplenishmentLine.objects.filter(
        run__status=ReplenishmentRun.Status.DRAFT
    )
    return {
        "active_panda_products": len(active_products),
        "inactive_panda_products": Product.objects.filter(source_system="panda", active=False).count(),
        "bad_opening_movements": bad_openings.count(),
        "active_counts": list(active_counts.values("id", "number", "status")),
        "business_product_mappings": mappings,
        "unresolved_business_products": unresolved,
        "draft_replenishment_runs": ReplenishmentRun.objects.filter(status=ReplenishmentRun.Status.DRAFT).count(),
        "draft_replenishment_lines": draft_replenishment_lines.count(),
        "draft_inactive_replenishment_lines": draft_replenishment_lines.filter(product__active=False).count(),
    }


@transaction.atomic
def repair_panda_product_import(user=None):
    from fulfillment.models import DeliveryNoteLine
    from inventory.models import InventoryCount, PickingLine
    from inventory.services import cancel_inventory_count, reverse_movement, start_inventory_count
    from purchasing.models import PurchaseOrderLine
    from purchasing.services import generate_replenishment_run

    plan = panda_product_repair_plan()
    if plan["unresolved_business_products"]:
        raise ValueError("存在无法唯一匹配的停用商品业务记录，修复已中止。")

    result = defaultdict(int)
    for count in InventoryCount.objects.select_for_update().filter(
        status__in=[InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW]
    ):
        cancel_inventory_count(
            inventory_count=count,
            reason="PANDA 已删除历史商品误导入，原盘点快照无效",
            user=user,
        )
        result["inventory_counts_cancelled"] += 1

    for mapping in plan["business_product_mappings"]:
        source_id = mapping["source_product_id"]
        target_id = mapping["target_product_id"]
        result["stock_movements_remapped"] += StockMovement.objects.filter(
            product_id=source_id,
            reversal_of__isnull=True,
        ).exclude(reference__startswith="PANDA-OPENING-").update(product_id=target_id)
        result["purchase_order_lines_remapped"] += PurchaseOrderLine.objects.filter(
            product_id=source_id
        ).update(product_id=target_id)
        result["inbound_shipment_lines_remapped"] += InboundShipmentLine.objects.filter(
            product_id=source_id
        ).update(product_id=target_id)
        result["sales_order_lines_remapped"] += SalesOrderLine.objects.filter(
            product_id=source_id
        ).update(product_id=target_id)
        result["picking_lines_remapped"] += PickingLine.objects.filter(
            product_id=source_id
        ).update(product_id=target_id)
        result["delivery_note_lines_remapped"] += DeliveryNoteLine.objects.filter(
            product_id=source_id
        ).update(product_id=target_id)
        result["business_products_remapped"] += 1

    bad_openings = list(
        StockMovement.objects.select_for_update().filter(
            product__source_system="panda",
            product__active=False,
            reference__startswith="PANDA-OPENING-",
            reversal__isnull=True,
        ).order_by("pk")
    )
    for movement in bad_openings:
        reverse_movement(
            movement=movement,
            reason="撤销误导入的 PANDA 停用商品期初库存",
            user=user,
            allow_negative=True,
        )
        result["bad_opening_movements_reversed"] += 1

    replenishment_run = generate_replenishment_run(user)
    result["replacement_replenishment_run_id"] = replenishment_run.pk

    main_location = InventoryLocation.objects.get(code="MAIN")
    number = f"IC-REPAIR-{timezone.now():%Y%m%d%H%M%S}"
    replacement_count = InventoryCount.objects.create(
        number=number,
        location=main_location,
        notes="PANDA 商品身份与库存修复后重新生成",
        created_by=user,
    )
    start_inventory_count(inventory_count=replacement_count, user=user)
    result["replacement_inventory_count_id"] = replacement_count.pk
    result["replacement_inventory_count_number"] = replacement_count.number
    result["replacement_inventory_count_lines"] = replacement_count.lines.count()

    AuditEvent.objects.create(
        actor=user,
        action="integrations.panda.product_identity_repaired",
        entity_type="Product",
        entity_id="panda",
        before=plan,
        after=dict(result),
        source="repair",
        correlation_id=f"panda-product-repair-{timezone.now():%Y%m%d%H%M%S}",
    )
    return {"plan": plan, "result": dict(result)}


@transaction.atomic
def enrich_panda_product_master(user=None):
    products = {
        product.source_id: product
        for product in Product.objects.select_for_update().filter(source_system="panda")
    }
    changed = []
    missing = 0
    image_metadata = 0
    for record in iter_panda_records():
        if record["record_type"] != "product_stock":
            continue
        data = record["normalized_data"]
        product = products.get(_text(data.get("source_id")))
        if product is None:
            missing += 1
            continue
        product.attach_barcodes = _text(data.get("attach_barcodes"))
        product.remark = _text(data.get("remark"))
        product.average_purchase_price = _decimal_or_none(data.get("average_purchase_price"))
        product.last_purchase_quantity = _decimal_or_none(data.get("last_purchase_quantity"))
        product.last_purchase_date = _source_datetime(data.get("last_purchase_date"))
        product.damaged_quantity = _decimal_or_none(data.get("damaged_quantity"))
        product.stock_source_updated_at = _source_datetime(data.get("stock_updated_at"))
        product.purchase_discount = _decimal_or_none(data.get("purchase_discount"))
        product.no_stock = bool(data.get("no_stock"))
        product.discount_type_code = data.get("discount_type_code")
        product.tax_type_name = _text(data.get("tax_type_name"))[:80]
        product.sales_unit_code = data.get("sales_unit_code")
        product.package_quantity = _decimal_or_none(data.get("package_quantity"))
        product.image_thumbnail_name = _text(data.get("image_thumbnail_name"))[:255]
        product.image_main_name = _text(data.get("image_main_name"))[:255]
        product.source_created_at = _source_datetime(data.get("source_created_at"))
        product.source_updated_at = _source_datetime(data.get("updated_at"))
        tax_rate = _decimal_or_none(data.get("tax_rate"))
        if tax_rate is not None:
            product.vat_rate = tax_rate * Decimal("100")
        image_metadata += int(bool(product.image_thumbnail_name or product.image_main_name))
        changed.append(product)

    fields = [
        "attach_barcodes", "remark", "average_purchase_price", "last_purchase_quantity",
        "last_purchase_date", "damaged_quantity", "stock_source_updated_at", "purchase_discount",
        "no_stock", "discount_type_code", "tax_type_name", "sales_unit_code",
        "package_quantity", "image_thumbnail_name", "image_main_name", "source_created_at",
        "source_updated_at", "vat_rate",
    ]
    Product.objects.bulk_update(changed, fields, batch_size=500)
    AuditEvent.objects.create(
        actor=user,
        action="integrations.panda.product_master_enriched",
        entity_type="Product",
        entity_id="panda",
        after={"products_updated": len(changed), "image_metadata": image_metadata, "missing": missing},
        source="panda",
    )
    return {"products_updated": len(changed), "image_metadata": image_metadata, "missing": missing}
