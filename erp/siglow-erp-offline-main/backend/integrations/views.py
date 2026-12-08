from decimal import Decimal, InvalidOperation
import hashlib
import json
from uuid import uuid4

from django.db import transaction
from django.utils import timezone
from rest_framework import filters, pagination, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import BasePermission
from rest_framework.response import Response

from config.offline_policy import OFFLINE_NETWORK_MESSAGE, offline_mode_enabled
from core.models import AuditEvent
from accounts.permissions import ADMIN, PURCHASING, WAREHOUSE
from .jobs import prepare_outbound_job
from .mailbox_connector import (
    MailboxConnectorError, check_mailbox_connection, send_outbound_email, sync_mailbox,
)
from .models import (
    ConnectorConfig, EmailCampaign, EmailSuppression, EmailTemplate, EmailThread, ImportBatch, InboundEmail, IntegrationJob,
    FieldMappingProfile, ImportedTradeDocument, ImportedTradeDocumentLine,
    IntegrationReceipt, MailboxAccount, OutboundEmail, SourceRecord, SourceSnapshot, WmsOfflineUpload,
    PIWorkbenchRecord, PIWorkbenchRecordRevision,
)
from .serializers import (
    ConnectorConfigSerializer, EmailCampaignSerializer, EmailSuppressionSerializer, EmailTemplateSerializer, EmailThreadSerializer, ImportBatchListSerializer, ImportBatchSerializer,
    FieldMappingProfileSerializer, ImportedTradeDocumentSerializer,
    InboundEmailSerializer, IntegrationJobSerializer, IntegrationReceiptSerializer,
    MailboxAccountSerializer, OutboundEmailSerializer, SourceSnapshotSerializer,
)
from .services import (
    convert_batch,
    panda_customer_category_mapping_state,
    preview_panda_promotion,
    preview_archive_inbound,
    promote_archive_inbound,
    preview_source,
    promote_panda_snapshot,
    reconcile_source_snapshots,
    mark_integration_job_submitted,
    record_integration_receipt,
    save_panda_customer_category_mappings,
    stage_source,
    validate_workbook,
)


class WmsOfflineUploadSerializer(serializers.Serializer):
    uploadId = serializers.CharField(max_length=80)
    warehouseCode = serializers.CharField(max_length=40, allow_blank=True)
    sessionCode = serializers.CharField(max_length=120)
    deviceId = serializers.CharField(max_length=128)
    operatorName = serializers.CharField(max_length=120, required=False, allow_blank=True)
    uploadedAt = serializers.DateTimeField()
    items = serializers.ListField(child=serializers.DictField(), allow_empty=True, max_length=5000)

    def validate_items(self, items):
        for index, item in enumerate(items):
            if not isinstance(item.get("barcode"), str) or not item["barcode"].strip():
                raise serializers.ValidationError({index: "每条记录都必须包含条码。"})
            if "quantityMinor" not in item or "decimalScale" not in item:
                raise serializers.ValidationError({index: "数量必须使用 quantityMinor 和 decimalScale。"})
            if not isinstance(item["quantityMinor"], int) or item["quantityMinor"] < 0:
                raise serializers.ValidationError({index: "quantityMinor 必须是非负整数。"})
            if not isinstance(item["decimalScale"], int) or not 0 <= item["decimalScale"] <= 6:
                raise serializers.ValidationError({index: "decimalScale 必须在 0 到 6 之间。"})
        return items


class PIExternalIdentifierSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=["legacy_sku", "legacy_ean", "supplier_sku"])
    value = serializers.CharField(max_length=120, allow_blank=False, trim_whitespace=True)


class PIWorkbenchSyncSerializer(serializers.Serializer):
    entity = serializers.ChoiceField(choices=PIWorkbenchRecord.Entity.choices)
    sourceId = serializers.CharField(max_length=120)
    parentId = serializers.CharField(max_length=120, required=False, allow_blank=True)
    erpProductId = serializers.IntegerField(required=False, min_value=1)
    erpSupplierId = serializers.IntegerField(required=False, min_value=1)
    erpPurchaseOrderLineId = serializers.IntegerField(required=False, min_value=1)
    erpInboundShipmentId = serializers.IntegerField(required=False, min_value=1)
    erpInboundShipmentLineId = serializers.IntegerField(required=False, min_value=1)
    matchedPiLineIds = serializers.ListField(
        child=serializers.CharField(max_length=120), required=False, allow_empty=True
    )
    externalIdentifiers = PIExternalIdentifierSerializer(many=True, required=False, allow_empty=True)
    data = serializers.DictField()


class PISyncBatchSerializer(serializers.Serializer):
    records = PIWorkbenchSyncSerializer(many=True, allow_empty=False, max_length=1000)


class WmsEdgeSyncPermission(BasePermission):
    def has_permission(self, request, view):
        user = request.user
        return bool(
            user and user.is_authenticated and (
                user.is_superuser or user.groups.filter(name__in=[ADMIN, WAREHOUSE]).exists()
            )
        )


class PISyncPermission(BasePermission):
    def has_permission(self, request, view):
        user = request.user
        return bool(
            user and user.is_authenticated and (
                user.is_superuser or user.groups.filter(name__in=[ADMIN, PURCHASING]).exists()
            )
        )


@api_view(["POST"])
@permission_classes([PISyncPermission])
def ingest_pi_workbench_records(request):
    """Upsert PI workbench snapshots using explicit ERP IDs only."""
    from catalog.models import ExternalProductIdentifier, Product, Supplier
    from purchasing.models import InboundShipment, InboundShipmentLine, PurchaseOrderLine

    serializer = PISyncBatchSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    records = serializer.validated_data["records"]
    results = []
    with transaction.atomic():
        for item in records:
            entity = item["entity"]
            source_id = item["sourceId"].strip()
            if not source_id:
                raise serializers.ValidationError({"sourceId": "来源 ID 不能为空。"})
            identifier_fields = {
                PIWorkbenchRecord.Entity.PRODUCT: [("sku", "legacy_sku"), ("supplierProductNo", "supplier_sku")],
                PIWorkbenchRecord.Entity.DEMAND: [("sku", "legacy_sku"), ("supplierProductNo", "supplier_sku")],
                PIWorkbenchRecord.Entity.PI_LINE: [("sku", "legacy_sku"), ("supplierProductNo", "supplier_sku")],
                PIWorkbenchRecord.Entity.SEA_LINE: [("artNo", "legacy_sku"), ("barcode", "legacy_ean")],
            }.get(entity, [])
            source_identifiers = list({
                (kind, str(item["data"].get(field, "")).strip())
                for field, kind in identifier_fields
                if item["data"].get(field) not in (None, "")
            })
            product_code = str(item["data"].get("productCode", "")).strip()
            if entity in {PIWorkbenchRecord.Entity.PRODUCT, PIWorkbenchRecord.Entity.DEMAND,
                          PIWorkbenchRecord.Entity.PI_LINE} and product_code:
                declared = item.get("externalIdentifiers", [])
                product_code_kinds = {
                    entry["kind"] for entry in declared
                    if entry["value"].strip() == product_code and entry["kind"] in {"legacy_sku", "legacy_ean"}
                }
                if len(product_code_kinds) != 1:
                    raise serializers.ValidationError({source_id: "productCode 必须明确声明为 legacy_sku 或 legacy_ean。"})
                source_identifiers.append((next(iter(product_code_kinds)), product_code))
            if item.get("externalIdentifiers") is not None:
                declared_identifiers = sorted(
                    (entry["kind"], entry["value"].strip()) for entry in item["externalIdentifiers"]
                )
                source_identity_set = sorted(set(source_identifiers))
                if declared_identifiers != source_identity_set:
                    raise serializers.ValidationError({source_id: "externalIdentifiers 必须与 PI 来源记录中的 SKU/EAN 字段完全一致。"})
            allowed_fields = {
                PIWorkbenchRecord.Entity.PI_LINE: {"parentId", "erpProductId", "erpPurchaseOrderLineId"},
                PIWorkbenchRecord.Entity.SEA_LINE: {
                    "parentId", "erpProductId", "erpInboundShipmentLineId", "matchedPiLineIds",
                },
                PIWorkbenchRecord.Entity.PI: {"erpSupplierId"},
                PIWorkbenchRecord.Entity.SEA_SHIPMENT: {"erpInboundShipmentId"},
                PIWorkbenchRecord.Entity.DEMAND: {"erpProductId", "erpSupplierId"},
                PIWorkbenchRecord.Entity.PRODUCT: {"erpProductId", "erpSupplierId"},
            }[entity]
            unexpected = {
                field for field in (
                    "parentId", "erpProductId", "erpSupplierId", "erpPurchaseOrderLineId",
                    "erpInboundShipmentId", "erpInboundShipmentLineId", "matchedPiLineIds",
                ) if field in item and field not in allowed_fields
            }
            if unexpected:
                raise serializers.ValidationError({source_id: f"该类型不支持关联字段：{', '.join(sorted(unexpected))}。"})
            payload = {
                "data": item["data"],
                "parentId": item.get("parentId", ""),
                "erpProductId": item.get("erpProductId"),
                "erpSupplierId": item.get("erpSupplierId"),
                "erpPurchaseOrderLineId": item.get("erpPurchaseOrderLineId"),
                "erpInboundShipmentId": item.get("erpInboundShipmentId"),
                "erpInboundShipmentLineId": item.get("erpInboundShipmentLineId"),
                "matchedPiLineIds": item.get("matchedPiLineIds", []),
                "externalIdentifiers": [
                    {"kind": kind, "value": value} for kind, value in sorted(set(source_identifiers))
                ],
            }
            payload_hash = hashlib.sha256(
                json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            parent_id = item.get("parentId", "").strip()
            parent = None
            if parent_id:
                parent_records = PIWorkbenchRecord.objects.filter(source_id=parent_id)
                if expected_parent := {
                    PIWorkbenchRecord.Entity.PI_LINE: PIWorkbenchRecord.Entity.PI,
                    PIWorkbenchRecord.Entity.SEA_LINE: PIWorkbenchRecord.Entity.SEA_SHIPMENT,
                }.get(entity):
                    parent_records = parent_records.filter(entity=expected_parent)
                parent = parent_records.first()
                if parent is None:
                    raise serializers.ValidationError({source_id: "父记录必须先同步且来源 ID 必须精确匹配。"})
            expected_parent = {
                PIWorkbenchRecord.Entity.PI_LINE: PIWorkbenchRecord.Entity.PI,
                PIWorkbenchRecord.Entity.SEA_LINE: PIWorkbenchRecord.Entity.SEA_SHIPMENT,
            }.get(entity)
            if expected_parent and (parent is None or parent.entity != expected_parent):
                raise serializers.ValidationError({source_id: "明细必须关联正确类型的父单据。"})

            product_id = item.get("erpProductId")
            if entity in {PIWorkbenchRecord.Entity.PRODUCT, PIWorkbenchRecord.Entity.DEMAND,
                          PIWorkbenchRecord.Entity.PI_LINE, PIWorkbenchRecord.Entity.SEA_LINE} and not product_id:
                raise serializers.ValidationError({source_id: "明细必须提供已确认的 erpProductId；禁止按名称自动匹配。"})
            product = Product.objects.filter(pk=product_id).first() if product_id else None
            if product_id and product is None:
                raise serializers.ValidationError({source_id: "erpProductId 不存在。"})
            supplier_id = item.get("erpSupplierId")
            supplier = Supplier.objects.filter(pk=supplier_id).first() if supplier_id else None
            if supplier_id and supplier is None:
                raise serializers.ValidationError({source_id: "erpSupplierId 不存在。"})
            if entity == PIWorkbenchRecord.Entity.PI and supplier is None:
                raise serializers.ValidationError({source_id: "PI 单必须提供已确认的 erpSupplierId。"})

            if product:
                identifiers = payload["externalIdentifiers"]
                if not identifiers:
                    raise serializers.ValidationError({source_id: "商品关联必须提供至少一个已登记的外部 SKU/EAN 标识。"})
                effective_supplier = supplier or (parent.supplier if parent else None)
                seen_identifiers = set()
                for identifier in identifiers:
                    kind = identifier.get("kind")
                    value = str(identifier.get("value", "")).strip()
                    identity = (kind, value)
                    if not value or identity in seen_identifiers:
                        raise serializers.ValidationError({source_id: "外部商品标识为空或在来源记录中重复。"})
                    seen_identifiers.add(identity)
                    if kind == ExternalProductIdentifier.Kind.SUPPLIER_SKU:
                        if effective_supplier is None:
                            raise serializers.ValidationError({source_id: "供应商 SKU 必须同时提供明确的 ERP Supplier ID。"})
                        mapping = ExternalProductIdentifier.objects.filter(
                            kind=kind, value=value, supplier=effective_supplier, product=product
                        )
                    else:
                        mapping = ExternalProductIdentifier.objects.filter(
                            kind=kind, value=value, supplier__isnull=True, product=product
                        )
                    if not mapping.exists():
                        raise serializers.ValidationError({source_id: f"外部标识 {kind}:{value} 未精确映射到指定 ERP 商品/供应商。"})

            po_line = PurchaseOrderLine.objects.filter(pk=item.get("erpPurchaseOrderLineId")).first() if item.get("erpPurchaseOrderLineId") else None
            if item.get("erpPurchaseOrderLineId") and po_line is None:
                raise serializers.ValidationError({source_id: "erpPurchaseOrderLineId 不存在。"})
            if po_line and product and po_line.product_id != product.pk:
                raise serializers.ValidationError({source_id: "PI 明细商品与采购订单行商品 ID 不一致。"})
            if po_line and parent and parent.supplier_id and po_line.order.supplier_id != parent.supplier_id:
                raise serializers.ValidationError({source_id: "PI 供应商与采购订单行供应商 ID 不一致。"})
            inbound = InboundShipment.objects.filter(pk=item.get("erpInboundShipmentId")).first() if item.get("erpInboundShipmentId") else None
            if item.get("erpInboundShipmentId") and inbound is None:
                raise serializers.ValidationError({source_id: "erpInboundShipmentId 不存在。"})
            inbound_line = InboundShipmentLine.objects.filter(pk=item.get("erpInboundShipmentLineId")).first() if item.get("erpInboundShipmentLineId") else None
            if item.get("erpInboundShipmentLineId") and inbound_line is None:
                raise serializers.ValidationError({source_id: "erpInboundShipmentLineId 不存在。"})
            if inbound_line and (product and inbound_line.product_id != product.pk or inbound and inbound_line.shipment_id != inbound.pk):
                raise serializers.ValidationError({source_id: "海运明细、商品或 ERP 收货明细关联不一致。"})
            if inbound_line and parent and parent.inbound_shipment_id != inbound_line.shipment_id:
                raise serializers.ValidationError({source_id: "海运明细与父海运柜必须关联同一张 ERP 收货单。"})

            if entity == PIWorkbenchRecord.Entity.SEA_SHIPMENT:
                existing_shipment = PIWorkbenchRecord.objects.filter(
                    entity=entity, source_id=source_id
                ).first()
                if existing_shipment and existing_shipment.inbound_shipment_id != (inbound.pk if inbound else None):
                    linked_lines = PIWorkbenchRecord.objects.filter(
                        entity=PIWorkbenchRecord.Entity.SEA_LINE,
                        parent=existing_shipment,
                        inbound_shipment_line__isnull=False,
                    )
                    has_mismatched_lines = (
                        linked_lines.exists() if inbound is None else
                        linked_lines.exclude(inbound_shipment_line__shipment_id=inbound.pk).exists()
                    )
                    if has_mismatched_lines:
                        raise serializers.ValidationError({source_id: "柜头已关联收货明细；请先同步调整这些明细，再更改 ERP 收货单关联。"})

            record, created = PIWorkbenchRecord.objects.get_or_create(
                entity=entity, source_id=source_id,
                defaults={"parent": parent, "product": product, "supplier": supplier,
                          "purchase_order_line": po_line, "inbound_shipment": inbound,
                          "inbound_shipment_line": inbound_line, "source_payload": payload,
                          "payload_hash": payload_hash, "recorded_by": request.user},
            )
            if record.parent_id and parent and record.parent_id != parent.pk:
                raise serializers.ValidationError({source_id: "来源记录不能改挂到另一个父单据。"})
            changed = not created and record.payload_hash != payload_hash
            if changed:
                PIWorkbenchRecordRevision.objects.get_or_create(
                    record=record, payload_hash=record.payload_hash,
                    defaults={"source_payload": record.source_payload, "recorded_by": record.recorded_by},
                )
                record.parent = parent
                record.product = product
                record.supplier = supplier
                record.purchase_order_line = po_line
                record.inbound_shipment = inbound
                record.inbound_shipment_line = inbound_line
                record.source_payload = payload
                record.payload_hash = payload_hash
                record.recorded_by = request.user
                record.save()
            if entity == PIWorkbenchRecord.Entity.SEA_LINE and "matchedPiLineIds" in item:
                links = list(PIWorkbenchRecord.objects.filter(
                    entity=PIWorkbenchRecord.Entity.PI_LINE,
                    source_id__in=item["matchedPiLineIds"],
                ))
                if len(links) != len(set(item["matchedPiLineIds"])):
                    raise serializers.ValidationError({source_id: "matchedPiLineIds 含不存在或非 PI 明细的 ID。"})
                if product and any(line.product_id != product.pk for line in links):
                    raise serializers.ValidationError({source_id: "海运明细和关联 PI 明细商品 ID 不一致。"})
                record.matched_pi_lines.set(links)
            if created or changed:
                PIWorkbenchRecordRevision.objects.get_or_create(
                    record=record, payload_hash=payload_hash,
                    defaults={"source_payload": payload, "recorded_by": request.user},
                )
            results.append({"entity": entity, "sourceId": source_id, "erpRecordId": record.pk,
                            "created": created, "changed": changed})
    return Response({"results": results}, status=status.HTTP_200_OK)


@api_view(["POST"])
@permission_classes([WmsEdgeSyncPermission])
def ingest_wms_count_upload(request):
    """Store an idempotent WMS PDA upload as reviewable cloud evidence."""
    serializer = WmsOfflineUploadSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    values = serializer.validated_data
    payload = dict(request.data)
    upload_id = values["uploadId"]
    defaults = {
        "warehouse_code": values["warehouseCode"],
        "session_code": values["sessionCode"],
        "device_id": values["deviceId"],
        "operator_name": values.get("operatorName", ""),
        "uploaded_at": values["uploadedAt"],
        "payload": payload,
        "recorded_by": request.user,
    }
    record, created = WmsOfflineUpload.objects.get_or_create(
        source_upload_id=upload_id,
        defaults=defaults,
    )
    if not created:
        existing = record
        if existing.payload != payload:
            return Response({"detail": "同一上传编号对应了不同内容。"}, status=status.HTTP_409_CONFLICT)
        return Response({"uploadId": upload_id, "duplicate": True}, status=status.HTTP_200_OK)
    return Response({"id": record.pk, "uploadId": upload_id, "duplicate": False}, status=status.HTTP_201_CREATED)


class EmailCenterPagination(pagination.PageNumberPagination):
    """Email-centre endpoints may request larger pages for a unified queue."""
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 500


class ImportBatchViewSet(viewsets.ModelViewSet):
    queryset = ImportBatch.objects.prefetch_related("rows").order_by("-created_at")
    serializer_class = ImportBatchSerializer
    http_method_names = ["get", "post", "delete", "head", "options"]

    def get_queryset(self):
        queryset = ImportBatch.objects.order_by("-created_at")
        return queryset if self.action == "list" else queryset.prefetch_related("rows")

    def get_serializer_class(self):
        return ImportBatchListSerializer if self.action == "list" else ImportBatchSerializer

    def perform_create(self, serializer):
        batch = serializer.save(uploaded_by=self.request.user)
        validate_workbook(batch)

    @action(detail=True, methods=["post"])
    def convert(self, request, pk=None):
        try:
            orders = convert_batch(self.get_object(), request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"created_orders": [order.number for order in orders]})

    @action(detail=False, methods=["post"], url_path="source-preview")
    def source_preview(self, request):
        try:
            return Response(preview_source(request.data.get("source", "")))
        except (OSError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=["post"], url_path="source-stage")
    def source_stage(self, request):
        try:
            snapshot = stage_source(request.data.get("source", ""), request.user)
        except (OSError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(SourceSnapshotSerializer(snapshot).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="source-snapshots")
    def source_snapshots(self, request):
        snapshots = SourceSnapshot.objects.all()[:20]
        return Response(SourceSnapshotSerializer(snapshots, many=True).data)

    @action(detail=False, methods=["post"], url_path="source-reconcile")
    def source_reconcile(self, request):
        try:
            result = reconcile_source_snapshots(
                archive_snapshot_id=request.data.get("archive_snapshot_id"),
                panda_snapshot_id=request.data.get("panda_snapshot_id"),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)

    @action(detail=False, methods=["get", "post"], url_path="panda-category-mappings")
    def panda_category_mappings(self, request):
        try:
            snapshot_id = (
                request.query_params.get("snapshot_id")
                if request.method == "GET"
                else request.data.get("snapshot_id")
            )
            if request.method == "POST":
                result = save_panda_customer_category_mappings(
                    snapshot_id, request.data.get("mappings"), request.user
                )
            else:
                result = panda_customer_category_mapping_state(snapshot_id)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)

    @action(detail=False, methods=["get"], url_path="panda-promotion-preview")
    def panda_promotion_preview(self, request):
        try:
            result = preview_panda_promotion(request.query_params.get("snapshot_id"))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)

    @action(detail=False, methods=["post"], url_path="panda-promote")
    def panda_promote(self, request):
        try:
            result = promote_panda_snapshot(request.data.get("snapshot_id"), request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)

    @action(detail=False, methods=["get"], url_path="archive-inbound-preview")
    def archive_inbound_preview(self, request):
        try:
            result = preview_archive_inbound(request.query_params.get("snapshot_id"))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)

    @action(detail=False, methods=["post"], url_path="archive-inbound-promote")
    def archive_inbound_promote(self, request):
        try:
            result = promote_archive_inbound(request.data.get("snapshot_id"), request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result)


def _mapped_decimal(value):
    if value in (None, ""):
        return None
    try:
        return Decimal(str(value).replace(",", "."))
    except (InvalidOperation, TypeError, ValueError):
        return None


class FieldMappingProfileViewSet(viewsets.ModelViewSet):
    queryset = FieldMappingProfile.objects.select_related("created_by")
    serializer_class = FieldMappingProfileSerializer
    search_fields = ["name", "document_type"]

    def perform_create(self, serializer):
        profile = serializer.save(created_by=self.request.user)
        if profile.is_default:
            FieldMappingProfile.objects.filter(document_type=profile.document_type).exclude(pk=profile.pk).update(is_default=False)

    def perform_update(self, serializer):
        profile = serializer.save()
        if profile.is_default:
            FieldMappingProfile.objects.filter(document_type=profile.document_type).exclude(pk=profile.pk).update(is_default=False)

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def apply(self, request, pk=None):
        profile = self.get_object()
        snapshot = SourceSnapshot.objects.select_for_update().get(pk=request.data.get("snapshot_id"))
        record_type = "commercial_invoice_line" if profile.document_type == "CI" else "packing_list_line"
        records = list(snapshot.records.select_for_update().filter(record_type=record_type))
        valid = invalid = 0
        for record in records:
            normalized = dict(record.normalized_data or {})
            for canonical, source_column in profile.mappings.items():
                normalized[canonical] = (record.raw_data or {}).get(source_column, normalized.get(canonical))
            errors = [f"缺少必填字段：{field}" for field in profile.required_fields if normalized.get(field) in (None, "")]
            record.normalized_data = normalized
            record.errors = errors
            record.match_status = SourceRecord.MatchStatus.ERROR if errors else record.match_status
            record.save(update_fields=["normalized_data", "errors", "match_status"])
            if errors:
                invalid += 1
            else:
                valid += 1
        return Response({"snapshot_id": snapshot.pk, "profile_id": profile.pk, "total": len(records), "valid": valid, "invalid": invalid})

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def promote(self, request, pk=None):
        profile = self.get_object()
        snapshot = SourceSnapshot.objects.select_for_update().get(pk=request.data.get("snapshot_id"))
        record_type = "commercial_invoice_line" if profile.document_type == "CI" else "packing_list_line"
        records = list(snapshot.records.select_for_update().filter(record_type=record_type).order_by("source_sheet", "row_number"))
        documents = {}
        created_lines = exceptions = 0
        for record in records:
            data = record.normalized_data or {}
            reference = str(data.get("commercial_invoice") or data.get("packing_list") or data.get("container_number") or data.get("workbook") or f"{profile.document_type}-{snapshot.pk}")[:160]
            workbook = str(data.get("workbook") or record.source_sheet or "")[:255]
            key = (reference, workbook)
            if key not in documents:
                documents[key], _ = ImportedTradeDocument.objects.get_or_create(
                    snapshot=snapshot, document_type=profile.document_type, reference=reference,
                    defaults={"source_workbook": workbook, "created_by": request.user},
                )
            product = None
            if record.matched_model == "catalog.Product" and record.matched_object_id:
                from catalog.models import Product
                product = Product.objects.filter(pk=record.matched_object_id).first()
            quantity = _mapped_decimal(data.get("quantity"))
            errors = list(record.errors or [])
            if not product:
                errors.append("商品未匹配")
            if quantity is None or quantity <= 0:
                errors.append("数量无效")
            ImportedTradeDocumentLine.objects.update_or_create(
                source_record=record,
                defaults={
                    "document": documents[key], "product": product,
                    "sku": str(data.get("art_no") or data.get("sku") or "")[:80],
                    "description": str(data.get("description") or "")[:255],
                    "quantity": quantity, "unit_price": _mapped_decimal(data.get("unit_price")),
                    "carton_count": _mapped_decimal(data.get("carton_count")),
                    "mapped_data": data, "errors": errors,
                },
            )
            created_lines += 1
            exceptions += bool(errors)
        for document in documents.values():
            error_count = sum(1 for line in document.lines.all() if line.errors)
            document.error_count = error_count
            document.status = ImportedTradeDocument.Status.EXCEPTION if error_count else ImportedTradeDocument.Status.POSTED
            document.save(update_fields=["error_count", "status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="integrations.trade_documents.promoted", entity_type="SourceSnapshot",
            entity_id=str(snapshot.pk), after={"profile": profile.pk, "documents": len(documents), "lines": created_lines, "exceptions": exceptions},
        )
        return Response({"documents": len(documents), "lines": created_lines, "exceptions": exceptions})


class ImportedTradeDocumentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = ImportedTradeDocument.objects.select_related("snapshot", "created_by").prefetch_related("lines__product")
    serializer_class = ImportedTradeDocumentSerializer
    search_fields = ["reference", "source_workbook"]

class ConnectorConfigViewSet(viewsets.ModelViewSet):
    queryset = ConnectorConfig.objects.all().order_by("connector")
    serializer_class = ConnectorConfigSerializer

    @action(detail=True, methods=["post"])
    def check(self, request, pk=None):
        config = self.get_object()
        config.last_checked_at = timezone.now()
        if config.mode == ConnectorConfig.Mode.LIVE and config.active and config.endpoint:
            config.last_check_status = "not_verified"
            config.last_check_message = "在线配置已保存，但未在未授权情况下发送外部探测请求。"
        elif config.mode == ConnectorConfig.Mode.MANUAL:
            config.last_check_status = "manual"
            config.last_check_message = "当前使用文件导出和人工回执登记流程。"
        else:
            config.last_check_status = "not_configured"
            config.last_check_message = "接口尚未配置。"
        config.save(update_fields=["last_checked_at", "last_check_status", "last_check_message", "updated_at"])
        return Response(self.get_serializer(config).data)


class IntegrationJobViewSet(viewsets.ModelViewSet):
    queryset = IntegrationJob.objects.select_related("created_by").prefetch_related("receipts")
    serializer_class = IntegrationJobSerializer
    search_fields = ["number", "connector", "operation", "entity_type", "entity_id"]
    ordering_fields = ["created_at", "status", "connector", "attempt_count"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @action(detail=True, methods=["post"], url_path="mark-ready")
    def mark_ready(self, request, pk=None):
        job = self.get_object()
        if job.status not in [IntegrationJob.Status.DRAFT, IntegrationJob.Status.FAILED]:
            return Response({"detail": "只有待准备或失败任务可以重新准备。"}, status=status.HTTP_409_CONFLICT)
        job.status = IntegrationJob.Status.READY
        job.last_error = ""
        job.save(update_fields=["status", "last_error", "updated_at"])
        return Response(self.get_serializer(job).data)

    @action(detail=True, methods=["post"], url_path="record-manual-send")
    def record_manual_send(self, request, pk=None):
        job = self.get_object()
        if job.status != IntegrationJob.Status.READY:
            return Response({"detail": "只有待发送任务可以登记人工发送。"}, status=status.HTTP_409_CONFLICT)
        config = ConnectorConfig.objects.filter(connector=job.connector).first()
        if config and config.mode == ConnectorConfig.Mode.LIVE:
            return Response({"detail": "在线接口任务不能通过人工发送入口伪造成功。"}, status=status.HTTP_409_CONFLICT)
        reference = str(request.data.get("manual_reference", "")).strip()
        if not reference:
            return Response({"detail": "请填写人工发送参考号。"}, status=status.HTTP_400_BAD_REQUEST)
        try:
            job = mark_integration_job_submitted(
                job=job,
                user=request.user,
                external_reference=reference,
                response_payload={"submission_channel": "manual"},
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return Response(self.get_serializer(job).data)

    @action(detail=True, methods=["post"], url_path="record-receipt")
    def record_receipt(self, request, pk=None):
        job = self.get_object()
        config = ConnectorConfig.objects.filter(connector=job.connector).first()
        evidence_file = request.FILES.get("file")
        is_live = bool(config and config.mode == ConnectorConfig.Mode.LIVE)
        if is_live and not evidence_file:
            return Response(
                {"detail": "在线接口的人工核验必须上传真实回执证据；无证据回执只能由连接器工作进程写入。"},
                status=status.HTTP_409_CONFLICT,
            )
        receipt_data = request.data.copy()
        receipt_data["job"] = job.pk
        serializer = IntegrationReceiptSerializer(data=receipt_data)
        serializer.is_valid(raise_exception=True)
        values = dict(serializer.validated_data)
        values.pop("job", None)
        if is_live:
            values["payload"] = {
                **(values.get("payload") or {}),
                "receipt_source": "manual_evidence",
                "verified_by": request.user.username,
            }
        try:
            receipt = record_integration_receipt(job=job, user=request.user, **values)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return Response(IntegrationReceiptSerializer(receipt).data, status=status.HTTP_201_CREATED)


class IntegrationReceiptViewSet(viewsets.ReadOnlyModelViewSet):
    """Expose connector receipts as immutable evidence.

    Receipt rows are created by trusted connector workers or controlled import
    services.  Accepting arbitrary API POSTs here allowed a normal ERP user to
    mark SDI, email, and statement delivery jobs as successful without any
    external evidence.
    """
    queryset = IntegrationReceipt.objects.select_related("job", "recorded_by")
    serializer_class = IntegrationReceiptSerializer


class EmailTemplateViewSet(viewsets.ModelViewSet):
    queryset = EmailTemplate.objects.all()
    serializer_class = EmailTemplateSerializer
    pagination_class = EmailCenterPagination
    search_fields = ["code", "name", "entity_type", "subject_template"]


class MailboxAccountViewSet(viewsets.ModelViewSet):
    queryset = MailboxAccount.objects.all()
    serializer_class = MailboxAccountSerializer
    pagination_class = EmailCenterPagination
    search_fields = ["code", "name", "email_address", "provider"]

    @action(detail=True, methods=["post"])
    def check(self, request, pk=None):
        if offline_mode_enabled():
            return Response({"detail": OFFLINE_NETWORK_MESSAGE}, status=status.HTTP_409_CONFLICT)
        mailbox = self.get_object()
        if mailbox.mode != MailboxAccount.Mode.LIVE or not mailbox.active:
            mailbox.sync_status = MailboxAccount.SyncStatus.NOT_CONFIGURED
            mailbox.last_sync_message = "邮箱尚未启用在线同步；收件箱不会生成模拟邮件。"
            mailbox.save(update_fields=["sync_status", "last_sync_message", "updated_at"])
            return Response(self.get_serializer(mailbox).data, status=status.HTTP_409_CONFLICT)
        mailbox.last_sync_attempt_at = timezone.now()
        try:
            result = check_mailbox_connection(mailbox)
        except MailboxConnectorError as exc:
            mailbox.sync_status = MailboxAccount.SyncStatus.FAILED
            mailbox.last_sync_message = str(exc)[:255]
            mailbox.save(update_fields=["sync_status", "last_sync_attempt_at", "last_sync_message", "updated_at"])
            return Response({"detail": str(exc), "mailbox": self.get_serializer(mailbox).data}, status=status.HTTP_502_BAD_GATEWAY)
        mailbox.sync_status = MailboxAccount.SyncStatus.READY
        mailbox.last_sync_message = "IMAP 与 SMTP 认证通过；未读取或发送邮件。"
        mailbox.save(update_fields=["sync_status", "last_sync_attempt_at", "last_sync_message", "updated_at"])
        return Response({"connection": result, "mailbox": self.get_serializer(mailbox).data})

    @action(detail=True, methods=["post"])
    def sync(self, request, pk=None):
        if offline_mode_enabled():
            return Response({"detail": OFFLINE_NETWORK_MESSAGE}, status=status.HTTP_409_CONFLICT)
        mailbox = self.get_object()
        if mailbox.mode != MailboxAccount.Mode.LIVE or not mailbox.active:
            return Response({"detail": "邮箱尚未启用在线同步；没有创建任何模拟来信。"}, status=status.HTTP_409_CONFLICT)
        try:
            result = sync_mailbox(mailbox, limit=min(int(request.data.get("limit", 100)), 500))
        except (MailboxConnectorError, ValueError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)
        AuditEvent.objects.create(
            actor=request.user, action="mailbox.synced", entity_type="mailbox_account",
            entity_id=str(mailbox.pk), after=result,
        )
        return Response({"detail": mailbox.last_sync_message, **result})


class EmailThreadViewSet(viewsets.ModelViewSet):
    queryset = EmailThread.objects.select_related("assigned_to").prefetch_related("inbound_emails", "outbound_emails")
    serializer_class = EmailThreadSerializer
    pagination_class = EmailCenterPagination
    search_fields = ["subject", "document_number", "customer_name", "entity_type", "entity_id"]
    ordering_fields = ["last_message_at", "unread_count", "created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        status_value = self.request.query_params.get("status")
        if status_value:
            queryset = queryset.filter(status=status_value)
        return queryset

    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        thread = self.get_object()
        thread.status = EmailThread.Status.CLOSED
        thread.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(thread).data)

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        thread = self.get_object()
        thread.status = EmailThread.Status.OPEN
        thread.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(thread).data)

    @action(detail=True, methods=["post"])
    def assign(self, request, pk=None):
        thread = self.get_object()
        assignee = request.data.get("assigned_to")
        thread.assigned_to_id = assignee or None
        thread.save(update_fields=["assigned_to", "updated_at"])
        return Response(self.get_serializer(thread).data)

    @action(detail=True, methods=["post"], url_path="link-business")
    def link_business(self, request, pk=None):
        thread = self.get_object()
        thread.entity_type = str(request.data.get("entity_type", "")).strip()
        thread.entity_id = str(request.data.get("entity_id", "")).strip()
        thread.document_number = str(request.data.get("document_number", "")).strip()
        thread.customer_name = str(request.data.get("customer_name", "")).strip()
        thread.save(update_fields=["entity_type", "entity_id", "document_number", "customer_name", "updated_at"])
        return Response(self.get_serializer(thread).data)


class InboundEmailViewSet(viewsets.ModelViewSet):
    queryset = InboundEmail.objects.select_related("mailbox", "thread", "thread__assigned_to", "created_by")
    serializer_class = InboundEmailSerializer
    pagination_class = EmailCenterPagination
    search_fields = ["number", "from_email", "from_name", "subject", "body_text", "thread__document_number", "thread__customer_name"]
    ordering_fields = ["received_at", "created_at", "starred"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("archived") in {"1", "true"}:
            queryset = queryset.filter(archived=True)
        else:
            queryset = queryset.filter(archived=False)
        if self.request.query_params.get("unread") in {"1", "true"}:
            queryset = queryset.filter(read_at__isnull=True)
        if self.request.query_params.get("starred") in {"1", "true"}:
            queryset = queryset.filter(starred=True)
        thread = self.request.query_params.get("thread")
        if thread:
            queryset = queryset.filter(thread_id=thread)
        return queryset

    def perform_create(self, serializer):
        subject = str(serializer.validated_data.get("subject", "")).strip() or "（无主题）"
        sender = str(serializer.validated_data.get("from_email", "")).strip().lower()
        thread = EmailThread.objects.filter(subject=subject, participants=[sender], status=EmailThread.Status.OPEN).first()
        if not thread:
            thread = EmailThread.objects.create(subject=subject, participants=[sender], unread_count=0)
        message = serializer.save(thread=thread, source=InboundEmail.Source.MANUAL, created_by=self.request.user)
        thread.unread_count = thread.inbound_emails.filter(read_at__isnull=True, archived=False).count()
        thread.last_message_at = message.received_at
        thread.save(update_fields=["unread_count", "last_message_at", "updated_at"])
        AuditEvent.objects.create(
            actor=self.request.user, action="email.inbound.captured", entity_type="email_thread",
            entity_id=str(thread.id), after={"email": message.number, "from": message.from_email, "source": "manual"},
        )

    def _set_read(self, email, read):
        email.read_at = timezone.now() if read else None
        email.save(update_fields=["read_at", "updated_at"])
        thread = email.thread
        thread.unread_count = thread.inbound_emails.filter(read_at__isnull=True, archived=False).count()
        thread.save(update_fields=["unread_count", "updated_at"])

    @action(detail=True, methods=["post"], url_path="mark-read")
    def mark_read(self, request, pk=None):
        email = self.get_object()
        self._set_read(email, True)
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"], url_path="mark-unread")
    def mark_unread(self, request, pk=None):
        email = self.get_object()
        self._set_read(email, False)
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"], url_path="toggle-star")
    def toggle_star(self, request, pk=None):
        email = self.get_object()
        email.starred = not email.starred
        email.save(update_fields=["starred", "updated_at"])
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"])
    def archive(self, request, pk=None):
        email = self.get_object()
        email.archived = True
        email.save(update_fields=["archived", "updated_at"])
        self._set_read(email, True)
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        email = self.get_object()
        email.archived = False
        email.save(update_fields=["archived", "updated_at"])
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"], url_path="create-reply-draft")
    def create_reply_draft(self, request, pk=None):
        inbound = self.get_object()
        body = str(request.data.get("body", "")).strip()
        if not body:
            return Response({"detail": "回复正文不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        outbound = OutboundEmail.objects.create(
            entity_type=inbound.thread.entity_type or "email_thread", entity_id=inbound.thread.entity_id or str(inbound.thread_id),
            document_number=inbound.thread.document_number, recipient_email=inbound.from_email,
            language=str(request.data.get("language", "zh")), subject=str(request.data.get("subject", f"Re: {inbound.subject}")),
            body=body, attachments=request.data.get("attachments", []), context_snapshot={"inbound_email": inbound.number},
            thread=inbound.thread, in_reply_to=inbound, created_by=request.user,
        )
        return Response(OutboundEmailSerializer(outbound, context={"request": request}).data, status=status.HTTP_201_CREATED)


class EmailSuppressionViewSet(viewsets.ModelViewSet):
    queryset = EmailSuppression.objects.select_related("created_by").all()
    serializer_class = EmailSuppressionSerializer
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ["email", "source", "note"]
    ordering_fields = ["email", "reason", "created_at"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class EmailCampaignViewSet(viewsets.ModelViewSet):
    queryset = EmailCampaign.objects.select_related("mailbox", "created_by").prefetch_related("emails")
    serializer_class = EmailCampaignSerializer
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ["batch_key", "name", "subject_template"]
    ordering_fields = ["created_at", "scheduled_at", "recipient_count", "status"]
    http_method_names = ["get", "post", "patch", "head", "options"]

    def create(self, request, *args, **kwargs):
        return Response({"detail": "邮件批次只能通过一对一群发流程创建。"}, status=status.HTTP_405_METHOD_NOT_ALLOWED)

    @action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        campaign = self.get_object()
        if campaign.status not in {EmailCampaign.Status.READY, EmailCampaign.Status.IN_PROGRESS}:
            return Response({"detail": "只有待发送或发送中的批次可以暂停。"}, status=status.HTTP_409_CONFLICT)
        campaign.status = EmailCampaign.Status.PAUSED
        campaign.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="email.campaign.paused", entity_type="email_campaign",
            entity_id=campaign.batch_key,
        )
        return Response(self.get_serializer(campaign).data)

    @action(detail=True, methods=["post"])
    def resume(self, request, pk=None):
        campaign = self.get_object()
        if campaign.status != EmailCampaign.Status.PAUSED:
            return Response({"detail": "只有已暂停批次可以恢复。"}, status=status.HTTP_409_CONFLICT)
        campaign.status = EmailCampaign.Status.READY
        campaign.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(campaign).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        campaign = self.get_object()
        if campaign.status in {EmailCampaign.Status.COMPLETED, EmailCampaign.Status.CANCELLED}:
            return Response({"detail": "该批次已经结束。"}, status=status.HTTP_409_CONFLICT)
        with transaction.atomic():
            campaign.emails.filter(status__in=[OutboundEmail.Status.DRAFT, OutboundEmail.Status.READY]).update(
                status=OutboundEmail.Status.CANCELLED, updated_at=timezone.now()
            )
            campaign.status = EmailCampaign.Status.CANCELLED
            campaign.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="email.campaign.cancelled", entity_type="email_campaign",
            entity_id=campaign.batch_key,
        )
        return Response(self.get_serializer(campaign).data)


class OutboundEmailViewSet(viewsets.ModelViewSet):
    queryset = OutboundEmail.objects.select_related("template", "integration_job", "created_by", "mailbox")
    serializer_class = OutboundEmailSerializer
    pagination_class = EmailCenterPagination
    search_fields = ["number", "document_number", "recipient_email", "subject", "entity_type", "entity_id"]
    ordering_fields = ["created_at", "status", "sent_at", "document_number"]

    def get_queryset(self):
        queryset = super().get_queryset()
        for field in ("entity_type", "entity_id", "status"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        return queryset

    def perform_create(self, serializer):
        email = serializer.save(created_by=self.request.user)
        AuditEvent.objects.create(
            actor=self.request.user, action="email.draft.created", entity_type=email.entity_type,
            entity_id=email.entity_id, after={"email": email.number, "recipient": email.recipient_email},
        )

    def perform_update(self, serializer):
        if serializer.instance.status not in [OutboundEmail.Status.DRAFT, OutboundEmail.Status.FAILED]:
            raise serializers.ValidationError("只有草稿或失败邮件可以编辑。")
        serializer.save()

    @action(detail=False, methods=["post"], url_path="bulk-create")
    def bulk_create(self, request):
        """Create one auditable outbound record per recipient without external sending."""
        recipients = request.data.get("recipients", [])
        if not isinstance(recipients, list):
            return Response({"detail": "收件人必须是数组。"}, status=status.HTTP_400_BAD_REQUEST)
        if not recipients:
            return Response({"detail": "请至少选择一位收件人。"}, status=status.HTTP_400_BAD_REQUEST)
        if len(recipients) > 100:
            return Response({"detail": "单批最多允许 100 位收件人。"}, status=status.HTTP_400_BAD_REQUEST)

        normalized = []
        seen = set()
        duplicate_count = 0
        email_validator = serializers.EmailField()
        for index, item in enumerate(recipients):
            if not isinstance(item, dict):
                return Response({"detail": f"第 {index + 1} 位收件人格式错误。"}, status=status.HTTP_400_BAD_REQUEST)
            try:
                address = email_validator.run_validation(str(item.get("email", "")).strip()).lower()
            except serializers.ValidationError:
                return Response({"detail": f"第 {index + 1} 位收件人邮箱格式无效。"}, status=status.HTTP_400_BAD_REQUEST)
            if address in seen:
                duplicate_count += 1
                continue
            seen.add(address)
            normalized.append({
                "email": address,
                "name": str(item.get("name", "")).strip()[:200],
                "code": str(item.get("code", "")).strip()[:80],
                "source": str(item.get("source", "manual")).strip()[:30] or "manual",
                "source_id": item.get("source_id"),
            })
        if not normalized:
            return Response({"detail": "去重后没有可用收件人。"}, status=status.HTTP_400_BAD_REQUEST)

        suppressed_addresses = set(
            EmailSuppression.objects.filter(
                active=True, email__in=[item["email"] for item in normalized]
            ).values_list("email", flat=True)
        )
        suppressed_count = len(suppressed_addresses)
        normalized = [item for item in normalized if item["email"] not in suppressed_addresses]
        if not normalized:
            return Response(
                {"detail": "所有收件人均在退订或禁止发送名单中。", "suppressed_count": suppressed_count},
                status=status.HTTP_400_BAD_REQUEST,
            )

        subject_template = str(request.data.get("subject", "")).strip()
        body_template = str(request.data.get("body", "")).strip()
        body_html_template = str(request.data.get("body_html", "")).strip()
        if not subject_template or not body_template:
            return Response({"detail": "主题和正文不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        prepare = bool(request.data.get("prepare", False))
        batch_key = f"BULK-{timezone.localtime():%Y%m%d}-{uuid4().hex[:8].upper()}"
        common_snapshot = request.data.get("context_snapshot", {})
        if not isinstance(common_snapshot, dict):
            return Response({"detail": "上下文快照格式错误。"}, status=status.HTTP_400_BAD_REQUEST)

        scheduled_at = request.data.get("scheduled_at") or None
        send_rate = max(1, min(int(request.data.get("send_rate_per_minute") or 20), 120))
        created = []
        with transaction.atomic():
            campaign = EmailCampaign.objects.create(
                batch_key=batch_key,
                name=str(request.data.get("campaign_name", "")).strip()[:200] or batch_key,
                status=EmailCampaign.Status.READY if prepare else EmailCampaign.Status.DRAFT,
                mailbox_id=request.data.get("mailbox") or None,
                language=request.data.get("language", "zh"),
                subject_template=subject_template,
                body_template=body_template,
                body_html_template=body_html_template,
                recipient_count=len(normalized),
                duplicate_count=duplicate_count,
                suppressed_count=suppressed_count,
                scheduled_at=scheduled_at,
                send_rate_per_minute=send_rate,
                created_by=request.user,
            )
            for recipient in normalized:
                variables = {
                    "{{customer_name}}": recipient["name"],
                    "{{recipient_email}}": recipient["email"],
                    "{{recipient_code}}": recipient["code"],
                }
                subject = subject_template
                body = body_template
                body_html = body_html_template
                for marker, value in variables.items():
                    subject = subject.replace(marker, value)
                    body = body.replace(marker, value)
                    body_html = body_html.replace(marker, value)
                payload = {
                    "entity_type": request.data.get("entity_type", "manual"),
                    "entity_id": str(request.data.get("entity_id", "manual")),
                    "document_number": request.data.get("document_number", ""),
                    "recipient_email": recipient["email"],
                    "cc": request.data.get("cc", []),
                    "bcc": request.data.get("bcc", []),
                    "language": request.data.get("language", "zh"),
                    "subject": subject,
                    "body": body,
                    "body_html": body_html,
                    "attachments": request.data.get("attachments", []),
                    "mailbox": request.data.get("mailbox"),
                    "template": request.data.get("template"),
                    "thread": request.data.get("thread"),
                    "in_reply_to": request.data.get("in_reply_to"),
                    "campaign": campaign.id,
                    "priority": request.data.get("priority", "normal"),
                    "scheduled_at": scheduled_at,
                    "context_snapshot": {
                        **common_snapshot,
                        "customer_name": recipient["name"],
                        "recipient_code": recipient["code"],
                        "recipient_source": recipient["source"],
                        "recipient_source_id": recipient["source_id"],
                        "bulk_batch_key": batch_key,
                        "bulk_recipient_count": len(normalized),
                    },
                }
                serializer = self.get_serializer(data=payload)
                serializer.is_valid(raise_exception=True)
                email = serializer.save(created_by=request.user)
                if prepare:
                    job = prepare_outbound_job(
                        connector="email", operation=f"send_{email.entity_type}", entity=email,
                        user=request.user, payload={
                            "email_number": email.number, "entity_type": email.entity_type,
                            "entity_id": email.entity_id, "document_number": email.document_number,
                            "recipient": email.recipient_email, "cc": email.cc, "bcc": email.bcc,
                            "language": email.language, "subject": email.subject,
                            "attachments": email.attachments, "bulk_batch_key": batch_key,
                        },
                    )
                    job.status = IntegrationJob.Status.READY
                    job.save(update_fields=["status", "updated_at"])
                    email.integration_job = job
                    email.status = OutboundEmail.Status.READY
                    email.save(update_fields=["integration_job", "status", "updated_at"])
                created.append(email)
            AuditEvent.objects.create(
                actor=request.user, action="email.bulk.created", entity_type="email_batch",
                entity_id=batch_key, after={
                    "batch_key": batch_key, "recipient_count": len(created), "prepared": prepare,
                    "duplicate_count": duplicate_count, "suppressed_count": suppressed_count,
                },
            )
        return Response({
            "batch_key": batch_key,
            "campaign": EmailCampaignSerializer(campaign).data,
            "created_count": len(created),
            "prepared_count": len(created) if prepare else 0,
            "duplicate_count": duplicate_count,
            "suppressed_count": suppressed_count,
            "items": self.get_serializer(created, many=True).data,
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="mark-ready")
    def mark_ready(self, request, pk=None):
        email = self.get_object()
        if email.status not in [OutboundEmail.Status.DRAFT, OutboundEmail.Status.FAILED]:
            return Response({"detail": "只有草稿或失败邮件可以准备发送。"}, status=status.HTTP_409_CONFLICT)
        if EmailSuppression.objects.filter(active=True, email=email.recipient_email.lower()).exists():
            return Response({"detail": "该收件人已退订或被禁止发送。"}, status=status.HTTP_409_CONFLICT)
        if not email.recipient_email or not email.subject.strip() or not email.body.strip():
            return Response({"detail": "收件人、主题和正文不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        job = email.integration_job or prepare_outbound_job(
            connector="email", operation=f"send_{email.entity_type}", entity=email, user=request.user,
            payload={
                "email_number": email.number, "entity_type": email.entity_type, "entity_id": email.entity_id,
                "document_number": email.document_number, "recipient": email.recipient_email,
                "cc": email.cc, "bcc": email.bcc, "language": email.language,
                "subject": email.subject, "attachments": email.attachments,
            },
        )
        job.status = IntegrationJob.Status.READY
        job.last_error = ""
        job.save(update_fields=["status", "last_error", "updated_at"])
        email.integration_job = job
        email.status = OutboundEmail.Status.READY
        email.save(update_fields=["integration_job", "status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="email.ready", entity_type=email.entity_type,
            entity_id=email.entity_id, after={"email": email.number, "job": job.number},
        )
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"], url_path="record-manual-send")
    def record_manual_send(self, request, pk=None):
        email = self.get_object()
        if email.status != OutboundEmail.Status.READY or not email.integration_job:
            return Response({"detail": "只有待发送邮件可以登记人工发送。"}, status=status.HTTP_409_CONFLICT)
        config = ConnectorConfig.objects.filter(connector="email").first()
        if config and config.mode == ConnectorConfig.Mode.LIVE:
            return Response({"detail": "在线邮件不能通过人工入口登记发送。"}, status=status.HTTP_409_CONFLICT)
        reference = str(request.data.get("manual_reference", "")).strip()
        if not reference:
            return Response({"detail": "请填写人工发送参考号。"}, status=status.HTTP_400_BAD_REQUEST)
        job = email.integration_job
        job.status = IntegrationJob.Status.WAITING_RECEIPT
        job.attempt_count += 1
        job.last_attempt_at = timezone.now()
        job.response_payload = {"manual_reference": reference, "recorded_by": request.user.username}
        job.save(update_fields=["status", "attempt_count", "last_attempt_at", "response_payload", "updated_at"])
        email.status = OutboundEmail.Status.WAITING_RECEIPT
        email.sent_at = timezone.now()
        email.save(update_fields=["status", "sent_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="email.manual_send.recorded", entity_type=email.entity_type,
            entity_id=email.entity_id, after={"email": email.number, "reference": reference},
        )
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"], url_path="send-online")
    def send_online(self, request, pk=None):
        if offline_mode_enabled():
            return Response({"detail": OFFLINE_NETWORK_MESSAGE}, status=status.HTTP_409_CONFLICT)
        email = self.get_object()
        if EmailSuppression.objects.filter(active=True, email=email.recipient_email.lower()).exists():
            return Response({"detail": "该收件人已退订或被禁止发送。"}, status=status.HTTP_409_CONFLICT)
        if email.status != OutboundEmail.Status.READY or not email.integration_job:
            return Response({"detail": "只有待发送邮件可以执行在线发送。"}, status=status.HTTP_409_CONFLICT)
        try:
            send_outbound_email(email, actor=request.user)
        except MailboxConnectorError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)
        # SMTP acceptance is submission evidence, not proof that the recipient
        # received the message. Keep the business workflow open for a receipt.
        email.refresh_from_db()
        email.status = OutboundEmail.Status.WAITING_RECEIPT
        email.save(update_fields=["status", "updated_at"])
        if email.integration_job:
            email.integration_job.status = IntegrationJob.Status.WAITING_RECEIPT
            email.integration_job.response_payload = {
                **(email.integration_job.response_payload or {}),
                "submission": "accepted_by_smtp",
            }
            email.integration_job.save(update_fields=["status", "response_payload", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="email.smtp.awaiting_receipt", entity_type=email.entity_type,
            entity_id=email.entity_id, after={"email": email.number, "status": email.status},
        )
        return Response(self.get_serializer(email).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        email = self.get_object()
        if email.status in [OutboundEmail.Status.SUCCEEDED, OutboundEmail.Status.CANCELLED]:
            return Response({"detail": "已送达或已取消邮件不能再次取消。"}, status=status.HTTP_409_CONFLICT)
        email.status = OutboundEmail.Status.CANCELLED
        email.save(update_fields=["status", "updated_at"])
        if email.integration_job and email.integration_job.status not in [IntegrationJob.Status.SUCCEEDED, IntegrationJob.Status.CANCELLED]:
            email.integration_job.status = IntegrationJob.Status.CANCELLED
            email.integration_job.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(email).data)
