from io import BytesIO
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.http import HttpResponse
from django.db import transaction
from django.db.models import Count, Prefetch, Q, Sum
from django.utils import timezone
from openpyxl import Workbook
from rest_framework import decorators, response, status, viewsets
from integrations.jobs import prepare_outbound_job
from integrations.serializers import IntegrationJobSerializer
from core.models import AuditEvent

from .imports import convert_inbound_batch, validate_inbound_workbook
from .models import (
    FactoryInventoryDocument, FactoryInventorySnapshot, FactoryInventoryVerification, InboundImportBatch, InboundReceipt, InboundShipment, PurchaseOrder,
    ReplenishmentLine, ReplenishmentRun, LandedCost, LandedCostAllocation, InventoryValuationLayer,
    SupplierFactorySite, FactoryProductionTask, FactoryProductionUpdate, FactoryInventoryMovement, InboundShipmentLine,
    SupplierProformaInvoice,
)
from .serializers import (
    InboundImportBatchListSerializer,
    InboundImportBatchSerializer,
    InboundReceiptSerializer,
    InboundReceiptRequestSerializer,
    InboundShipmentSerializer,
    PurchaseOrderSerializer,
    ReplenishmentRunListSerializer,
    ReplenishmentRunSerializer,
    LandedCostSerializer,
    FactoryInventorySnapshotSerializer,
    FactoryInventoryVerificationSerializer, FactoryInventoryVerificationRequestSerializer,
    FactoryInventoryDocumentSerializer,
    SupplierFactorySiteSerializer, FactoryProductionTaskSerializer, FactoryProductionProgressSerializer,
    FactoryOwnershipTransferSerializer, FactoryInventoryMovementSerializer,
    SupplierProformaInvoiceSerializer,
)


class SupplierProformaInvoiceViewSet(viewsets.ModelViewSet):
    queryset = SupplierProformaInvoice.objects.select_related(
        "purchase_order__supplier", "created_by"
    ).prefetch_related("lines__purchase_order_line__product")
    serializer_class = SupplierProformaInvoiceSerializer
    search_fields = ["number", "purchase_order__number", "purchase_orders__number", "purchase_order__supplier__name", "purchase_orders__supplier__name"]
    ordering_fields = ["pi_date", "revision", "created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        purchase_order = self.request.query_params.get("purchase_order")
        status_value = self.request.query_params.get("status")
        if purchase_order:
            queryset = queryset.filter(
                Q(purchase_order_id=purchase_order) | Q(purchase_orders__id=purchase_order)
            ).distinct()
        if status_value:
            queryset = queryset.filter(status=status_value)
        return queryset

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def confirm(self, request, pk=None):
        record = SupplierProformaInvoice.objects.select_for_update().select_related(
            "purchase_order"
        ).get(pk=self.get_object().pk)
        if record.status != SupplierProformaInvoice.Status.DRAFT:
            return response.Response(
                {"detail": "只有草稿供应商 PI 可以确认。"}, status=status.HTTP_409_CONFLICT
            )
        orders = list(record.purchase_orders.all()) or ([record.purchase_order] if record.purchase_order_id else [])
        order_ids = [order.pk for order in orders]
        superseded_ids = list(SupplierProformaInvoice.objects.filter(
            Q(purchase_orders__id__in=order_ids) | Q(purchase_order_id__in=order_ids),
            status=SupplierProformaInvoice.Status.CONFIRMED,
        ).exclude(pk=record.pk).values_list("pk", flat=True).distinct())
        SupplierProformaInvoice.objects.filter(pk__in=superseded_ids).update(
            status=SupplierProformaInvoice.Status.SUPERSEDED
        )
        record.status = SupplierProformaInvoice.Status.CONFIRMED
        record.confirmed_at = timezone.now()
        record.save(update_fields=["status", "confirmed_at", "updated_at"])
        for order in orders:
            order.supplier_pi_number = record.number
            order.supplier_pi_date = record.pi_date
            order.supplier_pi_confirmed = True
            order.save(update_fields=[
                "supplier_pi_number", "supplier_pi_date", "supplier_pi_confirmed", "updated_at"
            ])
        AuditEvent.objects.create(
            actor=request.user, action="purchasing.supplier_pi.confirmed",
            entity_type="SupplierProformaInvoice", entity_id=str(record.pk),
            after={
                "purchase_orders": [order.number for order in orders],
                "number": record.number, "revision": record.revision,
                "superseded_ids": superseded_ids,
            },
        )
        return response.Response(self.get_serializer(record).data)


class SupplierFactorySiteViewSet(viewsets.ModelViewSet):
    queryset = SupplierFactorySite.objects.select_related("supplier").order_by("supplier__name", "code")
    serializer_class = SupplierFactorySiteSerializer
    search_fields = ["code", "name", "supplier__name", "address"]


class FactoryProductionTaskViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = FactoryProductionTask.objects.select_related(
        "purchase_order_line__order__supplier", "purchase_order_line__product__sales_uom", "factory_site"
    ).prefetch_related("updates__created_by")
    serializer_class = FactoryProductionTaskSerializer
    search_fields = ["purchase_order_line__order__number", "purchase_order_line__product__sku", "purchase_order_line__product__name_zh", "purchase_order_line__order__supplier__name"]
    ordering_fields = ["expected_completion_date", "created_at", "status"]

    def get_queryset(self):
        queryset = super().get_queryset()
        for field in ("status", "ownership_status", "factory_site"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        supplier = self.request.query_params.get("supplier")
        purchase_order = self.request.query_params.get("purchase_order")
        if supplier:
            queryset = queryset.filter(purchase_order_line__order__supplier_id=supplier)
        if purchase_order:
            queryset = queryset.filter(purchase_order_line__order_id=purchase_order)
        return queryset

    @staticmethod
    def _derive_status(task):
        allocated=sum((task.in_production_quantity,task.completed_quantity,task.rejected_quantity,task.staged_quantity,task.dispatched_quantity),Decimal("0"))
        unstarted=max(Decimal("0"),task.planned_quantity-allocated)
        if task.dispatched_quantity and not any((unstarted,task.in_production_quantity,task.completed_quantity,task.staged_quantity)): return FactoryProductionTask.Status.DISPATCHED
        if task.dispatched_quantity: return FactoryProductionTask.Status.PARTIALLY_DISPATCHED
        if task.staged_quantity: return FactoryProductionTask.Status.STAGED
        if task.completed_quantity: return FactoryProductionTask.Status.COMPLETED
        if task.in_production_quantity: return FactoryProductionTask.Status.IN_PRODUCTION
        if task.rejected_quantity and not unstarted: return FactoryProductionTask.Status.REJECTED
        return FactoryProductionTask.Status.PENDING

    @decorators.action(detail=True,methods=["post"],url_path="report-progress")
    @transaction.atomic
    def report_progress(self,request,pk=None):
        task=FactoryProductionTask.objects.select_for_update(of=("self",)).select_related("purchase_order_line__order__supplier","purchase_order_line__product__sales_uom").get(pk=self.get_object().pk)
        payload=FactoryProductionProgressSerializer(data=request.data,context={"task":task});payload.is_valid(raise_exception=True);data=payload.validated_data
        source,target,amount=data["source_stage"],data["target_stage"],data["quantity"]
        field_map={"in_production":"in_production_quantity","completed":"completed_quantity","rejected":"rejected_quantity","staged":"staged_quantity"}
        allocated=sum((task.in_production_quantity,task.completed_quantity,task.rejected_quantity,task.staged_quantity,task.dispatched_quantity),Decimal("0"))
        available=task.planned_quantity-allocated if source=="unstarted" else getattr(task,field_map[source])
        if amount>available:
            return response.Response({"detail":f"本次流转数量 {amount} 超过来源阶段可用数量 {available}。"},status=status.HTTP_409_CONFLICT)
        if source!="unstarted": setattr(task,field_map[source],getattr(task,field_map[source])-amount)
        setattr(task,field_map[target],getattr(task,field_map[target])+amount)
        task.factory_site=data["factory_site"];task.status=self._derive_status(task);task.notes=data.get("notes","");task.updated_by=request.user
        task.save(update_fields=["in_production_quantity","completed_quantity","rejected_quantity","staged_quantity","factory_site","status","notes","updated_by","updated_at"])
        FactoryProductionUpdate.objects.create(task=task,report_date=data["report_date"],status=task.status,source_stage=source,target_stage=target,quantity_delta=amount,factory_site=task.factory_site,in_production_quantity=task.in_production_quantity,completed_quantity=task.completed_quantity,rejected_quantity=task.rejected_quantity,staged_quantity=task.staged_quantity,dispatched_quantity=task.dispatched_quantity,notes=data.get("notes",""),created_by=request.user)
        AuditEvent.objects.create(actor=request.user,action="purchasing.factory_production.transition",entity_type="FactoryProductionTask",entity_id=str(task.pk),after={"source":source,"target":target,"quantity":str(amount),"status":task.status})
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True,methods=["post"],url_path="transfer-title")
    @transaction.atomic
    def transfer_title(self,request,pk=None):
        task=FactoryProductionTask.objects.select_for_update().get(pk=self.get_object().pk)
        payload=FactoryOwnershipTransferSerializer(data=request.data);payload.is_valid(raise_exception=True);data=payload.validated_data
        task.ownership_status=data["ownership_status"];task.title_transfer_date=data.get("title_transfer_date");task.title_evidence_reference=data.get("title_evidence_reference","")
        if data.get("notes"): task.notes=data["notes"]
        task.updated_by=request.user;task.save(update_fields=["ownership_status","title_transfer_date","title_evidence_reference","notes","updated_by","updated_at"])
        AuditEvent.objects.create(actor=request.user,action="purchasing.factory_production.title_transferred",entity_type="FactoryProductionTask",entity_id=str(task.pk),after={"ownership_status":task.ownership_status,"title_transfer_date":str(task.title_transfer_date or ""),"title_evidence_reference":task.title_evidence_reference})
        return response.Response(self.get_serializer(task).data)


class FactoryInventoryMovementViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = FactoryInventoryMovement.objects.select_related("product", "supplier", "document_line__document")
    serializer_class = FactoryInventoryMovementSerializer
    search_fields = ["product__sku", "product__name_zh", "supplier__name", "source_reference"]
    ordering_fields = ["movement_date", "created_at"]


class FactoryInventorySnapshotViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = FactoryInventorySnapshot.objects.select_related("product", "supplier", "verification__verified_by", "verification__adjustment_movement")
    serializer_class = FactoryInventorySnapshotSerializer
    search_fields = ["product__sku", "product__name_zh", "supplier__name", "source_reference"]
    ordering_fields = ["snapshot_date", "product__sku", "inventory_type", "quantity"]

    def get_queryset(self):
        queryset = super().get_queryset()
        inventory_type = self.request.query_params.get("inventory_type")
        return queryset.filter(inventory_type=inventory_type) if inventory_type else queryset

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def verify(self, request, pk=None):
        snapshot = FactoryInventorySnapshot.objects.select_for_update(of=("self",)).select_related("product").get(pk=pk)
        if snapshot.provenance_status != "legacy_unverified":
            return response.Response({"detail": "只有历史待核验库存可以执行核验。"}, status=status.HTTP_409_CONFLICT)
        if FactoryInventoryVerification.objects.filter(source_snapshot=snapshot).exists():
            return response.Response({"detail": "该历史库存已经完成核验，不允许重复核验。"}, status=status.HTTP_409_CONFLICT)
        latest = FactoryInventorySnapshot.objects.filter(product_id=snapshot.product_id, supplier_id=snapshot.supplier_id, inventory_type=snapshot.inventory_type).order_by("-created_at", "-id").first()
        if not latest or latest.pk != snapshot.pk:
            return response.Response({"detail": "该记录已不是当前账面余额，请刷新后核验最新记录。"}, status=status.HTTP_409_CONFLICT)
        payload = FactoryInventoryVerificationRequestSerializer(data=request.data, context={"snapshot": snapshot})
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        difference = data["verified_quantity"] - snapshot.quantity
        verification = FactoryInventoryVerification.objects.create(source_snapshot=snapshot, original_quantity=snapshot.quantity, verified_quantity=data["verified_quantity"], quantity_difference=difference, verification_date=data["verification_date"], evidence_reference=data["evidence_reference"], notes=data["notes"], verified_by=request.user)
        if difference:
            movement = FactoryInventoryMovement.objects.create(product=snapshot.product, supplier=snapshot.supplier, inventory_type=snapshot.inventory_type, quantity_delta=difference, balance_after=data["verified_quantity"], movement_date=data["verification_date"], source_reference=f"FV-{verification.pk}", ownership_status="company_owned", provenance_status="verified", created_by=request.user)
            verification.adjustment_movement = movement
            verification.save(update_fields=["adjustment_movement", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="purchasing.factory_inventory.verified", entity_type="FactoryInventoryVerification", entity_id=str(verification.pk), before={"snapshot": snapshot.pk, "quantity": str(snapshot.quantity), "provenance_status": snapshot.provenance_status}, after={"verified_quantity": str(data["verified_quantity"]), "difference": str(difference), "evidence_reference": data["evidence_reference"]})
        return response.Response(FactoryInventoryVerificationSerializer(verification).data, status=status.HTTP_201_CREATED)


def _factory_inventory_effective(snapshot):
    if not snapshot:
        return Decimal("0"), "verified", None
    verification = getattr(snapshot, "verification", None)
    if verification:
        return verification.verified_quantity, "verified", verification
    return snapshot.quantity, snapshot.provenance_status, None


def _factory_inventory_balance(*, product_id, supplier_id, inventory_type):
    latest = FactoryInventorySnapshot.objects.select_related("verification").filter(product_id=product_id, supplier_id=supplier_id, inventory_type=inventory_type).order_by("-created_at", "-id").first()
    return _factory_inventory_effective(latest)[0]


class FactoryInventoryDocumentViewSet(viewsets.ModelViewSet):
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    queryset = FactoryInventoryDocument.objects.select_related(
        "supplier", "purchase_order", "inbound_shipment"
    ).prefetch_related("purchase_orders", "lines__product", "lines__purchase_order_line")
    serializer_class = FactoryInventoryDocumentSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        for field in ("status", "document_type", "supplier", "purchase_order"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        return queryset

    @decorators.action(detail=False, methods=["get"])
    def balances(self, request):
        rows = FactoryInventorySnapshot.objects.select_related("product", "supplier", "verification__verified_by").order_by(
            "product_id", "supplier_id", "inventory_type", "-created_at", "-id"
        )
        latest = {}
        for item in rows:
            key = (item.product_id, item.supplier_id, item.inventory_type)
            latest.setdefault(key, item)
        result = []
        for item in latest.values():
            quantity, provenance_status, verification = _factory_inventory_effective(item)
            result.append({"id": item.pk, "product": item.product_id, "sku": item.product.sku, "product_name": item.product.name_zh, "supplier": item.supplier_id, "supplier_name": item.supplier.name if item.supplier else "", "inventory_type": item.inventory_type, "quantity": quantity, "original_quantity": item.quantity, "as_of": item.snapshot_date, "source_reference": item.source_reference, "provenance_status": provenance_status, "verification_id": verification.pk if verification else None, "verification_date": verification.verification_date if verification else None, "evidence_reference": verification.evidence_reference if verification else "", "verified_by": verification.verified_by.username if verification and verification.verified_by else ""})
        return response.Response(result)

    @decorators.action(detail=True, methods=["post"], url_path="post")
    @transaction.atomic
    def post_document(self, request, pk=None):
        document = FactoryInventoryDocument.objects.select_for_update(of=("self",)).select_related(
            "supplier", "purchase_order", "inbound_shipment", "reversal_of"
        ).get(pk=self.get_object().pk)
        if document.status == FactoryInventoryDocument.Status.POSTED:
            return response.Response(self.get_serializer(document).data)
        if document.status != FactoryInventoryDocument.Status.DRAFT:
            return response.Response({"detail": "只有草稿供应链库存单可以过账。"}, status=status.HTTP_409_CONFLICT)
        lines = list(document.lines.select_for_update(of=("self",)).select_related(
            "product", "purchase_order_line__order", "production_task", "inbound_shipment_line__shipment"
        ))
        if not lines:
            return response.Response({"detail": "供应链库存单没有明细。"}, status=status.HTTP_409_CONFLICT)
        selected_orders = list(document.purchase_orders.all())
        if not selected_orders and document.purchase_order_id:
            selected_orders = [document.purchase_order]
        selected_order_ids = {order.pk for order in selected_orders}
        if document.document_type == FactoryInventoryDocument.DocumentType.RECEIPT:
            allowed_statuses = {
                PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.SENT,
                PurchaseOrder.Status.SUPPLIER_CONFIRMED, PurchaseOrder.Status.PARTIALLY_RECEIVED,
            }
            if not selected_orders or any(order.status not in allowed_statuses for order in selected_orders):
                return response.Response({"detail": "所有关联采购订单必须已确认且未取消。"}, status=status.HTTP_409_CONFLICT)
            if document.ownership_status != FactoryProductionTask.OwnershipStatus.COMPANY_OWNED or not document.title_transfer_date or not document.title_evidence_reference.strip():
                return response.Response({"detail": "国内入库必须先完成权属转移并填写日期和凭证。"}, status=status.HTTP_409_CONFLICT)
        balances = {}
        shipment_updates = []
        reverse_shipment_updates = []
        task_updates = []
        original = document.reversal_of
        if original and (original.status != FactoryInventoryDocument.Status.POSTED or original.reversals.filter(status=FactoryInventoryDocument.Status.POSTED).exists()):
            return response.Response({"detail": "原单未过账或已经完成冲销。"}, status=status.HTTP_409_CONFLICT)
        for line in lines:
            if line.purchase_order_line_id:
                po_line = type(line.purchase_order_line).objects.select_for_update().get(pk=line.purchase_order_line_id)
                if po_line.order_id not in selected_order_ids or po_line.product_id != line.product_id:
                    return response.Response({"detail": "库存明细与采购订单集合不一致。"}, status=status.HTTP_409_CONFLICT)
                if document.document_type == FactoryInventoryDocument.DocumentType.RECEIPT:
                    posted = po_line.factory_inventory_document_lines.filter(document__status=FactoryInventoryDocument.Status.POSTED, document__document_type=FactoryInventoryDocument.DocumentType.RECEIPT).aggregate(total=Sum("quantity_delta"))["total"] or Decimal("0")
                    if posted + line.quantity_delta > po_line.quantity:
                        return response.Response({"detail": f"{line.product.sku} 国内累计入库不能超过采购数量 {po_line.quantity}；已入库 {posted}。"}, status=status.HTTP_409_CONFLICT)
            if original and original.document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                if not line.inbound_shipment_line_id or line.quantity_delta <= 0:
                    return response.Response({"detail": "发运冲销必须恢复原发运明细。"}, status=status.HTTP_409_CONFLICT)
                shipment_line = InboundShipmentLine.objects.select_for_update().get(pk=line.inbound_shipment_line_id)
                if line.quantity_delta > shipment_line.factory_dispatched_quantity:
                    return response.Response({"detail": f"{line.product.sku} 冲销数量超过已发运数量。"}, status=status.HTTP_409_CONFLICT)
                reverse_shipment_updates.append((shipment_line, line.quantity_delta))
            elif document.document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                if not line.inbound_shipment_line_id:
                    return response.Response({"detail": f"{line.product.sku} 未关联具体在途明细。"}, status=status.HTTP_409_CONFLICT)
                shipment_line = InboundShipmentLine.objects.select_for_update().get(pk=line.inbound_shipment_line_id)
                amount = -line.quantity_delta
                remaining = shipment_line.quantity - shipment_line.factory_dispatched_quantity
                if shipment_line.shipment_id != document.inbound_shipment_id or shipment_line.product_id != line.product_id or amount > remaining:
                    return response.Response({"detail": f"{line.product.sku} 发运数量超过在途明细待发数量 {remaining}，或关联不匹配。"}, status=status.HTTP_409_CONFLICT)
                shipment_updates.append((shipment_line, amount))
            key = (line.product_id, document.supplier_id, line.inventory_type)
            current = balances.get(key)
            if current is None:
                current = _factory_inventory_balance(product_id=line.product_id, supplier_id=document.supplier_id, inventory_type=line.inventory_type)
            new_balance = current + line.quantity_delta
            if new_balance < 0:
                return response.Response({"detail": f"{line.product.sku} 的{line.get_inventory_type_display()}不足：现有 {current}，变动 {line.quantity_delta}。"}, status=status.HTTP_409_CONFLICT)
            balances[key] = new_balance
            if line.production_task_id:
                task = FactoryProductionTask.objects.select_for_update().get(pk=line.production_task_id)
                if document.document_type == FactoryInventoryDocument.DocumentType.DISPATCH and -line.quantity_delta > task.staged_quantity:
                    return response.Response({"detail": f"{line.product.sku} 的供应商待发数量不足。"}, status=status.HTTP_409_CONFLICT)
                task_updates.append((task, line))
        now = timezone.now()
        document.status = FactoryInventoryDocument.Status.POSTED
        document.posted_by = request.user
        document.posted_at = now
        document.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
        for shipment_line, amount in shipment_updates:
            shipment_line.factory_dispatched_quantity += amount
            shipment_line.save(update_fields=["factory_dispatched_quantity"])
        for shipment_line, amount in reverse_shipment_updates:
            shipment_line.factory_dispatched_quantity -= amount
            shipment_line.save(update_fields=["factory_dispatched_quantity"])
        if document.document_type == FactoryInventoryDocument.DocumentType.DISPATCH and document.inbound_shipment_id:
            shipment = InboundShipment.objects.select_for_update().get(pk=document.inbound_shipment_id)
            if shipment.status == InboundShipment.Status.PLANNED:
                shipment.status = InboundShipment.Status.DEPARTED
                shipment.actual_departure = document.document_date
                shipment.save(update_fields=["status", "actual_departure", "updated_at"])
        for task, line in task_updates:
            if original and original.document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                amount = line.quantity_delta
                if amount > task.dispatched_quantity:
                    raise ValidationError("生产任务已发运数量不足以冲销。")
                task.dispatched_quantity -= amount
                task.staged_quantity += amount
                task.status = FactoryProductionTask.Status.STAGED if task.dispatched_quantity == 0 else FactoryProductionTask.Status.PARTIALLY_DISPATCHED
                task.updated_by = request.user
                task.save(update_fields=["staged_quantity", "dispatched_quantity", "status", "updated_by", "updated_at"])
            elif document.document_type == FactoryInventoryDocument.DocumentType.DISPATCH:
                amount = -line.quantity_delta
                task.staged_quantity -= amount
                task.dispatched_quantity += amount
                task.status = FactoryProductionTask.Status.DISPATCHED if task.dispatched_quantity >= task.planned_quantity else FactoryProductionTask.Status.PARTIALLY_DISPATCHED
                task.updated_by = request.user
                task.save(update_fields=["staged_quantity", "dispatched_quantity", "status", "updated_by", "updated_at"])
        for line in lines:
            key = (line.product_id, document.supplier_id, line.inventory_type)
            quantity = balances[key]
            snapshot, _ = FactoryInventorySnapshot.objects.update_or_create(
                product_id=line.product_id, supplier_id=document.supplier_id, inventory_type=line.inventory_type, snapshot_date=document.document_date,
                defaults={"quantity": quantity, "source_reference": document.number, "notes": f"由供应链库存单 {document.number} 过账生成", "provenance_status": "verified"},
            )
            FactoryInventoryMovement.objects.create(
                document_line=line, product_id=line.product_id, supplier_id=document.supplier_id, inventory_type=line.inventory_type,
                quantity_delta=line.quantity_delta, balance_after=quantity, movement_date=document.document_date,
                source_reference=document.number, ownership_status=document.ownership_status, provenance_status=snapshot.provenance_status, created_by=request.user,
            )
        AuditEvent.objects.create(actor=request.user, action="purchasing.factory_inventory.posted", entity_type="FactoryInventoryDocument", entity_id=str(document.pk), after={"number": document.number, "type": document.document_type, "lines": len(lines)})
        return response.Response(self.get_serializer(document).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        document = FactoryInventoryDocument.objects.select_for_update().get(pk=self.get_object().pk)
        if document.status != FactoryInventoryDocument.Status.DRAFT:
            return response.Response({"detail": "只有草稿工厂库存单可以取消。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"reason": ["取消原因至少需要 3 个字符。"]}, status=status.HTTP_400_BAD_REQUEST)
        document.status = FactoryInventoryDocument.Status.CANCELLED
        document.cancelled_by = request.user
        document.cancelled_at = timezone.now()
        document.notes = f"{document.notes}\n取消原因：{reason}".strip()
        document.save(update_fields=["status", "cancelled_by", "cancelled_at", "notes", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="purchasing.factory_inventory.cancelled",
            entity_type="FactoryInventoryDocument", entity_id=str(document.pk),
            after={"number": document.number, "reason": reason},
        )
        return response.Response(self.get_serializer(document).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reverse(self, request, pk=None):
        original = FactoryInventoryDocument.objects.select_for_update().prefetch_related("lines").get(pk=self.get_object().pk)
        if original.status != FactoryInventoryDocument.Status.POSTED:
            return response.Response({"detail": "只有已过账单据可以创建冲销草稿。"}, status=status.HTTP_409_CONFLICT)
        if original.reversals.exists():
            return response.Response({"detail": "该单据已经创建过冲销单。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"reason": ["冲销原因至少需要 3 个字符。"]}, status=status.HTTP_400_BAD_REQUEST)
        reversal = FactoryInventoryDocument.objects.create(
            number=f"REV-{original.number}"[:50], document_type=FactoryInventoryDocument.DocumentType.ADJUSTMENT,
            supplier=original.supplier, purchase_order=original.purchase_order, inbound_shipment=original.inbound_shipment,
            document_date=timezone.localdate(), ownership_status=original.ownership_status,
            title_transfer_date=original.title_transfer_date, title_evidence_reference=original.title_evidence_reference,
            reversal_of=original, notes=f"冲销 {original.number}：{reason}", created_by=request.user,
        )
        for line in original.lines.all():
            line.pk = None
            line.document = reversal
            line.quantity_delta = -line.quantity_delta
            line.save(force_insert=True)
        AuditEvent.objects.create(actor=request.user, action="purchasing.factory_inventory.reversal_draft", entity_type="FactoryInventoryDocument", entity_id=str(reversal.pk), after={"original": original.number, "reason": reason})
        return response.Response(self.get_serializer(reversal).data, status=status.HTTP_201_CREATED)


class LandedCostViewSet(viewsets.ModelViewSet):
    queryset = LandedCost.objects.select_related("shipment").prefetch_related("components", "allocations__shipment_line__product").order_by("-created_at")
    serializer_class = LandedCostSerializer

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @decorators.action(detail=True, methods=["get"])
    def simulation(self, request, pk=None):
        record = self.get_object()
        try:
            target_margin = Decimal(request.query_params.get("target_margin", "35"))
        except Exception:
            return response.Response({"detail": "目标毛利率必须是数字。"}, status=status.HTTP_400_BAD_REQUEST)
        if target_margin < 0 or target_margin >= 100:
            return response.Response({"detail": "目标毛利率必须在 0（含）到 100（不含）之间。"}, status=status.HTTP_400_BAD_REQUEST)
        rows = []
        for allocation in record.allocations.select_related(
            "shipment_line__product", "shipment_line__purchase_order_line__order"
        ):
            line = allocation.shipment_line
            po_line = line.purchase_order_line
            if not po_line:
                continue
            product = line.product
            base_cost = po_line.unit_price * po_line.order.exchange_rate_to_eur
            posted_landed = InventoryValuationLayer.objects.filter(
                shipment_line=line, cost_status=InventoryValuationLayer.CostStatus.LANDED
            ).aggregate(total=Sum("landed_unit_cost_eur"))["total"] or Decimal("0")
            if record.status == LandedCost.Status.DRAFT:
                posted_landed += allocation.unit_landed_cost
            total_cost = base_cost + posted_landed

            def margin(price):
                return None if not price or price <= 0 else ((price - total_cost) / price * 100).quantize(Decimal("0.01"))

            suggested = (total_cost / (Decimal("1") - target_margin / 100)).quantize(Decimal("0.01"))
            rows.append({
                "shipment_line": line.pk,
                "sku": product.sku,
                "product_name": product.name_zh,
                "base_unit_cost_eur": base_cost.quantize(Decimal("0.000001")),
                "landed_unit_cost_eur": posted_landed,
                "total_unit_cost_eur": total_cost.quantize(Decimal("0.000001")),
                "wholesale_price": product.wholesale_price,
                "wholesale_margin_percent": margin(product.wholesale_price),
                "retail_price": product.retail_price,
                "retail_margin_percent": margin(product.retail_price),
                "target_margin_percent": target_margin,
                "suggested_price": suggested,
                "below_cost": bool(product.wholesale_price and product.wholesale_price < total_cost),
            })
        return response.Response({"number": record.number, "target_margin_percent": target_margin, "lines": rows})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def allocate(self, request, pk=None):
        record = self.get_object()
        if record.status != LandedCost.Status.DRAFT:
            return response.Response({"detail": "只有草稿成本单可以分摊。"}, status=status.HTTP_409_CONFLICT)
        shipments = list(record.shipments.all())
        if not shipments and record.shipment_id:
            shipments = [record.shipment]
        if not shipments:
            return response.Response({"detail": "成本单至少需要关联一个在途批次。"}, status=status.HTTP_409_CONFLICT)
        if any(item.status != InboundShipment.Status.RECEIVED for item in shipments):
            return response.Response({"detail": "所有关联在途批次完成收货后才能分摊成本。"}, status=status.HTTP_409_CONFLICT)
        lines = list(InboundShipmentLine.objects.select_related(
            "product", "purchase_order_line__order"
        ).filter(shipment__in=shipments, received_quantity__gt=0))
        invalid = [line.product.sku for line in lines if (
            not line.purchase_order_line_id
            or line.purchase_order_line.unit_price <= 0
            or line.purchase_order_line.order.exchange_rate_to_eur <= 0
        )]
        if invalid:
            return response.Response(
                {"detail": f"以下商品缺少可靠采购单价或汇率：{', '.join(invalid[:10])}"},
                status=status.HTTP_409_CONFLICT,
            )
        total = sum(
            (item.amount * item.exchange_rate_to_eur for item in record.components.all()),
            Decimal("0"),
        )
        def basis(line):
            actual_ratio = line.received_quantity / line.quantity if line.quantity else Decimal("0")
            if record.allocation_method == "quantity": return line.received_quantity
            if record.allocation_method == "weight": return (line.gross_weight_kg or Decimal("0")) * actual_ratio
            if record.allocation_method == "volume": return (line.volume_cbm or Decimal("0")) * actual_ratio
            base_eur = line.purchase_order_line.unit_price * line.purchase_order_line.order.exchange_rate_to_eur
            return line.received_quantity * base_eur
        weights = [basis(line) for line in lines]
        denominator = sum(weights, Decimal("0"))
        if not lines or denominator <= 0:
            return response.Response({"detail": "缺少可用于分摊的数量、货值、重量或体积。"}, status=status.HTTP_409_CONFLICT)
        record.allocations.all().delete()
        allocated = Decimal("0")
        for index, line in enumerate(lines):
            amount = total - allocated if index == len(lines)-1 else (total * weights[index] / denominator).quantize(Decimal("0.01"))
            allocated += amount
            LandedCostAllocation.objects.create(
                landed_cost=record, shipment_line=line, allocated_amount=amount,
                unit_landed_cost=amount / line.received_quantity,
            )
        AuditEvent.objects.create(
            actor=request.user, action="purchasing.landed_cost.allocated",
            entity_type="LandedCost", entity_id=str(record.pk),
            after={
                "number": record.number, "shipments": [item.reference for item in shipments],
                "method": record.allocation_method, "total_eur": str(total), "lines": len(lines),
            },
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=record.pk)).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def post(self, request, pk=None):
        record = self.get_object()
        if record.status != LandedCost.Status.DRAFT or not record.allocations.exists():
            return response.Response({"detail": "请先完成成本分摊。"}, status=status.HTTP_409_CONFLICT)
        shipments = list(record.shipments.all())
        if not shipments and record.shipment_id:
            shipments = [record.shipment]
        if not shipments or any(item.status != InboundShipment.Status.RECEIVED for item in shipments):
            return response.Response({"detail": "所有关联在途批次必须完成收货。"}, status=status.HTTP_409_CONFLICT)
        from django.utils import timezone
        posted_at = timezone.now()
        received_line_ids = set(InboundShipmentLine.objects.filter(
            shipment__in=shipments, received_quantity__gt=0
        ).values_list("id", flat=True))
        allocated_line_ids = set(record.allocations.values_list("shipment_line_id", flat=True))
        if received_line_ids != allocated_line_ids:
            return response.Response({"detail": "成本分摊未覆盖全部实收商品，请重新计算分摊。"}, status=status.HTTP_409_CONFLICT)
        for allocation in record.allocations.select_related(
            "shipment_line__purchase_order_line__order", "shipment_line__product"
        ):
            line = allocation.shipment_line
            po_line = line.purchase_order_line
            if not po_line or po_line.unit_price <= 0 or po_line.order.exchange_rate_to_eur <= 0:
                return response.Response({"detail": f"{line.product.sku} 缺少可靠采购单价或汇率。"}, status=status.HTTP_409_CONFLICT)
            base = po_line.unit_price * po_line.order.exchange_rate_to_eur
            InventoryValuationLayer.objects.create(
                shipment_line=line, product=line.product, landed_cost=record,
                cost_status=InventoryValuationLayer.CostStatus.LANDED,
                quantity=line.received_quantity, base_unit_cost_eur=Decimal("0"),
                landed_unit_cost_eur=allocation.unit_landed_cost,
                total_unit_cost_eur=allocation.unit_landed_cost, posted_at=posted_at,
            )
        record.status = LandedCost.Status.POSTED
        record.posted_at = posted_at
        record.save(update_fields=["status", "posted_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="purchasing.landed_cost.posted",
            entity_type="LandedCost", entity_id=str(record.pk),
            after={
                "number": record.number, "shipments": [item.reference for item in shipments],
                "allocations": record.allocations.count(), "posted_at": posted_at.isoformat(),
            },
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=record.pk)).data)
from .services import (
    approve_replenishment_run,
    create_inbound_from_purchase_order,
    current_replenishment_run,
    generate_replenishment_run,
    receive_inbound_shipment,
    review_replenishment_lines,
    transition_purchase_order,
    transition_inbound_shipment,
)


class PurchaseOrderViewSet(viewsets.ModelViewSet):
    queryset = PurchaseOrder.objects.select_related("supplier").prefetch_related(
        "lines__product", "lines__inbound_lines__shipment", "shipments",
        "supplier_proformas__lines__purchase_order_line__product"
    ).order_by("-order_date", "-created_at")
    serializer_class = PurchaseOrderSerializer

    @decorators.action(detail=False, methods=["get"])
    def workbench(self, request):
        today = timezone.localdate()
        orders = list(self.get_queryset())
        rows = []
        for order in orders:
            shipments = list(order.shipments.all())
            open_shipments = [item for item in shipments if item.status != InboundShipment.Status.RECEIVED]
            overdue = any(item.eta and item.eta < today for item in open_shipments)
            if order.status == PurchaseOrder.Status.DRAFT:
                stage = "待确认采购"
            elif not order.supplier_proformas.filter(
                status=SupplierProformaInvoice.Status.CONFIRMED
            ).exists():
                stage = "待确认供应商 PI"
            elif not shipments:
                stage = "待安排发运"
            elif open_shipments:
                stage = "在途逾期" if overdue else "在途跟踪"
            elif order.status != PurchaseOrder.Status.RECEIVED:
                stage = "待完成收货"
            else:
                stage = "已完成"
            price_exceptions = sum(
                bool(
                    line.target_unit_price
                    and abs((line.unit_price - line.target_unit_price) / line.target_unit_price * 100)
                    > line.price_tolerance_percent
                )
                for line in order.lines.all()
            )
            rows.append({
                "id": order.pk, "number": order.number, "supplier": order.supplier.name,
                "status": order.status, "status_label": order.get_status_display(), "stage": stage,
                "supplier_pi_number": order.supplier_pi_number,
                "supplier_pi_confirmed": order.supplier_pi_confirmed,
                "expected_date": order.expected_date,
                "shipment_count": len(shipments), "open_shipment_count": len(open_shipments),
                "next_eta": min((item.eta for item in open_shipments if item.eta), default=None),
                "overdue": overdue, "price_exception_count": price_exceptions,
                "outstanding_quantity": sum(max(line.quantity - line.received_quantity, 0) for line in order.lines.all()),
                "outstanding_value": sum(max(line.quantity - line.received_quantity, 0) * line.unit_price for line in order.lines.all()),
            })
        return response.Response({
            "summary": {
                "total": len(rows), "active": sum(row["stage"] != "已完成" for row in rows),
                "pi_missing": sum(not row["supplier_pi_confirmed"] and row["status"] != PurchaseOrder.Status.CANCELLED for row in rows),
                "in_transit": sum(row["open_shipment_count"] > 0 for row in rows),
                "overdue": sum(row["overdue"] for row in rows),
                "price_exceptions": sum(row["price_exception_count"] for row in rows),
            },
            "orders": rows,
        })

    @decorators.action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        try:
            order = transition_purchase_order(self.get_object(), request.data.get("status", ""), request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(self.get_queryset().get(pk=order.pk)).data)

    @decorators.action(detail=True, methods=["post"], url_path="confirm-supplier-pi")
    def confirm_supplier_pi(self, request, pk=None):
        order = self.get_object()
        if order.status in {PurchaseOrder.Status.DRAFT, PurchaseOrder.Status.CANCELLED}:
            return response.Response(
                {"detail": "采购单确认后才能登记供应商 PI。"}, status=status.HTTP_409_CONFLICT
            )
        number = str(request.data.get("supplier_pi_number", "")).strip()
        if not number:
            return response.Response({"detail": "供应商 PI 号不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        pi_date = request.data.get("supplier_pi_date") or timezone.localdate()
        requested_ids = request.data.get("purchase_order_ids") or [order.pk]
        orders = list(PurchaseOrder.objects.select_for_update().filter(pk__in=requested_ids).prefetch_related("lines"))
        if order.pk not in {item.pk for item in orders}:
            orders.append(order)
        if any(item.supplier_id != order.supplier_id for item in orders):
            return response.Response({"purchase_order_ids": ["一张供应商 PI 只能覆盖同一供应商的采购订单。"]}, status=status.HTTP_400_BAD_REQUEST)
        if any(item.status in {PurchaseOrder.Status.DRAFT, PurchaseOrder.Status.CANCELLED} for item in orders):
            return response.Response({"purchase_order_ids": ["所选采购订单必须已确认且未取消。"]}, status=status.HTTP_409_CONFLICT)
        next_revision = (SupplierProformaInvoice.objects.filter(number=number).aggregate(value=__import__("django.db.models", fromlist=["Max"]).Max("revision"))["value"] or 0) + 1
        order_ids = [item.pk for item in orders]
        superseded_ids = list(SupplierProformaInvoice.objects.filter(
            Q(purchase_orders__id__in=order_ids) | Q(purchase_order_id__in=order_ids),
            status=SupplierProformaInvoice.Status.CONFIRMED,
        ).values_list("pk", flat=True).distinct())
        SupplierProformaInvoice.objects.filter(pk__in=superseded_ids).update(
            status=SupplierProformaInvoice.Status.SUPERSEDED
        )
        all_lines = [line for item in orders for line in item.lines.all()]
        record = SupplierProformaInvoice.objects.create(
            purchase_order=order, number=number, revision=next_revision,
            pi_date=pi_date, currency=order.currency,
            exchange_rate_to_eur=order.exchange_rate_to_eur,
            total_amount=sum((line.quantity * line.unit_price for line in all_lines), Decimal("0")),
            status=SupplierProformaInvoice.Status.CONFIRMED,
            confirmed_at=timezone.now(), created_by=request.user,
        )
        record.purchase_orders.set(orders)
        from .models import SupplierProformaInvoiceLine
        SupplierProformaInvoiceLine.objects.bulk_create([
            SupplierProformaInvoiceLine(supplier_pi=record, purchase_order_line=line, quantity=line.quantity, unit_price=line.unit_price)
            for line in all_lines
        ])
        for item in orders:
            item.supplier_pi_number = number
            item.supplier_pi_date = pi_date
            item.supplier_pi_confirmed = True
            item.save(update_fields=["supplier_pi_number", "supplier_pi_date", "supplier_pi_confirmed", "updated_at"])
        order.refresh_from_db()
        return response.Response(self.get_serializer(order).data, status=status.HTTP_200_OK)

    @decorators.action(detail=True, methods=["post"], url_path="create-inbound")
    def create_inbound(self, request, pk=None):
        try:
            shipment = create_inbound_from_purchase_order(self.get_object(), request.data, request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(InboundShipmentSerializer(shipment).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="prepare-supplier-email")
    def prepare_supplier_email(self, request, pk=None):
        order = self.get_object()
        if order.status == PurchaseOrder.Status.DRAFT:
            return response.Response({"detail": "采购单草稿确认后才能准备发送。"}, status=status.HTTP_409_CONFLICT)
        job = prepare_outbound_job(
            connector="email", operation="send_purchase_order", entity=order, user=request.user,
            payload={"purchase_order_number": order.number, "supplier_id": order.supplier_id, "recipient": order.supplier.email},
        )
        return response.Response(IntegrationJobSerializer(job).data, status=status.HTTP_201_CREATED)


class InboundShipmentViewSet(viewsets.ModelViewSet):
    queryset = InboundShipment.objects.select_related(
        "target_location", "receiving_bin__zone__location", "received_by"
    ).prefetch_related(
        "purchase_orders", "lines__product", "receipts__lines__shipment_line__product"
    ).order_by("-created_at")
    serializer_class = InboundShipmentSerializer

    @decorators.action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        try:
            shipment = transition_inbound_shipment(self.get_object(), request.data.get("status", ""), request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(shipment).data)

    @decorators.action(detail=True, methods=["post"])
    def receive(self, request, pk=None):
        input_serializer = InboundReceiptRequestSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        try:
            shipment = receive_inbound_shipment(self.get_object(), request.user, input_serializer.validated_data)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(shipment).data)


class InboundReceiptViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = InboundReceipt.objects.select_related(
        "shipment", "received_by"
    ).prefetch_related(
        "lines__shipment_line__product"
    ).order_by("-receipt_date", "-id")
    serializer_class = InboundReceiptSerializer
    search_fields = ["shipment__number", "notes", "received_by__username"]
    ordering_fields = ["receipt_date", "created_at"]


class ReplenishmentRunViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = ReplenishmentRun.objects.prefetch_related(
        Prefetch(
            "lines",
            queryset=ReplenishmentLine.objects.select_related(
                "product", "location", "supplier", "purchase_order_line__order"
            ).order_by("pk"),
        )
    ).order_by("-created_at")
    serializer_class = ReplenishmentRunSerializer

    def get_queryset(self):
        queryset = ReplenishmentRun.objects.order_by("-created_at")
        if self.action == "list":
            return queryset.annotate(line_count=Count("lines"))
        return queryset.prefetch_related(
            Prefetch(
                "lines",
                queryset=ReplenishmentLine.objects.select_related(
                    "product", "location", "supplier", "purchase_order_line__order"
                ).prefetch_related("purchase_allocations__purchase_order_line__order__supplier").order_by("pk"),
            )
        )

    def get_serializer_class(self):
        return ReplenishmentRunListSerializer if self.action == "list" else ReplenishmentRunSerializer

    @decorators.action(detail=False, methods=["get"])
    def current(self, request):
        run = current_replenishment_run()
        if run is None:
            return response.Response(status=status.HTTP_204_NO_CONTENT)
        run = self.get_queryset().get(pk=run.pk)
        return response.Response(self.get_serializer(run).data)

    @decorators.action(detail=False, methods=["post"])
    def generate(self, request):
        run = generate_replenishment_run(request.user)
        run = self.get_queryset().get(pk=run.pk)
        return response.Response(self.get_serializer(run).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def review(self, request, pk=None):
        changes = request.data.get("lines", [])
        if not isinstance(changes, list):
            return response.Response({"detail": "lines 必须是数组。"}, status=status.HTTP_400_BAD_REQUEST)
        try:
            review_replenishment_lines(self.get_object(), changes, request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        run = self.get_queryset().get(pk=pk)
        return response.Response(self.get_serializer(run).data)

    @decorators.action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        try:
            orders = approve_replenishment_run(self.get_object(), request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response({"purchase_orders": [order.number for order in orders]})


class InboundImportBatchViewSet(viewsets.ModelViewSet):
    queryset = InboundImportBatch.objects.prefetch_related("rows").order_by("-created_at")
    serializer_class = InboundImportBatchSerializer
    http_method_names = ["get", "post", "delete", "head", "options"]

    def get_queryset(self):
        queryset = InboundImportBatch.objects.order_by("-created_at")
        return queryset if self.action == "list" else queryset.prefetch_related("rows")

    def get_serializer_class(self):
        return InboundImportBatchListSerializer if self.action == "list" else InboundImportBatchSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        batch = serializer.save(uploaded_by=request.user)
        try:
            validate_inbound_workbook(batch)
        except (OSError, ValueError) as exc:
            return response.Response(
                {"detail": str(exc), "batch": self.get_serializer(batch).data},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return response.Response(self.get_serializer(batch).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def convert(self, request, pk=None):
        try:
            shipments = convert_inbound_batch(self.get_object())
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return response.Response({"shipments": [shipment.reference for shipment in shipments]})

    @decorators.action(detail=False, methods=["get"])
    def template(self, request):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Packing List"
        sheet.append([
            "reference", "container", "supplier code", "purchase order", "sku", "barcode", "quantity", "cartons",
            "gross weight kg", "net weight kg", "cbm", "ETD", "ETA", "lot code", "received date",
        ])
        sheet.append([
            "SHIP-2026-001", "ABCD1234567", "SUP-001", "PO-2026-001", "SKU-001", "6970000000001", 100, 10,
            250, 230, 1.25, "2026-10-15", "2026-11-20", "LOT-001", "",
        ])
        output = BytesIO()
        workbook.save(output)
        result = HttpResponse(
            output.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        result["Content-Disposition"] = 'attachment; filename="siglow-inbound-template.xlsx"'
        return result
