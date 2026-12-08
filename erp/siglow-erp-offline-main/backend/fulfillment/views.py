from datetime import date
from decimal import Decimal
import hashlib
from math import ceil
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.http import FileResponse
from django.template.response import TemplateResponse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import decorators, response, status, viewsets
from .models import (
    Carrier, DeliveryNote, DeliveryProof, DeliveryTrackingEvent, LogisticsCharge,
    PackingList, PackingListLine,
)
from .serializers import (
    CarrierSerializer, DeliveryNoteSerializer, DeliveryProofSerializer,
    DeliveryTrackingEventSerializer, LogisticsChargeSerializer, PackingListSerializer,
)
from .packing_documents import build_packing_list_pdf, packing_filename
from core.models import AuditEvent
from .services import ship_delivery_note


class CarrierViewSet(viewsets.ModelViewSet):
    queryset = Carrier.objects.select_related("supplier").order_by("name", "code")
    serializer_class = CarrierSerializer
    search_fields = ["code", "name", "contact_name", "email", "phone"]
    ordering_fields = ["code", "name", "active"]

    def destroy(self, request, *args, **kwargs):
        carrier = self.get_object()
        if carrier.delivery_notes.exists() or carrier.charges.exists():
            return response.Response(
                {"detail": "承运商已有业务记录，不能删除；请停用。"}, status=status.HTTP_409_CONFLICT
            )
        return super().destroy(request, *args, **kwargs)


class LogisticsChargeViewSet(viewsets.ModelViewSet):
    queryset = LogisticsCharge.objects.select_related(
        "delivery_note__order", "carrier", "created_by", "confirmed_by"
    ).prefetch_related("expense_allocations", "supplier_invoices", "legacy_supplier_invoices")
    serializer_class = LogisticsChargeSerializer
    search_fields = ["number", "delivery_note__number", "delivery_note__order__number", "carrier__name", "invoice_number"]
    ordering_fields = ["charge_date", "amount", "status", "invoice_date", "due_date"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def destroy(self, request, *args, **kwargs):
        item = self.get_object()
        if item.status != LogisticsCharge.Status.DRAFT:
            return response.Response(
                {"detail": "只有草稿物流费用可以删除；已确认记录必须保留审计轨迹。"},
                status=status.HTTP_409_CONFLICT,
            )
        return super().destroy(request, *args, **kwargs)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def confirm(self, request, pk=None):
        from finance.models import ExpenseAllocation

        item = LogisticsCharge.objects.select_for_update(of=("self",)).select_related(
            "delivery_note__order", "carrier"
        ).get(pk=self.get_object().pk)
        if item.status != LogisticsCharge.Status.DRAFT:
            return response.Response({"detail": "只有草稿物流费用可以确认。"}, status=status.HTTP_409_CONFLICT)
        item.full_clean()
        lines = list(item.delivery_note.lines.select_related("product", "order_line"))
        if not lines:
            return response.Response({"detail": "DDT 没有商品明细，不能分摊物流费用。"}, status=status.HTTP_409_CONFLICT)
        if item.allocation_method == LogisticsCharge.AllocationMethod.ORDER:
            weights = [(None, Decimal("1"))]
        else:
            by_product = {}
            for line in lines:
                if item.allocation_method == LogisticsCharge.AllocationMethod.VALUE:
                    weight = line.quantity * line.order_line.unit_price
                elif item.allocation_method == LogisticsCharge.AllocationMethod.WEIGHT:
                    weight = line.quantity * Decimal(str(line.product.weight_kg or 0))
                else:
                    weight = line.quantity
                by_product[line.product_id] = by_product.get(line.product_id, Decimal("0")) + weight
            if not any(by_product.values()):
                return response.Response(
                    {"detail": "所选分摊方法缺少有效基础数据。"}, status=status.HTTP_409_CONFLICT
                )
            weights = list(by_product.items())
        total_weight = sum((weight for _, weight in weights), Decimal("0"))
        allocated = Decimal("0")
        for index, (product_id, weight) in enumerate(weights, start=1):
            share = item.amount - allocated if index == len(weights) else (item.amount * weight / total_weight).quantize(Decimal("0.01"))
            allocated += share
            ExpenseAllocation.objects.create(
                number=f"EXP-{item.number}-{index:02d}", expense_type=ExpenseAllocation.ExpenseType.FREIGHT,
                expense_date=item.charge_date, sales_order=item.delivery_note.order, product_id=product_id,
                amount=share, currency=item.currency, exchange_rate_to_eur=item.exchange_rate_to_eur,
                logistics_charge=item, notes=f"DDT {item.delivery_note.number} · {item.get_allocation_method_display()}",
                created_by=request.user,
            )
        item.status = LogisticsCharge.Status.CONFIRMED
        item.confirmed_by = request.user
        item.confirmed_at = timezone.now()
        item.save(update_fields=["status", "confirmed_by", "confirmed_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.logistics_charge.confirmed",
            entity_type="LogisticsCharge", entity_id=str(item.pk),
            after={"number": item.number, "amount": str(item.amount), "allocation_count": len(weights)},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"], url_path="match-invoice")
    @transaction.atomic
    def match_invoice(self, request, pk=None):
        from finance.models import SupplierInvoice

        item = LogisticsCharge.objects.select_for_update(of=("self",)).select_related("carrier__supplier").get(pk=self.get_object().pk)
        if item.status not in [LogisticsCharge.Status.CONFIRMED, LogisticsCharge.Status.INVOICED]:
            return response.Response({"detail": "物流费用确认后才能匹配供应商发票。"}, status=status.HTTP_409_CONFLICT)
        if not item.carrier.supplier_id:
            return response.Response({"detail": "承运商尚未关联供应商主数据。"}, status=status.HTTP_409_CONFLICT)
        invoice_number = str(request.data.get("invoice_number") or item.invoice_number).strip()
        invoice_date = request.data.get("invoice_date") or item.invoice_date or item.charge_date
        due_date = request.data.get("due_date") or item.due_date
        if not invoice_number:
            return response.Response({"invoice_number": ["物流发票号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        invoice = SupplierInvoice.objects.filter(
            supplier=item.carrier.supplier, number=invoice_number
        ).first()
        created = invoice is None
        if created:
            invoice = SupplierInvoice.objects.create(
                logistics_charge=item, number=invoice_number, supplier=item.carrier.supplier,
                invoice_date=invoice_date, due_date=due_date, currency=item.currency,
                net_amount=item.amount, vat_amount=Decimal("0"), total_amount=item.amount,
                exchange_rate_to_eur=item.exchange_rate_to_eur,
                notes=f"物流费用 {item.number} / DDT {item.delivery_note.number}",
                created_by=request.user,
            )
        if not created:
            if invoice.status != SupplierInvoice.Status.DRAFT:
                return response.Response({"detail": "只能向草稿供应商发票追加物流费用。"}, status=status.HTTP_409_CONFLICT)
            if invoice.currency.upper() != item.currency.upper():
                return response.Response({"detail": "同一供应商发票中的物流费用币种必须一致。"}, status=status.HTTP_409_CONFLICT)
        invoice.logistics_charges.add(item)
        combined_net = sum((charge.amount for charge in invoice.logistics_charges.all()), Decimal("0"))
        invoice.net_amount = combined_net
        invoice.total_amount = combined_net + invoice.vat_amount
        invoice.save(update_fields=["net_amount", "total_amount", "updated_at"])
        item.invoice_number = invoice.number
        item.invoice_date = invoice.invoice_date
        item.due_date = invoice.due_date
        item.status = LogisticsCharge.Status.INVOICED
        item.save(update_fields=["invoice_number", "invoice_date", "due_date", "status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.logistics_charge.invoice_matched",
            entity_type="LogisticsCharge", entity_id=str(item.pk),
            after={"supplier_invoice": invoice.number, "created": created},
        )
        return response.Response(self.get_serializer(item).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @decorators.action(detail=True, methods=["post"], url_path="create-payment-request")
    @transaction.atomic
    def create_payment_request(self, request, pk=None):
        from finance.models import PaymentRequest

        item = self.get_object()
        invoice = item.supplier_invoices.order_by("-invoice_date", "-id").first()
        if not invoice:
            invoice = item.legacy_supplier_invoices.order_by("-invoice_date", "-id").first()
        if not invoice or invoice.status != invoice.Status.APPROVED:
            return response.Response(
                {"detail": "供应商发票审核后才能建立付款申请。"}, status=status.HTTP_409_CONFLICT
            )
        if invoice.outstanding_amount <= 0:
            return response.Response({"detail": "供应商发票已无待付余额。"}, status=status.HTTP_409_CONFLICT)
        payment_request, created = PaymentRequest.objects.get_or_create(
            supplier_invoice=invoice, status=PaymentRequest.Status.DRAFT,
            defaults={
                "number": f"PAY-{item.number}", "requested_amount": invoice.outstanding_amount,
                "requested_date": timezone.localdate(), "planned_payment_date": invoice.due_date,
                "reason": f"物流费用 {item.number}", "requested_by": request.user,
            },
        )
        return response.Response(
            {"id": payment_request.pk, "number": payment_request.number, "created": created},
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class DeliveryNoteViewSet(viewsets.ModelViewSet):
    queryset = DeliveryNote.objects.select_related("order__customer", "source_location", "carrier_account").prefetch_related(
        "lines__product", "lines__order_line", "lines__invoice_lines__invoice", "packing_lists",
        "tracking_events__recorded_by", "proofs__uploaded_by", "logistics_charges__carrier",
    ).order_by("-issue_date", "-id")
    serializer_class = DeliveryNoteSerializer
    search_fields = ["number", "order__number", "order__customer__name", "tracking_number"]

    def create(self, request, *args, **kwargs):
        return response.Response(
            {"detail": "DDT 必须由已完成扫码校验的配货单生成，不能直接新建。"},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def destroy(self, request, *args, **kwargs):
        return response.Response(
            {"detail": "DDT 属于可审计业务单据，不能删除；草稿请使用取消操作。"},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        note = DeliveryNote.objects.select_for_update().get(pk=pk)
        if note.status != DeliveryNote.Status.DRAFT:
            return response.Response({"detail": "只有草稿 DDT 可以取消。"}, status=status.HTTP_409_CONFLICT)
        if note.invoices.exclude(status="cancelled").exists():
            return response.Response({"detail": "DDT 已关联有效发票，不能取消。"}, status=status.HTTP_409_CONFLICT)
        if note.packing_lists.filter(status=PackingList.Status.FINALIZED).exists():
            return response.Response({"detail": "DDT 存在已确认装箱单，请先按受控流程取消装箱单。"}, status=status.HTTP_409_CONFLICT)
        note.packing_lists.filter(status=PackingList.Status.DRAFT).update(status=PackingList.Status.CANCELLED)
        note.status = DeliveryNote.Status.CANCELLED
        note.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.delivery_note.cancelled",
            entity_type="DeliveryNote", entity_id=str(note.id),
            before={"status": DeliveryNote.Status.DRAFT}, after={"status": note.status},
        )
        return response.Response(self.get_serializer(note).data)

    @decorators.action(detail=True, methods=["post"])
    def ship(self, request, pk=None):
        try:
            note = ship_delivery_note(self.get_object(), request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(note).data)

    @decorators.action(detail=True, methods=["post"], url_path="tracking-events")
    @transaction.atomic
    def add_tracking_event(self, request, pk=None):
        note = DeliveryNote.objects.select_for_update().get(pk=self.get_object().pk)
        if note.status != DeliveryNote.Status.SHIPPED:
            return response.Response({"detail": "只有已发货 DDT 可以登记物流轨迹。"}, status=status.HTTP_409_CONFLICT)
        serializer = DeliveryTrackingEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        event = serializer.save(delivery_note=note, recorded_by=request.user)
        note.tracking_status = event.status
        note.last_tracking_at = event.event_at
        if event.status == "delivered":
            note.delivered_at = event.event_at
        note.save(update_fields=["tracking_status", "last_tracking_at", "delivered_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.delivery_tracking.recorded",
            entity_type="DeliveryNote", entity_id=str(note.pk),
            after={"status": event.status, "event_at": event.event_at.isoformat()},
        )
        return response.Response(DeliveryTrackingEventSerializer(event).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="proofs")
    @transaction.atomic
    def upload_proof(self, request, pk=None):
        note = self.get_object()
        if note.status != DeliveryNote.Status.SHIPPED:
            return response.Response({"detail": "只有已发货 DDT 可以上传签收凭证。"}, status=status.HTTP_409_CONFLICT)
        document = request.FILES.get("document")
        if not document:
            return response.Response({"document": ["请选择签收凭证文件。"]}, status=status.HTTP_400_BAD_REQUEST)
        digest = hashlib.sha256()
        for chunk in document.chunks():
            digest.update(chunk)
        document.seek(0)
        captured_at = parse_datetime(str(request.data.get("captured_at") or "")) or timezone.now()
        proof = DeliveryProof.objects.create(
            delivery_note=note, document=document, original_filename=document.name,
            checksum_sha256=digest.hexdigest(), captured_at=captured_at,
            notes=str(request.data.get("notes") or ""), uploaded_by=request.user,
        )
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.delivery_proof.uploaded",
            entity_type="DeliveryNote", entity_id=str(note.pk),
            after={"proof_id": proof.pk, "filename": proof.original_filename, "sha256": proof.checksum_sha256},
        )
        return response.Response(DeliveryProofSerializer(proof).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["get"])
    def printable(self, request, pk=None):
        return TemplateResponse(request, "documents/delivery_note.html", {"note": self.get_object()})

    @decorators.action(detail=True, methods=["post"], url_path="create-packing-list")
    @transaction.atomic
    def create_packing_list(self, request, pk=None):
        note = self.get_object()
        if note.status != DeliveryNote.Status.DRAFT:
            return response.Response({"detail": "只有草稿 DDT 可以建立装箱单。"}, status=status.HTTP_409_CONFLICT)
        shipping_address = (note.shipping_address or note.order.shipping_address or "").strip()
        if not shipping_address:
            return response.Response({"detail": "DDT 缺少收货地址，不能建立装箱单。"}, status=status.HTTP_409_CONFLICT)
        number = str(request.data.get("number", "")).strip()
        if not number:
            return response.Response({"number": ["装箱单号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        if note.packing_lists.exclude(status=PackingList.Status.CANCELLED).exists():
            return response.Response({"detail": "该发货批次已经生成装箱单。"}, status=status.HTTP_409_CONFLICT)
        quotation = getattr(note.order, "source_quotation", None)
        previous = note.packing_lists.order_by("-revision", "-id").first()
        try:
            packing = PackingList.objects.create(
                number=number, quotation=quotation, order=note.order, delivery_note=note,
                revision=(previous.revision + 1) if previous else 1,
                supersedes=previous if previous and previous.status == PackingList.Status.CANCELLED else None,
                customer_name_snapshot=note.order.customer.name,
                shipping_address_snapshot=shipping_address,
                issue_date=request.data.get("issue_date") or date.today(),
                notes=request.data.get("notes", ""), created_by=request.user,
            )
        except IntegrityError:
            return response.Response(
                {"detail": "该 DDT 已存在有效装箱单，请刷新后查看。"}, status=status.HTTP_409_CONFLICT
            )
        for line in note.lines.select_related("product"):
            units = Decimal(str(line.product.units_per_case or 1))
            PackingListLine.objects.create(
                packing_list=packing, product=line.product, sku_snapshot=line.product.sku,
                description=line.order_line.description or line.product.name_zh,
                quantity=line.quantity, units_per_carton=units,
                carton_count=max(1, ceil(line.quantity / units)),
            )
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.delivery_note.packing_list_created",
            entity_type="DeliveryNote", entity_id=str(note.id),
            after={"packing_list_id": packing.id, "number": packing.number},
        )
        return response.Response(PackingListSerializer(packing).data, status=status.HTTP_201_CREATED)


class PackingListViewSet(viewsets.ModelViewSet):
    http_method_names = ["get", "put", "patch", "post", "head", "options"]
    queryset = PackingList.objects.select_related("quotation", "order", "delivery_note", "created_by").prefetch_related("lines__product", "cartons__items__packing_line").order_by("-issue_date", "-id")
    serializer_class = PackingListSerializer

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        packing = PackingList.objects.select_for_update().get(pk=pk)
        if packing.status == PackingList.Status.CANCELLED:
            return response.Response(self.get_serializer(packing).data)
        if packing.delivery_note_id and packing.delivery_note.status != DeliveryNote.Status.DRAFT:
            return response.Response({"detail": "DDT 已发货或取消，装箱单不能取消。"}, status=status.HTTP_409_CONFLICT)
        before = packing.status
        packing.status = PackingList.Status.CANCELLED
        packing.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fulfillment.packing_list.cancelled",
            entity_type="PackingList", entity_id=str(packing.id),
            before={"status": before}, after={"status": packing.status},
        )
        return response.Response(self.get_serializer(packing).data)

    @decorators.action(detail=True, methods=["post"])
    def finalize(self, request, pk=None):
        packing = self.get_object()
        if packing.status != PackingList.Status.DRAFT:
            return response.Response({"detail": "只有装箱单草稿可以确认。"}, status=status.HTTP_409_CONFLICT)
        for line in packing.lines.all():
            if line.net_weight_kg is None or line.gross_weight_kg is None or not line.dimensions_cm:
                return response.Response({"detail": "正式装箱单必须填写每个商品行的箱数、净重、毛重和外箱尺寸；体积由系统计算。"}, status=status.HTTP_409_CONFLICT)
            try:
                line.full_clean()
                line.save(update_fields=["volume_cbm"])
            except ValidationError as exc:
                return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        if packing.delivery_note_id:
            cartons = list(packing.cartons.prefetch_related("items").all())
            if not cartons:
                return response.Response(
                    {"detail": "正式装箱单必须建立逐箱明细（箱号、重量、尺寸及每箱SKU数量）。"},
                    status=status.HTTP_409_CONFLICT,
                )
            allocated = {}
            for carton in cartons:
                try:
                    carton.full_clean()
                except ValidationError as exc:
                    return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
                if not carton.items.exists():
                    return response.Response(
                        {"detail": f"箱号 {carton.carton_number} 尚未分配商品。"},
                        status=status.HTTP_409_CONFLICT,
                    )
                for item in carton.items.all():
                    allocated[item.packing_line_id] = allocated.get(item.packing_line_id, Decimal("0")) + item.quantity
            expected_allocations = {line.id: line.quantity for line in packing.lines.all()}
            if allocated != expected_allocations:
                return response.Response(
                    {"detail": "逐箱SKU数量合计必须与装箱商品行数量完全一致。"},
                    status=status.HTTP_409_CONFLICT,
                )
        if packing.delivery_note_id:
            packed = {}
            for line in packing.lines.all():
                packed[line.product_id] = packed.get(line.product_id, Decimal("0")) + line.quantity
            expected = {}
            for line in packing.delivery_note.lines.all():
                expected[line.product_id] = expected.get(line.product_id, Decimal("0")) + line.quantity
            if packed != expected:
                return response.Response(
                    {"detail": "装箱数量必须与该发货批次DDT的实际数量完全一致。"},
                    status=status.HTTP_409_CONFLICT,
                )
        packing.status = PackingList.Status.FINALIZED
        packing.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="fulfillment.packing_list.finalized", entity_type="PackingList", entity_id=str(packing.id), after={"status": packing.status})
        return response.Response(self.get_serializer(packing).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        packing = self.get_object()
        if packing.status != PackingList.Status.FINALIZED:
            return response.Response(
                {"detail": "只有已确认装箱单可以下载正式 PDF。"}, status=status.HTTP_409_CONFLICT
            )
        return FileResponse(build_packing_list_pdf(packing), as_attachment=True, filename=packing_filename(packing), content_type="application/pdf")
