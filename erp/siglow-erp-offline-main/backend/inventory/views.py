import csv
from datetime import datetime, timedelta
from decimal import Decimal

from django.http import FileResponse, HttpResponse
from django.db import IntegrityError, transaction
from django.db.models import Count, DecimalField, Max, Min, OuterRef, Prefetch, Q, Subquery, Sum
from django.template.response import TemplateResponse
from django.utils import timezone
from rest_framework import decorators, filters, mixins, response, viewsets
from datetime import date
from django.core.exceptions import ValidationError
from rest_framework import status
from accounts.permissions import ADMIN
from core.models import AuditEvent
from fulfillment.models import DeliveryNote, DeliveryNoteLine
from fulfillment.serializers import DeliveryNoteSerializer
from purchasing.models import InventoryValuationLayer
from catalog.models import Product
from .count_documents import build_inventory_count_xlsx
from .models import (
    InventoryCount, InventoryCountLine, InventoryLocation, InventoryReservation, InventoryTransfer,
    InventoryHold, PickingLine, PickingList, SalesReturn, SalesReturnDisposition, StockMovement, WarehouseZone, StorageBin,
    ScanEvent, CycleCountSchedule, WarehouseSuggestion, WarehouseExecutionTask, PickingWave, PickingBackorder,
    InventoryAutomationRule, InventoryAgingRebuildBatch,
)
from .serializers import (
    InventoryCountAddProductSerializer,
    InventoryCountCancelSerializer,
    InventoryCountLinesSerializer,
    InventoryCountListSerializer,
    InventoryCountScopePreviewSerializer,
    InventoryCountSerializer,
    InventoryLocationSerializer,
    InventoryReservationSerializer,
    InventoryTransferSerializer,
    InventoryHoldSerializer,
    InventoryHoldReleaseInputSerializer,
    PickingCompleteSerializer,
    PickingLinesUpdateSerializer,
    PickingScanSerializer,
    PickingListSerializer,
    StockMovementReversalSerializer,
    StockMovementSerializer,
    ProductScanSerializer,
    SalesReturnSerializer,
    SalesReturnInspectionSerializer,
    SalesReturnRefundSerializer,
    SalesReturnDispositionApprovalSerializer,
    SalesReturnDispositionSerializer,
    WarehouseZoneSerializer, StorageBinSerializer, ScanEventSerializer, CycleCountScheduleSerializer,
    WarehouseSuggestionSerializer, WarehouseExecutionTaskSerializer, WarehouseTaskScanSerializer,
    PickingWaveSerializer, PickingBackorderSerializer,
    InventoryAutomationRuleSerializer, InventoryAgingRebuildBatchSerializer,
)


class PickingWaveViewSet(viewsets.ModelViewSet):
    queryset = PickingWave.objects.select_related("location", "assigned_to", "created_by").prefetch_related(
        "picking_lists__order__customer", "picking_lists__location",
        "picking_lists__lines__product", "picking_lists__lines__storage_bin__zone",
    )
    serializer_class = PickingWaveSerializer
    search_fields = ["number", "picking_lists__number", "picking_lists__order__number", "picking_lists__order__customer__name"]

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def start(self, request, pk=None):
        wave = PickingWave.objects.select_for_update().get(pk=pk)
        if wave.status != PickingWave.Status.DRAFT:
            return response.Response({"detail": "只有待开始波次可以启动。"}, status=status.HTTP_409_CONFLICT)
        tasks = list(wave.picking_lists.select_for_update(of=("self",)).select_related("order"))
        if not tasks:
            return response.Response({"detail": "波次中没有配货任务。"}, status=status.HTTP_409_CONFLICT)
        now = timezone.now()
        if wave.assigned_to_id and wave.assigned_to_id != request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "只有波次负责人可以启动任务。"}, status=status.HTTP_403_FORBIDDEN)
        for task in tasks:
            if task.order.status == "cancelled":
                return response.Response(
                    {"detail": f"订单 {task.order.number} 已取消，不能启动配货。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if task.status != PickingList.Status.DRAFT:
                return response.Response({"detail": f"配货任务 {task.number} 已不再是待配货状态。"}, status=status.HTTP_409_CONFLICT)
            task.status = PickingList.Status.IN_PROGRESS
            task.started_at = now
            task.started_by = request.user
            task.order.status = "picking"
            task.save(update_fields=["status", "started_at", "started_by", "updated_at"])
            task.order.save(update_fields=["status", "updated_at"])
        wave.status = PickingWave.Status.IN_PROGRESS
        wave.started_at = now
        if not wave.assigned_to_id:
            wave.assigned_to = request.user
        wave.save(update_fields=["status", "started_at", "assigned_to", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="inventory.picking_wave.started", entity_type="PickingWave", entity_id=str(wave.pk), after={"assigned_to": wave.assigned_to_id, "tasks": [task.pk for task in tasks]})
        return response.Response(self.get_serializer(self.get_queryset().get(pk=wave.pk)).data)

    @decorators.action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        wave = self.get_object()
        if wave.status != PickingWave.Status.IN_PROGRESS:
            return response.Response({"detail": "只有执行中的波次可以完成。"}, status=status.HTTP_409_CONFLICT)
        unfinished = wave.picking_lists.exclude(status__in=[PickingList.Status.COMPLETED, PickingList.Status.CANCELLED])
        if unfinished.exists():
            return response.Response(
                {"detail": f"仍有 {unfinished.count()} 张配货任务未完成。"}, status=status.HTTP_409_CONFLICT
            )
        wave.status = PickingWave.Status.COMPLETED
        wave.completed_at = timezone.now()
        wave.save(update_fields=["status", "completed_at", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="inventory.picking_wave.completed", entity_type="PickingWave", entity_id=str(wave.pk), after={"completed_at": wave.completed_at.isoformat()})
        return response.Response(self.get_serializer(wave).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        wave = PickingWave.objects.select_for_update().get(pk=pk)
        if wave.status not in [PickingWave.Status.DRAFT, PickingWave.Status.PAUSED]:
            return response.Response({"detail": "只有待开始或已暂停波次可以取消。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"detail": "取消波次必须填写原因。"}, status=status.HTTP_400_BAD_REQUEST)
        wave.picking_lists.filter(status=PickingList.Status.DRAFT).update(wave=None, wave_sequence=0)
        wave.status = PickingWave.Status.CANCELLED
        wave.cancel_reason = reason
        wave.cancelled_at = timezone.now()
        wave.save(update_fields=["status", "cancel_reason", "cancelled_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking_wave.cancelled", entity_type="PickingWave",
            entity_id=str(wave.pk), after={"reason": reason},
        )
        return response.Response(self.get_serializer(wave).data)

    @decorators.action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        wave = self.get_object()
        if wave.status != PickingWave.Status.IN_PROGRESS:
            return response.Response({"detail": "只有执行中的波次可以暂停。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"detail": "暂停波次必须填写至少 3 个字符的原因。"}, status=status.HTTP_400_BAD_REQUEST)
        wave.status = PickingWave.Status.PAUSED
        wave.paused_at = timezone.now()
        wave.pause_reason = reason
        wave.save(update_fields=["status", "paused_at", "pause_reason", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="inventory.picking_wave.paused", entity_type="PickingWave", entity_id=str(wave.pk), after={"reason": reason})
        return response.Response(self.get_serializer(wave).data)

    @decorators.action(detail=True, methods=["post"])
    def resume(self, request, pk=None):
        wave = self.get_object()
        if wave.status != PickingWave.Status.PAUSED:
            return response.Response({"detail": "只有已暂停波次可以恢复。"}, status=status.HTTP_409_CONFLICT)
        if wave.assigned_to_id and wave.assigned_to_id != request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "只有波次负责人可以恢复任务。"}, status=status.HTTP_403_FORBIDDEN)
        wave.status = PickingWave.Status.IN_PROGRESS
        wave.paused_at = None
        wave.pause_reason = ""
        wave.save(update_fields=["status", "paused_at", "pause_reason", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="inventory.picking_wave.resumed", entity_type="PickingWave", entity_id=str(wave.pk), after={"assigned_to": wave.assigned_to_id})
        return response.Response(self.get_serializer(wave).data)

    @decorators.action(detail=True, methods=["post"])
    def reassign(self, request, pk=None):
        if not request.user.is_superuser:
            return response.Response({"detail": "只有管理员可以转派波次。"}, status=status.HTTP_403_FORBIDDEN)
        wave = self.get_object()
        user_id = request.data.get("assigned_to")
        if not user_id:
            return response.Response({"detail": "必须选择新的负责人。"}, status=status.HTTP_400_BAD_REQUEST)
        previous = wave.assigned_to_id
        wave.assigned_to_id = user_id
        wave.save(update_fields=["assigned_to", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="inventory.picking_wave.reassigned", entity_type="PickingWave", entity_id=str(wave.pk), before={"assigned_to": previous}, after={"assigned_to": wave.assigned_to_id})
        return response.Response(self.get_serializer(wave).data)


def backorder_allocatable_quantity(backorder, location):
    own_reserved = InventoryReservation.objects.filter(
        order_line=backorder.order_line,
        location=location,
        status=InventoryReservation.Status.ACTIVE,
    ).filter(
        Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())
    ).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
    allocatable = available_quantity(backorder.order_line.product_id, location.pk) + own_reserved
    source_location_id = backorder.source_picking_line.picking_list.location_id
    if location.pk != source_location_id:
        return allocatable
    replenished = StockMovement.objects.filter(
        product_id=backorder.order_line.product_id,
        destination_location=location,
        created_at__gt=backorder.created_at,
        reversal_of__isnull=True,
    ).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
    return min(allocatable, replenished)


class PickingBackorderViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = PickingBackorder.objects.select_related(
        "order_line__order__customer", "order_line__order__sales_owner", "order_line__product",
        "source_picking_line__picking_list__location", "resolved_by"
    )
    serializer_class = PickingBackorderSerializer
    search_fields = ["number", "order_line__order__number", "order_line__product__sku", "order_line__product__name_zh"]

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def release(self, request, pk=None):
        backorder = PickingBackorder.objects.select_for_update(of=("self",)).select_related(
            "order_line__order", "order_line__product", "source_picking_line__picking_list__location"
        ).get(pk=pk)
        if backorder.status != PickingBackorder.Status.OPEN:
            return response.Response({"detail": "只有待补货记录可以生成补配任务。"}, status=status.HTTP_409_CONFLICT)
        number = request.data.get("number") or f"PK-BO-{backorder.pk}-{timezone.now():%Y%m%d%H%M%S}"
        if PickingList.objects.filter(number=number).exists():
            return response.Response({"detail": "配货任务编号已存在。"}, status=status.HTTP_409_CONFLICT)
        source = backorder.source_picking_line
        location = source.picking_list.location
        requested_location = request.data.get("location")
        if requested_location:
            location = InventoryLocation.objects.filter(
                pk=requested_location, active=True, kind=InventoryLocation.Kind.INTERNAL,
            ).first()
            if not location:
                return response.Response({"detail": "补配仓库不可用。"}, status=status.HTTP_400_BAD_REQUEST)
        allocatable = backorder_allocatable_quantity(backorder, location)
        if allocatable < backorder.quantity:
            return response.Response(
                {"detail": f"补配库存仍不足：本单可分配 {allocatable}，欠货 {backorder.quantity}。"},
                status=status.HTTP_409_CONFLICT,
            )
        reservations = list(InventoryReservation.objects.select_for_update().filter(
            order_line=backorder.order_line,
            status=InventoryReservation.Status.ACTIVE,
        ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).order_by("id"))
        target = next((item for item in reservations if item.location_id == location.pk), None)
        target_quantity = target.quantity if target else Decimal("0")
        needed = max(backorder.quantity - target_quantity, Decimal("0"))
        if needed:
            for source_reservation in reservations:
                if source_reservation.location_id == location.pk or needed <= 0:
                    continue
                moved = min(source_reservation.quantity, needed)
                source_reservation.quantity -= moved
                needed -= moved
                if source_reservation.quantity == 0:
                    source_reservation.status = InventoryReservation.Status.CONSUMED
                source_reservation.save(update_fields=["quantity", "status", "updated_at"])
                if target:
                    target.quantity += moved
                else:
                    target = InventoryReservation.objects.create(
                        order_line=backorder.order_line, location=location, quantity=moved,
                        status=InventoryReservation.Status.ACTIVE,
                    )
            if needed:
                if target:
                    target.quantity += needed
                else:
                    target = InventoryReservation.objects.create(
                        order_line=backorder.order_line, location=location, quantity=needed,
                        status=InventoryReservation.Status.ACTIVE,
                    )
            if target:
                target.save(update_fields=["quantity", "updated_at"])
        picking = PickingList.objects.create(
            number=number, order=backorder.order_line.order, location=location
        )
        PickingLine.objects.create(
            picking_list=picking, order_line=backorder.order_line, product=backorder.order_line.product,
            requested_quantity=backorder.quantity,
            storage_bin=source.storage_bin if source.storage_bin and source.storage_bin.zone.location_id == location.pk else None,
        )
        backorder.status = PickingBackorder.Status.RELEASED
        backorder.resolved_at = timezone.now()
        backorder.resolved_by = request.user
        backorder.release_picking = picking
        backorder.save(update_fields=["status", "resolved_at", "resolved_by", "release_picking", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.backorder.released", entity_type="PickingBackorder",
            entity_id=str(backorder.pk), after={"picking": picking.pk, "location": location.code},
        )
        return response.Response(PickingListSerializer(picking).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        backorder = self.get_object()
        if backorder.status != PickingBackorder.Status.OPEN:
            return response.Response({"detail": "只有待补货记录可以关闭。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"detail": "关闭欠货必须填写原因。"}, status=status.HTTP_400_BAD_REQUEST)
        backorder.status = PickingBackorder.Status.CLOSED
        backorder.closed_reason = reason
        backorder.resolved_at = timezone.now()
        backorder.resolved_by = request.user
        backorder.save(update_fields=["status", "closed_reason", "resolved_at", "resolved_by", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.backorder.closed", entity_type="PickingBackorder",
            entity_id=str(backorder.pk), after={"reason": reason},
        )
        return response.Response(self.get_serializer(backorder).data)

    @decorators.action(detail=False, methods=["get"], url_path="ready")
    def ready(self, request):
        rows = []
        for item in self.get_queryset().filter(status=PickingBackorder.Status.OPEN):
            locations = InventoryLocation.objects.filter(kind=InventoryLocation.Kind.INTERNAL, active=True)
            available = [
                {"id": location.pk, "code": location.code, "available": str(backorder_allocatable_quantity(item, location))}
                for location in locations
                if backorder_allocatable_quantity(item, location) >= item.quantity
            ]
            if available:
                rows.append({"backorder": self.get_serializer(item).data, "available_locations": available})
        return response.Response(rows)


class WarehouseZoneViewSet(viewsets.ModelViewSet):
    queryset = WarehouseZone.objects.select_related("location").order_by("location__code", "code")
    serializer_class = WarehouseZoneSerializer


class StorageBinViewSet(viewsets.ModelViewSet):
    queryset = StorageBin.objects.select_related("zone__location").order_by("zone__location__code", "pick_sequence", "code")
    serializer_class = StorageBinSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        active = self.request.query_params.get("active")
        if active is not None:
            normalized = active.strip().lower()
            if normalized in {"1", "true", "yes"}:
                queryset = queryset.filter(active=True)
            elif normalized in {"0", "false", "no"}:
                queryset = queryset.filter(active=False)
        if bin_type := self.request.query_params.get("bin_type"):
            queryset = queryset.filter(bin_type=bin_type)
        if zone := self.request.query_params.get("zone"):
            queryset = queryset.filter(zone_id=zone)
        if location := (self.request.query_params.get("location") or self.request.query_params.get("zone__location")):
            queryset = queryset.filter(zone__location_id=location)
        if search := self.request.query_params.get("search"):
            queryset = queryset.filter(
                Q(code__icontains=search)
                | Q(barcode__icontains=search)
                | Q(aisle_code__icontains=search)
                | Q(rack_code__icontains=search)
                | Q(zone__code__icontains=search)
                | Q(zone__location__code__icontains=search)
            )
        return queryset


class ScanEventViewSet(viewsets.ModelViewSet):
    queryset = ScanEvent.objects.select_related("product", "storage_bin", "scanned_by").order_by("-created_at")
    serializer_class = ScanEventSerializer
    http_method_names = ["get", "post", "head", "options"]

    def perform_create(self, serializer):
        barcode = serializer.validated_data["barcode"].strip()
        from catalog.models import Product
        matches = Product.objects.filter(Q(sku=barcode) | Q(ean=barcode) | Q(attach_barcodes__contains=barcode), active=True).distinct()
        product = matches.first() if matches.count() == 1 else None
        bin_code = self.request.data.get("bin_code", "").strip()
        storage_bin = StorageBin.objects.filter(Q(code=bin_code) | Q(barcode=bin_code), active=True).first() if bin_code else None
        result = "accepted" if product else "rejected"
        message = "" if product else ("商品条码重复，需人工处理。" if matches.count() > 1 else "未找到商品。")
        serializer.save(product=product, storage_bin=storage_bin, result=result, message=message, scanned_by=self.request.user)


class InventoryAutomationRuleViewSet(viewsets.ModelViewSet):
    queryset = InventoryAutomationRule.objects.all()
    serializer_class = InventoryAutomationRuleSerializer
    filterset_fields = ["rule_type", "active"]


class InventoryAgingRebuildBatchViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = InventoryAgingRebuildBatch.objects.all()
    serializer_class = InventoryAgingRebuildBatchSerializer


class CycleCountScheduleViewSet(viewsets.ModelViewSet):
    queryset = CycleCountSchedule.objects.select_related(
        "location", "zone", "storage_bin", "category"
    ).order_by("next_count_date", "name")
    serializer_class = CycleCountScheduleSerializer

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def generate(self, request, pk=None):
        schedule = self.get_object()
        if not schedule.active:
            return response.Response({"detail": "停用的盘点计划不能生成任务。"}, status=status.HTTP_409_CONFLICT)
        today = timezone.localdate()
        number = f"CC-{today:%Y%m%d}-{schedule.pk:04d}"
        inventory_count, created = InventoryCount.objects.get_or_create(
            number=number,
            defaults={
                "location": schedule.location,
                "zone": schedule.zone,
                "storage_bin": schedule.storage_bin,
                "category": schedule.category,
                "blind_count": schedule.blind_count,
                "workload_limit": schedule.max_lines_per_task,
                "notes": f"周期盘点计划：{schedule.name}\n{schedule.notes}".strip(),
                "created_by": request.user,
            },
        )
        if created:
            schedule.last_generated_date = today
            schedule.next_count_date = today + timedelta(days=schedule.frequency_days)
            schedule.save(update_fields=["last_generated_date", "next_count_date", "updated_at"])
        return response.Response(InventoryCountSerializer(inventory_count).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


    @decorators.action(detail=False, methods=["post"], url_path="generate-risk")
    @transaction.atomic
    def generate_risk(self, request):
        preview_value = request.data.get("preview_only", False)
        preview_only = preview_value is True or str(preview_value).strip().lower() in {"1", "true", "yes"}
        threshold = Decimal(str(request.data.get("risk_threshold", "30")))
        max_lines = min(max(int(request.data.get("max_lines_per_task", 100)), 1), 500)
        today = timezone.localdate()
        cutoff_180 = timezone.now() - timedelta(days=180)
        locations = list(InventoryLocation.objects.filter(kind=InventoryLocation.Kind.INTERNAL, active=True))
        balances = {}
        for item in StockMovement.objects.values("product_id", "source_location_id", "destination_location_id").annotate(total=Sum("quantity")):
            q = item["total"] or Decimal("0")
            if item["destination_location_id"]:
                balances[(item["destination_location_id"], item["product_id"])] = balances.get((item["destination_location_id"], item["product_id"]), Decimal("0")) + q
            if item["source_location_id"]:
                balances[(item["source_location_id"], item["product_id"])] = balances.get((item["source_location_id"], item["product_id"]), Decimal("0")) - q
        last_moves = {
            (row["destination_location_id"], row["product_id"]): row["last"]
            for row in StockMovement.objects.filter(destination_location__kind=InventoryLocation.Kind.INTERNAL)
            .values("destination_location_id", "product_id").annotate(last=Max("movement_date"))
        }
        shipped = {
            row["product_id"]: row["total"] or Decimal("0")
            for row in StockMovement.objects.filter(movement_type=StockMovement.MovementType.SHIPMENT, movement_date__gte=timezone.now()-timedelta(days=365))
            .values("product_id").annotate(total=Sum("quantity"))
        }
        products = {p.id:p for p in Product.objects.filter(active=True)}
        ranked = sorted(products, key=lambda pid: shipped.get(pid, Decimal("0")), reverse=True)
        abc = {}
        total = sum((shipped.get(pid, Decimal("0")) * Decimal(products[pid].retail_price or 0) for pid in ranked), Decimal("0"))
        cumulative = Decimal("0")
        for pid in ranked:
            cumulative += shipped.get(pid, Decimal("0")) * Decimal(products[pid].retail_price or 0)
            share = cumulative / total * 100 if total else Decimal("100")
            abc[pid] = "A" if share <= 80 else "B" if share <= 95 else "C"
        candidates = {}
        for (location_id, product_id), stock in balances.items():
            if location_id not in {x.id for x in locations} or stock == 0 or product_id not in products:
                continue
            reasons=[]; score=Decimal("0")
            if stock < 0: score += 100; reasons.append("负库存")
            last=last_moves.get((location_id, product_id))
            if not last or last < cutoff_180: score += 35; reasons.append("180天无入库动态")
            if abc.get(product_id)=="A": score += 25; reasons.append("A类高价值/高频商品")
            if StockMovement.objects.filter(product_id=product_id, destination_location_id=location_id, expiry_date__isnull=False, expiry_date__lte=today+timedelta(days=90), expiry_date__gte=today).exists():
                score += 30; reasons.append("90天内临期")
            if StockMovement.objects.filter(product_id=product_id, movement_type=StockMovement.MovementType.ADJUSTMENT, movement_date__gte=timezone.now()-timedelta(days=90)).exists():
                score += 25; reasons.append("近期盘点差异")
            if score >= threshold:
                candidates.setdefault(location_id, []).append((score, product_id, reasons))
        created=[]
        plans=[]
        group_stamp=timezone.now().strftime("%Y%m%d%H%M%S")
        for location in locations:
            rows=sorted(candidates.get(location.id, []), reverse=True)
            for index in range(0, len(rows), max_lines):
                chunk=rows[index:index+max_lines]
                if not chunk: continue
                product_ids=[row[1] for row in chunk]
                duplicate=InventoryCount.objects.filter(location=location,status__in=[InventoryCount.Status.DRAFT,InventoryCount.Status.COUNTING,InventoryCount.Status.REVIEW],target_product_ids__overlap=product_ids).exists()
                reasons=sorted({reason for row in chunk for reason in row[2]})
                plans.append({
                    "location_id": location.pk,
                    "location_code": location.code,
                    "line_count": len(product_ids),
                    "risk_score": str(max(row[0] for row in chunk)),
                    "risk_reasons": reasons,
                    "blocked": duplicate,
                    "sample_products": [
                        {"id": product_id, "sku": products[product_id].sku, "name": products[product_id].name_zh or products[product_id].name_it or products[product_id].name_en}
                        for product_id in product_ids[:5]
                    ],
                })
                if preview_only or duplicate:
                    continue
                count=InventoryCount.objects.create(
                    number=f"RC-{group_stamp}-{location.id}-{index//max_lines+1}",
                    location=location, task_group=f"RISK-{group_stamp}", risk_score=max(row[0] for row in chunk),
                    risk_reasons=reasons,
                    target_product_ids=product_ids, blind_count=True, workload_limit=max_lines,
                    notes="风险引擎自动下发："+ "、".join(reasons),
                    created_by=request.user,
                )
                created.append(count)
        if preview_only:
            return response.Response({
                "candidate_count": sum(plan["line_count"] for plan in plans),
                "task_count": sum(1 for plan in plans if not plan["blocked"]),
                "blocked_task_count": sum(1 for plan in plans if plan["blocked"]),
                "risk_threshold": str(threshold),
                "max_lines_per_task": max_lines,
                "groups": plans,
            })
        AuditEvent.objects.create(actor=request.user,action="inventory.count.risk_generated",entity_type="InventoryCount",entity_id="batch",after={"created":len(created),"threshold":str(threshold),"max_lines":max_lines})
        return response.Response(InventoryCountSerializer(created,many=True,context={"request":request}).data, status=status.HTTP_201_CREATED)


class WarehouseSuggestionViewSet(viewsets.ModelViewSet):
    queryset = WarehouseSuggestion.objects.select_related(
        "product", "source_bin__zone__location", "destination_bin__zone__location",
        "accepted_by", "completed_by", "executed_movement", "execution_task",
    )
    serializer_class = WarehouseSuggestionSerializer
    search_fields = ["product__sku", "product__name_zh", "source_reference", "reason"]
    ordering_fields = ["score", "created_at", "status", "suggestion_type"]

    def get_queryset(self):
        queryset = super().get_queryset()
        for key in ("status", "suggestion_type"):
            value = self.request.query_params.get(key)
            if value:
                queryset = queryset.filter(**{key: value})
        return queryset

    @decorators.action(detail=False, methods=["post"], url_path="generate-auto")
    @transaction.atomic
    def generate_auto(self, request):
        lookback_days = min(max(int(request.data.get("lookback_days", 90)), 7), 365)
        minimum_picks = Decimal(str(request.data.get("minimum_picks", "5")))
        max_suggestions = min(max(int(request.data.get("max_suggestions", 100)), 1), 500)
        cutoff = timezone.now() - timedelta(days=lookback_days)
        picked = StockMovement.objects.filter(
            movement_type=StockMovement.MovementType.SHIPMENT, movement_date__gte=cutoff,
            source_bin__isnull=False,
        ).values("product_id").annotate(quantity=Sum("quantity"), operations=Count("id"))
        ranked = sorted(picked, key=lambda row: (row["operations"], row["quantity"] or 0), reverse=True)
        created=[]; skipped_conflict=0
        for metric in ranked:
            if len(created) >= max_suggestions: break
            if Decimal(metric["quantity"] or 0) < minimum_picks: continue
            product_id=metric["product_id"]
            source_rows=[]
            for source in StorageBin.objects.filter(active=True, bin_type=StorageBin.BinType.STORAGE).select_related("zone__location"):
                balance=quantity_at_bin(product_id, source.id)
                if balance>0: source_rows.append((balance,source))
            if not source_rows: continue
            source_qty, source=max(source_rows,key=lambda item:item[0])
            destinations=[]
            for destination in StorageBin.objects.filter(
                active=True, bin_type=StorageBin.BinType.PICKING, zone__location_id=source.zone.location_id
            ).select_related("zone__location"):
                if destination.id==source.id: continue
                used=sum((quantity_at_bin(pid,destination.id) for pid in Product.objects.filter(active=True).values_list("id",flat=True)),Decimal("0"))
                free=(destination.capacity_quantity-used) if destination.capacity_quantity is not None else source_qty
                if free<=0: continue
                sequence_gain=max(source.pick_sequence-destination.pick_sequence,0)
                category_match=1 if destination.category_hint and Product.objects.filter(id=product_id,category__name_zh__icontains=destination.category_hint).exists() else 0
                score=Decimal(metric["operations"])*Decimal("2")+Decimal(sequence_gain)+Decimal(category_match*15)
                destinations.append((score,free,destination,sequence_gain,category_match))
            if not destinations: continue
            score,free,destination,sequence_gain,category_match=max(destinations,key=lambda item:item[0])
            quantity=min(source_qty,free,Decimal(str(request.data.get("max_quantity_per_suggestion","100"))))
            if quantity<=0: continue
            conflict=WarehouseSuggestion.objects.filter(
                product_id=product_id, source_bin=source, destination_bin=destination,
                status__in=[WarehouseSuggestion.Status.OPEN,WarehouseSuggestion.Status.ACCEPTED],
            ).exists()
            if conflict: skipped_conflict+=1; continue
            suggestion=WarehouseSuggestion.objects.create(
                suggestion_type=WarehouseSuggestion.SuggestionType.RELOCATION, product_id=product_id,
                source_bin=source, destination_bin=destination, quantity=quantity, score=score,
                reason=f"{lookback_days}天拣货 {metric['operations']} 次/{metric['quantity']} 件；前移拣货顺序 {sequence_gain}",
                source_reference=f"AUTO-SLOTTING-{timezone.localdate():%Y%m%d}",
                generated_by_engine=True,
                scoring_factors={"operations":metric["operations"],"quantity":str(metric["quantity"]),"sequence_gain":sequence_gain,"category_match":category_match},
                baseline_metrics={"source_balance":str(source_qty),"destination_free":str(free),"lookback_days":lookback_days},
                priority=1 if score>=80 else 2 if score>=40 else 3,
            )
            created.append(suggestion)
        AuditEvent.objects.create(actor=request.user,action="inventory.slotting.generated",entity_type="WarehouseSuggestion",entity_id="batch",after={"created":len(created),"skipped_conflict":skipped_conflict,"lookback_days":lookback_days})
        return response.Response({"created":self.get_serializer(created,many=True).data,"skipped_conflicts":skipped_conflict},status=status.HTTP_201_CREATED)

    @decorators.action(detail=False, methods=["post"], url_path="review-open")
    @transaction.atomic
    def review_open(self, request):
        reviewed=0; dismissed=0
        for item in WarehouseSuggestion.objects.select_for_update(of=("self",)).filter(status=WarehouseSuggestion.Status.OPEN,generated_by_engine=True).select_related("source_bin","destination_bin"):
            reasons=[]
            source_balance=quantity_at_bin(item.product_id,item.source_bin_id) if item.source_bin_id else Decimal("0")
            if source_balance<item.quantity: reasons.append("来源库存已不足")
            if item.destination_bin_id and item.destination_bin.capacity_quantity is not None:
                used=sum((quantity_at_bin(pid,item.destination_bin_id) for pid in Product.objects.filter(active=True).values_list("id",flat=True)),Decimal("0"))
                if used+item.quantity>item.destination_bin.capacity_quantity: reasons.append("目标库位容量不足")
            conflict=WarehouseExecutionTask.objects.filter(suggestion=item,status__in=[WarehouseExecutionTask.Status.READY,WarehouseExecutionTask.Status.IN_PROGRESS]).exists()
            if conflict: reasons.append("已有执行任务")
            item.reviewed_at=timezone.now()
            item.review_note="；".join(reasons) if reasons else "复核通过"
            if reasons and "已有执行任务" not in reasons:
                item.status=WarehouseSuggestion.Status.DISMISSED; dismissed+=1
            item.save(update_fields=["reviewed_at","review_note","status","updated_at"]); reviewed+=1
        return response.Response({"reviewed":reviewed,"dismissed":dismissed})

    @decorators.action(detail=False, methods=["get"], url_path="effect-report")
    def effect_report(self, request):
        since=timezone.now()-timedelta(days=min(max(int(request.query_params.get("days",30)),1),365))
        completed=WarehouseSuggestion.objects.filter(status=WarehouseSuggestion.Status.COMPLETED,completed_at__gte=since)
        aggregate=completed.aggregate(count=Count("id"),quantity=Sum("quantity"),average_score=Sum("score"))
        count=aggregate["count"] or 0
        score_total=aggregate["average_score"] or Decimal("0")
        rows=[{"id":x.id,"sku":x.product.sku,"from":x.source_bin.code if x.source_bin else "","to":x.destination_bin.code if x.destination_bin else "","quantity":str(x.quantity),"score":str(x.score),"completed_at":x.completed_at,"baseline":x.baseline_metrics} for x in completed.select_related("product","source_bin","destination_bin")[:200]]
        return response.Response({"period_days":int(request.query_params.get("days",30)),"completed":count,"moved_quantity":str(aggregate["quantity"] or 0),"average_score":str((score_total/count).quantize(Decimal("0.01")) if count else 0),"rows":rows})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def accept(self, request, pk=None):
        suggestion = WarehouseSuggestion.objects.select_for_update(of=("self",)).select_related(
            "product", "source_bin", "destination_bin"
        ).get(pk=self.get_object().pk)
        if suggestion.status != WarehouseSuggestion.Status.OPEN:
            return response.Response({"detail": "只有待处理建议可以接受。"}, status=status.HTTP_409_CONFLICT)
        validation = self.get_serializer(suggestion, data={}, partial=True)
        if not validation.is_valid():
            return response.Response(validation.errors, status=status.HTTP_409_CONFLICT)
        suggestion.status = WarehouseSuggestion.Status.ACCEPTED
        suggestion.accepted_by = request.user
        suggestion.save(update_fields=["status", "accepted_by", "updated_at"])
        steps = (["source_bin"] if suggestion.source_bin_id else []) + ["product"] + (["destination_bin"] if suggestion.destination_bin_id else [])
        task, _ = WarehouseExecutionTask.objects.get_or_create(
            suggestion=suggestion,
            defaults={
                "number": f"WT-{timezone.now():%Y%m%d%H%M%S}-{suggestion.pk}",
                "required_steps": steps,
                "created_by": request.user,
            },
        )
        AuditEvent.objects.create(
            actor=request.user, action="inventory.warehouse_task.created",
            entity_type="WarehouseExecutionTask", entity_id=str(task.pk),
            after={"number": task.number, "suggestion": suggestion.pk, "required_steps": steps},
        )
        return response.Response(WarehouseExecutionTaskSerializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    def dismiss(self, request, pk=None):
        suggestion = self.get_object()
        if suggestion.status != WarehouseSuggestion.Status.OPEN:
            return response.Response({"detail": "只有待处理建议可以忽略。"}, status=status.HTTP_409_CONFLICT)
        suggestion.status = WarehouseSuggestion.Status.DISMISSED
        suggestion.accepted_by = request.user
        suggestion.save(update_fields=["status", "accepted_by", "updated_at"])
        return response.Response(self.get_serializer(suggestion).data)

    @decorators.action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        return response.Response(
            {"detail": "请从仓库执行任务完成来源仓位、商品和目标仓位扫码后再入账。"},
            status=status.HTTP_409_CONFLICT,
        )


class WarehouseExecutionTaskViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = WarehouseExecutionTask.objects.select_related(
        "suggestion__product", "suggestion__source_bin", "suggestion__destination_bin",
        "assigned_to", "executed_movement",
    ).prefetch_related("scan_events")
    serializer_class = WarehouseExecutionTaskSerializer
    search_fields = ["number", "suggestion__product__sku", "suggestion__product__name_zh"]
    ordering_fields = ["created_at", "status", "number"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("status"):
            queryset = queryset.filter(status=self.request.query_params["status"])
        return queryset

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def claim(self, request, pk=None):
        task = WarehouseExecutionTask.objects.select_for_update().get(pk=self.get_object().pk)
        if task.status not in [WarehouseExecutionTask.Status.READY, WarehouseExecutionTask.Status.IN_PROGRESS]:
            return response.Response({"detail": "当前任务不能领取。"}, status=status.HTTP_409_CONFLICT)
        if task.assigned_to_id and task.assigned_to_id != request.user.id:
            return response.Response({"detail": "任务已被其他人员领取。"}, status=status.HTTP_409_CONFLICT)
        task.assigned_to = request.user
        task.status = WarehouseExecutionTask.Status.IN_PROGRESS
        task.started_at = task.started_at or timezone.now()
        task.save(update_fields=["assigned_to", "status", "started_at", "updated_at"])
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def scan(self, request, pk=None):
        payload = WarehouseTaskScanSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        task = WarehouseExecutionTask.objects.select_for_update(of=("self",)).select_related(
            "suggestion__product", "suggestion__source_bin", "suggestion__destination_bin"
        ).get(pk=self.get_object().pk)
        if task.status == WarehouseExecutionTask.Status.READY:
            task.assigned_to = request.user
            task.status = WarehouseExecutionTask.Status.IN_PROGRESS
            task.started_at = timezone.now()
        if task.status != WarehouseExecutionTask.Status.IN_PROGRESS:
            return response.Response({"detail": "只有执行中的任务可以扫码。"}, status=status.HTTP_409_CONFLICT)
        if task.assigned_to_id != request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "只能操作本人领取的任务。"}, status=status.HTTP_403_FORBIDDEN)
        step = payload.validated_data["step"]
        token = payload.validated_data["token"].strip()
        quantity = payload.validated_data["quantity"]
        expected = None
        product = None
        storage_bin = None
        if step == "source_bin":
            storage_bin = task.suggestion.source_bin
            expected = storage_bin and token.lower() in {storage_bin.code.lower(), storage_bin.barcode.lower()}
        elif step == "destination_bin":
            storage_bin = task.suggestion.destination_bin
            expected = storage_bin and token.lower() in {storage_bin.code.lower(), storage_bin.barcode.lower()}
        else:
            try:
                product = resolve_product_token(token)
            except ValidationError:
                product = None
            expected = product and product.pk == task.suggestion.product_id and quantity == task.suggestion.quantity
        if not expected:
            ScanEvent.objects.create(
                operation=f"warehouse_task_{step}", barcode=token, product=product, storage_bin=storage_bin,
                quantity=quantity, reference_type="WarehouseExecutionTask", reference_id=str(task.pk),
                result="rejected", message="扫码内容与执行任务不一致。", scanned_by=request.user,
                warehouse_task=task,
            )
            return response.Response({"detail": "扫码内容与执行任务不一致。"}, status=status.HTTP_409_CONFLICT)
        completed = [item for item in (task.completed_steps or []) if item.get("step") != step]
        completed.append({"step": step, "token": token, "quantity": str(quantity), "at": timezone.now().isoformat()})
        task.completed_steps = completed
        task.save(update_fields=["assigned_to", "status", "started_at", "completed_steps", "updated_at"])
        ScanEvent.objects.create(
            operation=f"warehouse_task_{step}", barcode=token, product=product or task.suggestion.product,
            storage_bin=storage_bin, quantity=quantity, reference_type="WarehouseExecutionTask",
            reference_id=str(task.pk), result="accepted", message=step, scanned_by=request.user,
            warehouse_task=task,
        )
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def complete(self, request, pk=None):
        task = WarehouseExecutionTask.objects.select_for_update(of=("self",)).select_related("suggestion").get(pk=self.get_object().pk)
        if task.status != WarehouseExecutionTask.Status.IN_PROGRESS:
            return response.Response({"detail": "只有执行中的任务可以完成。"}, status=status.HTTP_409_CONFLICT)
        completed = {item.get("step") for item in (task.completed_steps or [])}
        missing = [step for step in (task.required_steps or []) if step not in completed]
        if missing:
            return response.Response({"detail": f"尚未完成扫码：{', '.join(missing)}"}, status=status.HTTP_409_CONFLICT)
        try:
            suggestion = complete_warehouse_suggestion(suggestion=task.suggestion, user=request.user)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        task.status = WarehouseExecutionTask.Status.COMPLETED
        task.completed_at = timezone.now()
        task.executed_movement = suggestion.executed_movement
        task.save(update_fields=["status", "completed_at", "executed_movement", "updated_at"])
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        task = self.get_object()
        if task.status != WarehouseExecutionTask.Status.IN_PROGRESS:
            return response.Response({"detail": "只有执行中的任务可以暂停。"}, status=status.HTTP_409_CONFLICT)
        if task.assigned_to_id != request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "只能暂停本人领取的任务。"}, status=status.HTTP_403_FORBIDDEN)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"detail": "暂停任务必须填写至少 3 个字符的原因。"}, status=status.HTTP_400_BAD_REQUEST)
        task.status = WarehouseExecutionTask.Status.PAUSED
        task.paused_at = timezone.now()
        task.pause_reason = reason
        task.save(update_fields=["status", "paused_at", "pause_reason", "updated_at"])
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    def resume(self, request, pk=None):
        task = self.get_object()
        if task.status != WarehouseExecutionTask.Status.PAUSED:
            return response.Response({"detail": "只有暂停任务可以恢复。"}, status=status.HTTP_409_CONFLICT)
        if task.assigned_to_id != request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "只能恢复本人领取的任务。"}, status=status.HTTP_403_FORBIDDEN)
        task.status = WarehouseExecutionTask.Status.IN_PROGRESS
        task.paused_at = None
        task.pause_reason = ""
        task.save(update_fields=["status", "paused_at", "pause_reason", "updated_at"])
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"], url_path="report-exception")
    def report_exception(self, request, pk=None):
        task = self.get_object()
        note = str(request.data.get("note") or "").strip()
        if len(note) < 3:
            return response.Response({"detail": "异常说明至少 3 个字符。"}, status=status.HTTP_400_BAD_REQUEST)
        task.status = WarehouseExecutionTask.Status.REVIEW
        task.exception_note = note
        task.save(update_fields=["status", "exception_note", "updated_at"])
        return response.Response(self.get_serializer(task).data)

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        if not request.user.is_superuser:
            return response.Response({"detail": "只有管理员可以取消仓库执行任务。"}, status=status.HTTP_403_FORBIDDEN)
        task = self.get_object()
        if task.status == WarehouseExecutionTask.Status.COMPLETED:
            return response.Response({"detail": "已完成任务不能取消。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason") or "").strip()
        if len(reason) < 3:
            return response.Response({"detail": "取消任务必须填写至少 3 个字符的原因。"}, status=status.HTTP_400_BAD_REQUEST)
        task.status = WarehouseExecutionTask.Status.CANCELLED
        task.cancelled_at = timezone.now()
        task.cancelled_by = request.user
        task.cancel_reason = reason
        task.save(update_fields=["status", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
        return response.Response(self.get_serializer(task).data)
from .services import (
    add_inventory_count_product,
    available_quantity,
    cancel_inventory_count,
    cancel_inventory_transfer,
    cancel_sales_return,
    complete_inventory_transfer,
    complete_warehouse_suggestion,
    confirm_inventory_transfer,
    inventory_aging_report,
    post_inventory_count,
    preview_inventory_count_scope,
    quantity_at,
    quantity_at_bin,
    reserved_quantity,
    reverse_movement,
    resolve_product_token,
    receive_sales_return,
    save_inventory_count_lines,
    start_inventory_count,
    submit_inventory_count,
    approve_sales_return,
    activate_inventory_hold,
    release_inventory_hold,
    cancel_inventory_hold,
    dispatch_sales_return,
    inspect_sales_return,
    complete_sales_return,
    record_sales_return_refund,
    approve_sales_return_disposition,
    execute_sales_return_disposition,
    create_automatic_inventory_hold,
    available_quantity,
)


class InventoryLocationViewSet(viewsets.ModelViewSet):
    queryset = InventoryLocation.objects.all().order_by("code")
    serializer_class = InventoryLocationSerializer

    @decorators.action(detail=True, methods=["get"])
    def balances(self, request, pk=None):
        location = self.get_object()
        product_ids = set(StockMovement.objects.filter(destination_location=location).values_list("product_id", flat=True))
        product_ids.update(StockMovement.objects.filter(source_location=location).values_list("product_id", flat=True))
        return response.Response([
            {
                "product_id": product_id,
                "on_hand": quantity_at(product_id, location.id),
                "reserved": reserved_quantity(product_id, location.id),
                "available": available_quantity(product_id, location.id),
            }
            for product_id in sorted(product_ids)
        ])


class StockMovementViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = StockMovement.objects.select_related(
        "product", "source_location", "destination_location", "source_bin", "destination_bin",
        "created_by", "reversal_of", "reversal"
    ).order_by("-movement_date")
    serializer_class = StockMovementSerializer
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = [
        "reference", "product__sku", "product__ean", "product__source_reference", "product__name_zh",
        "source_location__code", "source_location__name", "destination_location__code",
        "destination_location__name", "source_bin__code", "destination_bin__code", "lot_code",
        "notes", "created_by__username", "created_by__first_name", "created_by__last_name",
    ]
    ordering_fields = ["movement_date", "created_at", "quantity", "reference"]

    def get_queryset(self):
        queryset = super().get_queryset()
        movement_type = self.request.query_params.get("movement_type")
        if movement_type:
            queryset = queryset.filter(movement_type=movement_type)
        date_from = self.request.query_params.get("date_from")
        date_to = self.request.query_params.get("date_to")
        if date_from:
            try:
                queryset = queryset.filter(movement_date__date__gte=date.fromisoformat(date_from))
            except ValueError:
                pass
        if date_to:
            try:
                queryset = queryset.filter(movement_date__date__lte=date.fromisoformat(date_to))
            except ValueError:
                pass
        audit_status = self.request.query_params.get("audit_status")
        if audit_status == "effective":
            queryset = queryset.filter(reversal_of__isnull=True, reversal__isnull=True)
        elif audit_status == "reversed":
            queryset = queryset.filter(reversal_of__isnull=True, reversal__isnull=False)
        elif audit_status == "reversal":
            queryset = queryset.filter(reversal_of__isnull=False)
        return queryset

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        queryset = StockMovement.objects.all()
        by_type = {choice: 0 for choice in StockMovement.MovementType.values}
        for row in queryset.values("movement_type").annotate(count=Count("id")):
            by_type[row["movement_type"]] = row["count"]
        return response.Response({
            "total": queryset.count(),
            "by_type": by_type,
            "effective": queryset.filter(reversal_of__isnull=True, reversal__isnull=True).count(),
            "reversed": queryset.filter(reversal_of__isnull=True, reversal__isnull=False).count(),
            "reversal": queryset.filter(reversal_of__isnull=False).count(),
        })

    @decorators.action(detail=True, methods=["post"])
    def reverse(self, request, pk=None):
        user = request.user
        is_admin = user.is_superuser or user.groups.filter(name=ADMIN).exists()
        if not is_admin:
            return response.Response(
                {"detail": "只有 ERP 管理员可以冲销库存流水。"},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = StockMovementReversalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reversal = reverse_movement(
                movement=self.get_object(),
                reason=serializer.validated_data["reason"],
                user=user,
            )
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(reversal).data, status=status.HTTP_201_CREATED)


class PickingListViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    queryset = PickingList.objects.select_related(
        "order__customer", "location", "wave", "started_by", "completed_by", "delivery_note"
    ).prefetch_related(
        "lines__product", "lines__order_line", "lines__storage_bin__zone"
    ).order_by("-created_at")
    serializer_class = PickingListSerializer

    @decorators.action(detail=True, methods=["get"])
    def printable(self, request, pk=None):
        return TemplateResponse(request, "documents/picking_list.html", {"picking": self.get_object()})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def start(self, request, pk=None):
        picking = PickingList.objects.select_for_update(of=("self",)).select_related("order").get(pk=pk)
        if picking.status != PickingList.Status.DRAFT:
            return response.Response({"detail": "只有待配货单可以开始。"}, status=status.HTTP_409_CONFLICT)
        picking.status = PickingList.Status.IN_PROGRESS
        picking.started_at = timezone.now()
        picking.started_by = request.user
        picking.order.status = "picking"
        picking.save(update_fields=["status", "started_at", "started_by", "updated_at"])
        picking.order.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking.started", entity_type="PickingList",
            entity_id=str(picking.id), before={"status": PickingList.Status.DRAFT},
            after={"status": picking.status},
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=picking.pk)).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        picking = PickingList.objects.select_for_update(of=("self",)).select_related("order").get(pk=pk)
        if picking.status == PickingList.Status.CANCELLED:
            return response.Response(self.get_serializer(self.get_queryset().get(pk=picking.pk)).data)
        if picking.status == PickingList.Status.COMPLETED or hasattr(picking, "delivery_note"):
            return response.Response(
                {"detail": "已完成配货或已生成 DDT 的配货单不能直接取消。"},
                status=status.HTTP_409_CONFLICT,
            )
        reason = str(request.data.get("reason") or "").strip()
        if not reason:
            return response.Response({"reason": ["取消原因不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        before = picking.status
        picking.status = PickingList.Status.CANCELLED
        picking.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking.cancelled", entity_type="PickingList",
            entity_id=str(picking.id), before={"status": before},
            after={"status": picking.status, "reason": reason},
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=picking.pk)).data)

    @decorators.action(detail=True, methods=["post"], url_path="save-lines")
    @transaction.atomic
    def save_lines(self, request, pk=None):
        picking = PickingList.objects.select_for_update().get(pk=pk)
        if picking.status not in [PickingList.Status.DRAFT, PickingList.Status.IN_PROGRESS]:
            return response.Response({"detail": "已完成或已取消的配货单不可修改。"}, status=status.HTTP_409_CONFLICT)
        payload = PickingLinesUpdateSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        values = payload.validated_data["lines"]
        line_map = {
            line.pk: line for line in PickingLine.objects.select_for_update().filter(
                picking_list=picking, pk__in=[item["id"] for item in values]
            )
        }
        if len(line_map) != len(values):
            return response.Response({"detail": "部分配货明细不存在或不属于当前配货单。"}, status=status.HTTP_409_CONFLICT)
        for item in values:
            line = line_map[item["id"]]
            picked = item["picked_quantity"]
            if picked > line.requested_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 实配数量不能超过应配数量。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if picked < line.scanned_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 实配数量不能小于已扫码数量。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if picked != line.scanned_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 实配数量必须由扫码累计生成，不能手工改写。"},
                    status=status.HTTP_409_CONFLICT,
                )
            storage_bin = item.get("storage_bin", line.storage_bin)
            if storage_bin and storage_bin.zone.location_id != picking.location_id:
                return response.Response({"detail": "所选库位不属于当前配货仓库。"}, status=status.HTTP_409_CONFLICT)
            effective_lot = str(item.get("lot_code", line.lot_code) or "").strip()
            effective_expiry = item.get("expiry_date", line.expiry_date)
            if picked > 0 and line.product.requires_lot_tracking and not effective_lot:
                return response.Response({"detail": f"{line.product.sku} 必须填写批次号。"}, status=status.HTTP_409_CONFLICT)
            if picked > 0 and line.product.requires_expiry_date and not effective_expiry:
                return response.Response({"detail": f"{line.product.sku} 必须填写有效期。"}, status=status.HTTP_409_CONFLICT)
            for field in ("picked_quantity", "lot_code", "expiry_date", "storage_bin", "exception_code", "exception_note"):
                if field in item:
                    setattr(line, field, item[field])
            line.full_clean()
            line.save(update_fields=[
                "picked_quantity", "lot_code", "expiry_date", "storage_bin", "exception_code", "exception_note"
            ])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking.lines_saved", entity_type="PickingList",
            entity_id=str(picking.id), after={"line_ids": [item["id"] for item in values]},
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=picking.pk)).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def scan(self, request, pk=None):
        picking = PickingList.objects.select_for_update().get(pk=pk)
        if picking.status != PickingList.Status.IN_PROGRESS:
            return response.Response({"detail": "只有配货中的任务可以扫码。"}, status=status.HTTP_409_CONFLICT)
        payload = PickingScanSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        values = payload.validated_data
        try:
            product = resolve_product_token(values["token"])
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        try:
            line = PickingLine.objects.select_for_update(of=("self",)).select_related("product", "storage_bin__zone").get(
                pk=values["line_id"], picking_list=picking
            )
        except PickingLine.DoesNotExist:
            return response.Response({"detail": "配货明细不存在。"}, status=status.HTTP_404_NOT_FOUND)
        if line.product_id != product.pk:
            return response.Response({"detail": "扫描商品与所选配货明细不一致。"}, status=status.HTTP_409_CONFLICT)
        bin_code = str(values.get("bin_code") or "").strip()
        storage_bin = None
        if bin_code:
            storage_bin = StorageBin.objects.filter(
                Q(code__iexact=bin_code) | Q(barcode__iexact=bin_code), active=True
            ).select_related("zone").first()
            if not storage_bin:
                return response.Response({"detail": "未找到启用的库位。"}, status=status.HTTP_409_CONFLICT)
            if storage_bin.zone.location_id != picking.location_id:
                return response.Response({"detail": "扫描库位不属于当前配货仓库。"}, status=status.HTTP_409_CONFLICT)
            if line.storage_bin_id and line.storage_bin_id != storage_bin.pk:
                return response.Response({"detail": "扫描库位与配货明细指定库位不一致。"}, status=status.HTTP_409_CONFLICT)
        quantity = values["quantity"]
        new_quantity = line.scanned_quantity + quantity
        if new_quantity > line.requested_quantity:
            return response.Response({"detail": "累计扫码数量不能超过应配数量。"}, status=status.HTTP_409_CONFLICT)
        line.scanned_quantity = new_quantity
        line.picked_quantity = new_quantity
        line.last_scanned_at = timezone.now()
        if storage_bin:
            line.storage_bin = storage_bin
        line.save(update_fields=["scanned_quantity", "picked_quantity", "last_scanned_at", "storage_bin"])
        ScanEvent.objects.create(
            operation="picking", barcode=values["token"], product=product, storage_bin=storage_bin or line.storage_bin,
            quantity=quantity, reference_type="PickingLine", reference_id=str(line.pk), result="accepted",
            message=f"配货单 {picking.number}", scanned_by=request.user,
        )
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking.scanned", entity_type="PickingList",
            entity_id=str(picking.id), after={
                "line_id": line.id, "product": product.sku, "quantity": str(quantity),
                "storage_bin": storage_bin.code if storage_bin else "",
            },
        )
        return response.Response(self.get_serializer(self.get_queryset().get(pk=picking.pk)).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def complete(self, request, pk=None):
        picking = PickingList.objects.select_for_update(of=("self",)).select_related("order__customer", "location").get(pk=pk)
        if picking.status == PickingList.Status.COMPLETED and hasattr(picking, "delivery_note"):
            return response.Response(DeliveryNoteSerializer(picking.delivery_note).data)
        if picking.status != PickingList.Status.IN_PROGRESS:
            return response.Response({"detail": "当前配货单不能完成。"}, status=status.HTTP_409_CONFLICT)
        payload = PickingCompleteSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        values = payload.validated_data
        lines = list(picking.lines.select_for_update(of=("self",)).select_related("product", "order_line"))
        if not lines or all(line.picked_quantity <= 0 for line in lines):
            return response.Response({"detail": "至少需要一条实配数量大于零的明细。"}, status=status.HTTP_409_CONFLICT)
        for line in lines:
            if line.picked_quantity < 0 or line.picked_quantity > line.requested_quantity:
                return response.Response({"detail": "实配数量不能小于零或超过应配数量。"}, status=status.HTTP_409_CONFLICT)
            if line.picked_quantity > 0 and line.product.requires_lot_tracking and not line.lot_code.strip():
                return response.Response({"detail": f"{line.product.sku} 必须填写批次号。"}, status=status.HTTP_409_CONFLICT)
            if line.picked_quantity > 0 and line.product.requires_expiry_date and not line.expiry_date:
                return response.Response({"detail": f"{line.product.sku} 必须填写有效期。"}, status=status.HTTP_409_CONFLICT)
            if line.picked_quantity < line.requested_quantity and not line.exception_code:
                return response.Response(
                    {"detail": f"{line.product.sku} 未足量配货，必须登记差异原因。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if line.picked_quantity != line.scanned_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 实配数量与扫码累计数量不一致。"},
                    status=status.HTTP_409_CONFLICT,
                )
            reservation = InventoryReservation.objects.select_for_update().filter(
                order_line=line.order_line, location=picking.location,
                status=InventoryReservation.Status.ACTIVE,
            ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).first()
            if not reservation or reservation.quantity < line.picked_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 缺少足额有效库存预留，不能完成配货。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if quantity_at(line.product_id, picking.location_id) < line.picked_quantity:
                return response.Response(
                    {"detail": f"{line.product.sku} 当前实物库存不足，不能完成配货。"},
                    status=status.HTTP_409_CONFLICT,
                )
            order_line = line.order_line
            if not order_line:
                return response.Response({"detail": "配货明细缺少对应订单行。"}, status=status.HTTP_409_CONFLICT)
        if DeliveryNote.objects.filter(number=values["delivery_note_number"]).exists():
            return response.Response({"detail": "DDT 编号已存在。"}, status=status.HTTP_409_CONFLICT)
        try:
            with transaction.atomic():
                note = DeliveryNote.objects.create(
                    number=values["delivery_note_number"], picking_list=picking, order=picking.order,
                    source_location=picking.location, issue_date=values.get("issue_date", date.today()),
                    shipping_address=picking.order.shipping_address, created_by=request.user,
                )
        except IntegrityError:
            return response.Response({"detail": "DDT 编号已存在或配货单已生成 DDT。"}, status=status.HTTP_409_CONFLICT)
        for line in lines:
            if line.picked_quantity <= 0:
                continue
            DeliveryNoteLine.objects.create(
                delivery_note=note, order_line=line.order_line, product=line.product,
                quantity=line.picked_quantity, lot_code=line.lot_code,
            )
        for line in lines:
            shortage = line.requested_quantity - line.picked_quantity
            if shortage > 0:
                PickingBackorder.objects.get_or_create(
                    source_picking_line=line,
                    defaults={
                        "number": f"BO-{picking.number}-{line.pk}",
                        "order_line": line.order_line,
                        "quantity": shortage,
                        "reason_code": line.exception_code,
                        "reason": line.exception_note,
                    },
                )
        picking.status = PickingList.Status.COMPLETED
        picking.completed_at = timezone.now()
        picking.completed_by = request.user
        picking.save(update_fields=["status", "completed_at", "completed_by", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="inventory.picking.completed", entity_type="PickingList",
            entity_id=str(picking.id), after={"delivery_note": note.number},
        )
        return response.Response(DeliveryNoteSerializer(note).data, status=status.HTTP_201_CREATED)


class InventoryReservationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = InventoryReservation.objects.select_related("order_line__order", "order_line__product", "location").order_by("-created_at")
    serializer_class = InventoryReservationSerializer


class InventoryCountViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    latest_cost = InventoryValuationLayer.objects.filter(
        product_id=OuterRef("product_id"),
    ).order_by("-posted_at", "-id").values("total_unit_cost_eur")[:1]
    latest_cost_status = InventoryValuationLayer.objects.filter(
        product_id=OuterRef("product_id"),
    ).order_by("-posted_at", "-id").values("cost_status")[:1]
    serializer_class = InventoryCountSerializer

    def _summary_list(self):
        return self.action == "list" and self.request.query_params.get("expanded") not in {"1", "true", "yes"}

    def get_serializer_class(self):
        return InventoryCountListSerializer if self._summary_list() else InventoryCountSerializer

    def get_queryset(self):
        base = InventoryCount.objects.select_related("location", "zone", "storage_bin", "category").order_by("-created_at")
        if self._summary_list():
            return base.annotate(
                line_count=Count("lines"),
                counted_count=Count("lines", filter=Q(lines__counted_quantity__isnull=False)),
            )
        return base.prefetch_related(
            Prefetch(
                "lines",
                queryset=InventoryCountLine.objects.select_related("product", "posted_movement").annotate(
                    reference_unit_cost_eur=Subquery(
                        self.latest_cost,
                        output_field=DecimalField(max_digits=16, decimal_places=6),
                    ),
                    reference_cost_status=Subquery(self.latest_cost_status),
                ),
            )
        )

    def _run(self, service, **kwargs):
        try:
            count = service(inventory_count=self.get_object(), user=self.request.user, **kwargs)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        count = self.get_queryset().get(pk=count.pk)
        return response.Response(self.get_serializer(count).data)

    @decorators.action(detail=False, methods=["post"], url_path="preview")
    def preview(self, request):
        serializer = InventoryCountScopePreviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        target_ids = list(data.get("target_product_ids") or [])
        resolved_products = []
        try:
            for token in data.get("product_tokens") or []:
                product = resolve_product_token(token)
                if product.pk not in target_ids:
                    target_ids.append(product.pk)
                resolved_products.append({
                    "id": product.pk,
                    "sku": product.sku,
                    "reference": product.source_reference,
                    "name": product.name_zh or product.name_it or product.name_en,
                })
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_400_BAD_REQUEST)
        result = preview_inventory_count_scope(
            location=data["location"],
            zone=data.get("zone"),
            storage_bin=data.get("storage_bin"),
            category=data.get("category"),
            target_product_ids=target_ids,
            workload_limit=data["workload_limit"],
        )
        result["resolved_product_ids"] = target_ids
        result["resolved_products"] = resolved_products
        return response.Response(result)

    @decorators.action(detail=True, methods=["post"])
    def start(self, request, pk=None):
        return self._run(start_inventory_count)

    @decorators.action(detail=True, methods=["post"], url_path="add-product")
    def add_product(self, request, pk=None):
        serializer = InventoryCountAddProductSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            add_inventory_count_product(
                inventory_count=self.get_object(),
                sku=serializer.validated_data["sku"],
                storage_bin=serializer.validated_data.get("storage_bin"),
                user=request.user,
            )
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        count = self.get_queryset().get(pk=pk)
        return response.Response(self.get_serializer(count).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="save-lines")
    def save_lines(self, request, pk=None):
        serializer = InventoryCountLinesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run(save_inventory_count_lines, updates=serializer.validated_data["lines"])

    @decorators.action(detail=True, methods=["post"])
    def submit(self, request, pk=None):
        return self._run(submit_inventory_count)

    @decorators.action(detail=True, methods=["post"], url_path="post")
    def approve(self, request, pk=None):
        user = request.user
        is_admin = user.is_superuser or user.groups.filter(name=ADMIN).exists()
        if not is_admin:
            return response.Response(
                {"detail": "只有 ERP 管理员可以批准盘点差异入账。"}, status=status.HTTP_403_FORBIDDEN,
            )
        return self._run(post_inventory_count)

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        serializer = InventoryCountCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run(cancel_inventory_count, reason=serializer.validated_data["reason"])

    @decorators.action(detail=True, methods=["get"], url_path="download-xlsx")
    def download_xlsx(self, request, pk=None):
        count = self.get_object()
        AuditEvent.objects.create(
            actor=request.user,
            action="inventory.count.xlsx_downloaded",
            entity_type="InventoryCount",
            entity_id=str(count.pk),
            after={"number": count.number, "location": count.location.code},
        )
        filename = f"inventory-count-{count.number}.xlsx"
        return FileResponse(
            build_inventory_count_xlsx(count),
            as_attachment=True,
            filename=filename,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )


class WorkflowViewSetMixin:
    def _admin(self):
        user = self.request.user
        return user.is_superuser or user.groups.filter(name=ADMIN).exists()

    def _run_workflow(self, service, **kwargs):
        result_serializer = kwargs.pop("serializer_class", None)
        try:
            item = service(user=self.request.user, **kwargs)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        if result_serializer:
            return response.Response(result_serializer(item, context={"request": self.request}).data)
        item = self.get_queryset().get(pk=item.pk)
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=False, methods=["post"], url_path="resolve-product")
    def resolve_product(self, request):
        serializer = ProductScanSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            product = resolve_product_token(serializer.validated_data["token"])
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response({
            "id": product.pk,
            "sku": product.sku,
            "source_reference": product.source_reference,
            "ean": product.ean,
            "name": product.name_zh,
            "base_uom": product.base_uom,
            "position_code": product.position_code,
        })


class InventoryTransferViewSet(
    WorkflowViewSetMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    queryset = InventoryTransfer.objects.select_related(
        "source_location", "destination_location"
    ).prefetch_related("lines__product", "lines__movement").order_by("-created_at")
    serializer_class = InventoryTransferSerializer

    @decorators.action(detail=True, methods=["post"])
    def confirm(self, request, pk=None):
        return self._run_workflow(confirm_inventory_transfer, inventory_transfer=self.get_object())

    @decorators.action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        return self._run_workflow(complete_inventory_transfer, inventory_transfer=self.get_object())

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        serializer = InventoryCountCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(
            cancel_inventory_transfer,
            inventory_transfer=self.get_object(),
            reason=serializer.validated_data["reason"],
        )


class InventoryHoldViewSet(
    WorkflowViewSetMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    queryset = InventoryHold.objects.select_related("source_location", "quarantine_location").prefetch_related(
        "lines__product", "lines__freeze_movement", "releases__destination_location", "releases__lines__movement"
    ).order_by("-created_at")
    serializer_class = InventoryHoldSerializer

    @decorators.action(detail=False, methods=["post"], url_path="auto-trigger")
    def auto_trigger(self, request):
        if not self._admin():
            return response.Response({"detail": "只有 ERP 管理员可以触发自动冻结。"}, status=status.HTTP_403_FORBIDDEN)
        try:
            product = Product.objects.get(pk=request.data.get("product"))
            source_location = InventoryLocation.objects.get(pk=request.data.get("source_location"))
            quarantine_location = InventoryLocation.objects.get(pk=request.data.get("quarantine_location"))
            quantity = Decimal(str(request.data.get("quantity") or "0"))
            if quantity <= 0:
                raise ValidationError("冻结数量必须大于零。")
            hold = create_automatic_inventory_hold(product=product, source_location=source_location, quarantine_location=quarantine_location, quantity=quantity, reason_code=str(request.data.get("reason_code") or ""), reason=str(request.data.get("reason") or "").strip() or "系统风险事件", source_type=str(request.data.get("source_type") or "risk_event"), source_reference=str(request.data.get("source_reference") or "").strip(), lot_code=str(request.data.get("lot_code") or "").strip(), user=request.user)
        except (Product.DoesNotExist, InventoryLocation.DoesNotExist):
            return response.Response({"detail": "商品或库存位置不存在。"}, status=status.HTTP_400_BAD_REQUEST)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_409_CONFLICT)
        return response.Response(self.get_serializer(hold).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        if not self._admin():
            return response.Response({"detail": "只有 ERP 管理员可以批准并生效库存冻结。"}, status=status.HTTP_403_FORBIDDEN)
        return self._run_workflow(activate_inventory_hold, inventory_hold=self.get_object())

    @decorators.action(detail=True, methods=["post"])
    def release(self, request, pk=None):
        if not self._admin():
            return response.Response({"detail": "只有 ERP 管理员可以执行库存解冻或处置。"}, status=status.HTTP_403_FORBIDDEN)
        serializer = InventoryHoldReleaseInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(release_inventory_hold, inventory_hold=self.get_object(), data=serializer.validated_data)

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        serializer = InventoryCountCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(cancel_inventory_hold, inventory_hold=self.get_object(), reason=serializer.validated_data["reason"])


class SalesReturnViewSet(
    WorkflowViewSetMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    queryset = SalesReturn.objects.select_related(
        "customer", "sales_order", "sales_invoice", "delivery_note", "destination_location", "credit_note"
    ).prefetch_related(
        "lines__product", "lines__invoice_line", "lines__delivery_note_line",
        "lines__good_movement", "lines__damaged_movement",
        "dispositions__return_line__product", "dispositions__source_location", "dispositions__destination_location",
    ).order_by("-created_at")
    serializer_class = SalesReturnSerializer

    @decorators.action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        if not self._admin():
            return response.Response(
                {"detail": "只有 ERP 管理员可以批准销售退货。"}, status=status.HTTP_403_FORBIDDEN,
            )
        return self._run_workflow(approve_sales_return, sales_return=self.get_object())

    @decorators.action(detail=True, methods=["post"])
    def receive(self, request, pk=None):
        return self._run_workflow(receive_sales_return, sales_return=self.get_object())

    @decorators.action(detail=True, methods=["post"], url_path="mark-in-transit")
    def mark_in_transit(self, request, pk=None):
        return self._run_workflow(dispatch_sales_return, sales_return=self.get_object())

    @decorators.action(detail=True, methods=["post"])
    def inspect(self, request, pk=None):
        serializer = SalesReturnInspectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(inspect_sales_return, sales_return=self.get_object(), lines_data=serializer.validated_data["lines"])

    @decorators.action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        return self._run_workflow(complete_sales_return, sales_return=self.get_object())

    @decorators.action(detail=True, methods=["post"], url_path="approve-disposition")
    def approve_disposition(self, request, pk=None):
        sales_return = self.get_object()
        try:
            disposition = sales_return.dispositions.get(pk=request.data.get("disposition"))
        except (SalesReturnDisposition.DoesNotExist, TypeError, ValueError):
            return response.Response({"detail": "退货处置记录不存在。"}, status=status.HTTP_404_NOT_FOUND)
        serializer = SalesReturnDispositionApprovalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(
            approve_sales_return_disposition,
            disposition=disposition,
            decision=serializer.validated_data.get("decision", ""),
            destination_location=serializer.validated_data["destination_location"],
            notes=serializer.validated_data.get("notes", ""),
            serializer_class=SalesReturnDispositionSerializer,
        )

    @decorators.action(detail=True, methods=["post"], url_path="execute-disposition")
    def execute_disposition(self, request, pk=None):
        sales_return = self.get_object()
        try:
            disposition = sales_return.dispositions.get(pk=request.data.get("disposition"))
        except (SalesReturnDisposition.DoesNotExist, TypeError, ValueError):
            return response.Response({"detail": "退货处置记录不存在。"}, status=status.HTTP_404_NOT_FOUND)
        return self._run_workflow(
            execute_sales_return_disposition,
            disposition=disposition,
            serializer_class=SalesReturnDispositionSerializer,
        )

    @decorators.action(detail=True, methods=["post"], url_path="record-refund")
    def record_refund(self, request, pk=None):
        serializer = SalesReturnRefundSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(
            record_sales_return_refund,
            sales_return=self.get_object(),
            data=serializer.validated_data,
        )

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        serializer = InventoryCountCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._run_workflow(
            cancel_sales_return,
            sales_return=self.get_object(),
            reason=serializer.validated_data["reason"],
        )


class InventoryReportViewSet(viewsets.ViewSet):
    @decorators.action(detail=False, methods=["get"], url_path="aging-metrics")
    def aging_metrics(self, request):
        as_of = timezone.localdate()
        report = inventory_aging_report(as_of=as_of, limit=2000)
        grouped={}
        for row in report["rows"]:
            if Decimal(row["quantity"])<=0: continue
            item=grouped.setdefault(row["product_id"],{"sku":row["sku"],"product_name":row["product_name"],"quantity":Decimal("0"),"weighted_days":Decimal("0"),"unknown_quantity":Decimal("0")})
            q=Decimal(row["quantity"]); item["quantity"]+=q
            if row["age_days"] is None: item["unknown_quantity"]+=q
            else: item["weighted_days"]+=q*Decimal(row["age_days"])
        movement_metrics={
            row["product_id"]:row for row in StockMovement.objects.values("product_id").annotate(
                first_receipt=Min("movement_date",filter=Q(movement_type=StockMovement.MovementType.RECEIPT)),
                last_receipt=Max("movement_date",filter=Q(movement_type=StockMovement.MovementType.RECEIPT)),
                last_shipment=Max("movement_date",filter=Q(movement_type=StockMovement.MovementType.SHIPMENT)),
                last_movement=Max("movement_date"),
            )
        }
        rules=list(InventoryAutomationRule.objects.filter(rule_type=InventoryAutomationRule.RuleType.AGING,active=True).values("code","name","config"))
        rows=[]
        for product_id,item in grouped.items():
            metric=movement_metrics.get(product_id,{})
            q=item["quantity"]; weighted=(item["weighted_days"]/(q-item["unknown_quantity"])) if q>item["unknown_quantity"] else None
            alerts=[]
            for rule in rules:
                threshold=int(rule["config"].get("age_days",365))
                if weighted is not None and weighted>=threshold: alerts.append(rule["name"])
            rows.append({**item,"quantity":str(q),"unknown_quantity":str(item["unknown_quantity"]),"weighted_average_age":round(float(weighted),1) if weighted is not None else None,"first_receipt":metric.get("first_receipt"),"last_receipt":metric.get("last_receipt"),"last_shipment":metric.get("last_shipment"),"last_movement":metric.get("last_movement"),"alerts":alerts})
        rows.sort(key=lambda x:(x["weighted_average_age"] is None,-(x["weighted_average_age"] or 0),x["sku"]))
        return response.Response({"as_of":as_of,"rules":rules,"rows":rows,"unknown_quantity":report["totals"]["unknown"],"negative_quantity":report["totals"]["negative"]})

    @decorators.action(detail=False, methods=["post"], url_path="aging-rebuild-preview")
    @transaction.atomic
    def aging_rebuild_preview(self, request):
        limit=min(max(int(request.data.get("limit",5000)),1),20000)
        candidates=StockMovement.objects.filter(movement_type=StockMovement.MovementType.RECEIPT,received_date__isnull=True).order_by("id")[:limit]
        changes=[{"movement_id":m.id,"old":None,"new":m.movement_date.date().isoformat(),"reference":m.reference} for m in candidates]
        batch=InventoryAgingRebuildBatch.objects.create(number=f"AGE-{timezone.now():%Y%m%d%H%M%S%f}",changes=changes,comparison={"candidate_count":len(changes),"rule":"receipt movement_date -> received_date"},created_by=request.user)
        AuditEvent.objects.create(actor=request.user,action="inventory.aging_rebuild.previewed",entity_type="InventoryAgingRebuildBatch",entity_id=str(batch.id),after=batch.comparison)
        return response.Response(InventoryAgingRebuildBatchSerializer(batch).data,status=status.HTTP_201_CREATED)

    @decorators.action(detail=False, methods=["post"], url_path="aging-rebuild-apply")
    @transaction.atomic
    def aging_rebuild_apply(self, request):
        batch=InventoryAgingRebuildBatch.objects.select_for_update().get(pk=request.data.get("batch_id"))
        if batch.status!=InventoryAgingRebuildBatch.Status.PREVIEW:
            return response.Response({"detail":"只有试算批次可以执行。"},status=status.HTTP_409_CONFLICT)
        applied=0
        for change in batch.changes:
            applied+=StockMovement.objects.filter(pk=change["movement_id"],received_date__isnull=True,movement_type=StockMovement.MovementType.RECEIPT).update(received_date=change["new"])
        batch.status=InventoryAgingRebuildBatch.Status.APPLIED; batch.applied_by=request.user; batch.applied_at=timezone.now(); batch.comparison={**batch.comparison,"applied_count":applied}
        batch.save(update_fields=["status","applied_by","applied_at","comparison","updated_at"])
        AuditEvent.objects.create(actor=request.user,action="inventory.aging_rebuild.applied",entity_type="InventoryAgingRebuildBatch",entity_id=str(batch.id),after={"applied":applied})
        return response.Response(InventoryAgingRebuildBatchSerializer(batch).data)

    @decorators.action(detail=False, methods=["post"], url_path="aging-rebuild-rollback")
    @transaction.atomic
    def aging_rebuild_rollback(self, request):
        batch=InventoryAgingRebuildBatch.objects.select_for_update().get(pk=request.data.get("batch_id"))
        if batch.status!=InventoryAgingRebuildBatch.Status.APPLIED:
            return response.Response({"detail":"只有已执行批次可以回滚。"},status=status.HTTP_409_CONFLICT)
        rolled=0
        for change in batch.changes:
            rolled+=StockMovement.objects.filter(pk=change["movement_id"],received_date=change["new"],movement_type=StockMovement.MovementType.RECEIPT).update(received_date=None)
        batch.status=InventoryAgingRebuildBatch.Status.ROLLED_BACK; batch.rolled_back_by=request.user; batch.rolled_back_at=timezone.now(); batch.comparison={**batch.comparison,"rolled_back_count":rolled}
        batch.save(update_fields=["status","rolled_back_by","rolled_back_at","comparison","updated_at"])
        AuditEvent.objects.create(actor=request.user,action="inventory.aging_rebuild.rolled_back",entity_type="InventoryAgingRebuildBatch",entity_id=str(batch.id),after={"rolled_back":rolled})
        return response.Response(InventoryAgingRebuildBatchSerializer(batch).data)

    @decorators.action(detail=False, methods=["get"], url_path="operations")
    def operations(self, request):
        today = timezone.localdate()
        cutoff_90 = timezone.now() - timedelta(days=90)
        cutoff_365 = timezone.now() - timedelta(days=365)
        internal_ids = set(
            InventoryLocation.objects.filter(kind=InventoryLocation.Kind.INTERNAL, active=True)
            .values_list("id", flat=True)
        )
        product_balances = {}
        bin_balances = {}
        movements = StockMovement.objects.values(
            "product_id", "source_location_id", "destination_location_id", "source_bin_id", "destination_bin_id"
        ).annotate(total=Sum("quantity"))
        for item in movements:
            quantity = item["total"]
            product_id = item["product_id"]
            if item["destination_location_id"] in internal_ids:
                product_balances[product_id] = product_balances.get(product_id, Decimal("0")) + quantity
            if item["source_location_id"] in internal_ids:
                product_balances[product_id] = product_balances.get(product_id, Decimal("0")) - quantity
            if item["destination_bin_id"]:
                bin_balances[item["destination_bin_id"]] = bin_balances.get(item["destination_bin_id"], Decimal("0")) + quantity
            if item["source_bin_id"]:
                bin_balances[item["source_bin_id"]] = bin_balances.get(item["source_bin_id"], Decimal("0")) - quantity

        shipment_rows = StockMovement.objects.filter(
            movement_type=StockMovement.MovementType.SHIPMENT,
            source_location_id__in=internal_ids,
            movement_date__gte=cutoff_365,
        ).values("product_id").annotate(
            shipped_365=Sum("quantity"),
            shipped_90=Sum("quantity", filter=Q(movement_date__gte=cutoff_90)),
            last_shipment=Max("movement_date"),
        )
        shipment_map = {row["product_id"]: row for row in shipment_rows}
        products = list(Product.objects.filter(active=True).select_related("category"))
        raw_rows = []
        for product in products:
            stock = product_balances.get(product.id, Decimal("0"))
            shipped = shipment_map.get(product.id, {})
            shipped_365 = shipped.get("shipped_365") or Decimal("0")
            shipped_90 = shipped.get("shipped_90") or Decimal("0")
            sales_value = shipped_365 * Decimal(product.retail_price or 0)
            turnover = shipped_365 / stock if stock > 0 else None
            last_shipment = shipped.get("last_shipment")
            raw_rows.append({
                "product_id": product.id,
                "sku": product.sku,
                "product_name": product.name_zh,
                "category": product.category.name_zh if product.category else product.category_name,
                "stock": stock,
                "shipped_90": shipped_90,
                "shipped_365": shipped_365,
                "sales_value_365": sales_value,
                "last_shipment": last_shipment,
                "turnover": turnover,
                "slow_moving": stock > 0 and shipped_90 <= 0,
            })
        total_value = sum((row["sales_value_365"] for row in raw_rows), Decimal("0"))
        cumulative = Decimal("0")
        for row in sorted(raw_rows, key=lambda item: item["sales_value_365"], reverse=True):
            cumulative += row["sales_value_365"]
            share = cumulative / total_value * Decimal("100") if total_value else Decimal("100")
            row["abc_class"] = "A" if share <= 80 else "B" if share <= 95 else "C"
        result_rows = [{
            **row,
            "stock": str(row["stock"]),
            "shipped_90": str(row["shipped_90"]),
            "shipped_365": str(row["shipped_365"]),
            "sales_value_365": str(row["sales_value_365"].quantize(Decimal("0.01"))),
            "last_shipment": row["last_shipment"].isoformat() if row["last_shipment"] else None,
            "turnover": str(row["turnover"].quantize(Decimal("0.01"))) if row["turnover"] is not None else None,
        } for row in sorted(raw_rows, key=lambda item: (item["abc_class"], -item["sales_value_365"]))]
        bins = []
        for item in StorageBin.objects.select_related("zone__location").filter(active=True):
            used = bin_balances.get(item.id, Decimal("0"))
            capacity = item.capacity_quantity
            utilization = used / capacity * Decimal("100") if capacity and capacity > 0 else None
            bins.append({
                "id": item.id, "warehouse": item.zone.location.code, "zone": item.zone.code, "bin": item.code,
                "bin_type": item.bin_type, "used_quantity": str(used),
                "capacity_quantity": str(capacity) if capacity is not None else None,
                "utilization_percent": str(utilization.quantize(Decimal("0.1"))) if utilization is not None else None,
                "over_capacity": bool(capacity and used > capacity),
                "map_x": str(item.map_x), "map_y": str(item.map_y),
                "map_width": str(item.map_width), "map_height": str(item.map_height),
                "pick_sequence": item.pick_sequence,
            })
        return response.Response({
            "as_of": today,
            "basis": {
                "abc": "近365天发货金额累计占比：A≤80%，B≤95%，其余C",
                "turnover": "近365天发货数量 ÷ 当前库存",
                "slow_moving": "当前有库存且近90天无发货",
                "bin_utilization": "库位当前数量 ÷ 已配置容量",
            },
            "summary": {
                "products": len(result_rows),
                "stocked_products": sum(1 for row in raw_rows if row["stock"] > 0),
                "slow_moving": sum(1 for row in raw_rows if row["slow_moving"]),
                "a_items": sum(1 for row in raw_rows if row["abc_class"] == "A"),
                "over_capacity_bins": sum(1 for row in bins if row["over_capacity"]),
                "bins_without_capacity": sum(1 for row in bins if row["capacity_quantity"] is None),
            },
            "products": result_rows,
            "bins": sorted(bins, key=lambda item: (item["warehouse"], item["zone"], item["bin"])),
        })

    def _report(self, request):
        as_of = request.query_params.get("as_of")
        try:
            as_of_date = datetime.strptime(as_of, "%Y-%m-%d").date() if as_of else date.today()
        except ValueError:
            raise ValidationError("as_of 必须使用 YYYY-MM-DD 格式。")
        return inventory_aging_report(
            as_of=as_of_date,
            location_id=request.query_params.get("location") or None,
            product_id=request.query_params.get("product") or None,
            category_id=request.query_params.get("category") or None,
            supplier_id=request.query_params.get("supplier") or None,
            age_bucket=request.query_params.get("age_bucket") or None,
            expiry_status=request.query_params.get("expiry_status") or None,
            offset=request.query_params.get("offset") or 0,
            limit=request.query_params.get("limit") or 500,
        )

    @decorators.action(detail=False, methods=["get"])
    def aging(self, request):
        try:
            return response.Response(self._report(request))
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_400_BAD_REQUEST)

    @decorators.action(detail=False, methods=["get"], url_path="aging-csv")
    def aging_csv(self, request):
        try:
            report = self._report(request)
        except ValidationError as exc:
            return response.Response({"detail": exc.messages}, status=status.HTTP_400_BAD_REQUEST)
        output = HttpResponse(content_type="text/csv; charset=utf-8")
        output["Content-Disposition"] = f'attachment; filename="inventory-aging-{report["as_of"]}.csv"'
        output.write("\ufeff")
        writer = csv.writer(output)
        writer.writerow([
            "SKU", "商品", "仓库", "库位ID", "批次", "来源单据", "收货日期", "库龄天数", "库龄区间",
            "有效期", "距到期天数", "效期状态", "剩余数量", "单位成本 EUR", "库存价值 EUR",
        ])
        for row in report["rows"]:
            writer.writerow([
                row["sku"], row["product_name"], row["location_code"], row["storage_bin_id"] or "",
                row["lot_code"], row["source_reference"], row["received_date"] or "日期未知",
                row["age_days"] if row["age_days"] is not None else "", row["age_bucket"],
                row["expiry_date"] or "", row["days_to_expiry"] if row["days_to_expiry"] is not None else "",
                row["expiry_status"], row["quantity"], row["unit_cost_eur"], row["inventory_value_eur"],
            ])
        return output
        try:
            self.get_serializer(suggestion).validate({})
        except Exception as exc:
            detail = getattr(exc, "detail", str(exc))
            return response.Response({"detail": detail}, status=status.HTTP_409_CONFLICT)
