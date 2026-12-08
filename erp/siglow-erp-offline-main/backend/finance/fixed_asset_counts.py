from django.db import transaction
from django.utils import timezone
from rest_framework import decorators, response, status, viewsets

from core.models import AuditEvent

from .models import FixedAsset, FixedAssetCount, FixedAssetCountLine, FixedAssetEvent
from .serializers import FixedAssetCountSerializer


class FixedAssetCountViewSet(viewsets.ModelViewSet):
    queryset = FixedAssetCount.objects.select_related("created_by", "reviewed_by").prefetch_related("lines__asset")
    serializer_class = FixedAssetCountSerializer
    http_method_names = ["get", "post", "head", "options"]
    search_fields = ["number", "department", "location", "notes"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def start(self, request, pk=None):
        count = FixedAssetCount.objects.select_for_update().get(pk=self.get_object().pk)
        if count.status != FixedAssetCount.Status.DRAFT:
            return response.Response({"detail": "只有草稿盘点任务可以开始。"}, status=status.HTTP_409_CONFLICT)
        assets = FixedAsset.objects.filter(approval_status=FixedAsset.ApprovalStatus.APPROVED).exclude(
            status=FixedAsset.Status.DISPOSED
        )
        if count.department:
            assets = assets.filter(department=count.department)
        if count.location:
            assets = assets.filter(location=count.location)
        lines = [
            FixedAssetCountLine(
                count=count, asset=asset, expected_department=asset.department,
                expected_location=asset.location, expected_custodian=asset.custodian,
                expected_status=asset.status,
            )
            for asset in assets
        ]
        if not lines:
            return response.Response({"detail": "当前范围没有可盘点的已审核资产。"}, status=status.HTTP_409_CONFLICT)
        FixedAssetCountLine.objects.bulk_create(lines)
        count.status = FixedAssetCount.Status.IN_PROGRESS
        count.started_at = timezone.now()
        count.save(update_fields=["status", "started_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset_count.start", entity_type="FixedAssetCount",
            entity_id=str(count.pk), after={"number": count.number, "line_count": len(lines)},
        )
        return response.Response(self.get_serializer(count).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def record(self, request, pk=None):
        count = FixedAssetCount.objects.select_for_update().get(pk=self.get_object().pk)
        if count.status != FixedAssetCount.Status.IN_PROGRESS:
            return response.Response({"detail": "只有盘点中的任务可以录入实盘。"}, status=status.HTTP_409_CONFLICT)
        rows = request.data.get("lines") or []
        if not rows:
            return response.Response({"lines": ["至少提交一条实盘结果。"]}, status=status.HTTP_400_BAD_REQUEST)
        allowed_statuses = {value for value, _ in FixedAsset.Status.choices}
        updated = 0
        for payload in rows:
            line = count.lines.select_for_update().filter(pk=payload.get("id")).first()
            if not line:
                return response.Response({"lines": ["存在不属于当前任务的盘点行。"]}, status=status.HTTP_400_BAD_REQUEST)
            observed_status = str(payload.get("observed_status") or line.expected_status)
            if observed_status not in allowed_statuses:
                return response.Response({"observed_status": ["资产状态无效。"]}, status=status.HTTP_400_BAD_REQUEST)
            line.recorded = True
            line.observed = bool(payload.get("observed", True))
            line.observed_department = str(payload.get("observed_department", line.expected_department))
            line.observed_location = str(payload.get("observed_location", line.expected_location))
            line.observed_custodian = str(payload.get("observed_custodian", line.expected_custodian))
            line.observed_status = observed_status
            line.condition = str(payload.get("condition", ""))
            line.notes = str(payload.get("notes", ""))
            line.save()
            updated += 1
        return response.Response({"updated": updated, "count": self.get_serializer(count).data})

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def submit(self, request, pk=None):
        count = FixedAssetCount.objects.select_for_update().get(pk=self.get_object().pk)
        if count.status != FixedAssetCount.Status.IN_PROGRESS:
            return response.Response({"detail": "只有盘点中的任务可以提交。"}, status=status.HTTP_409_CONFLICT)
        missing = count.lines.filter(recorded=False).count()
        if missing:
            return response.Response({"detail": f"仍有 {missing} 项未完成实盘。"}, status=status.HTTP_409_CONFLICT)
        count.status = FixedAssetCount.Status.SUBMITTED
        count.submitted_at = timezone.now()
        count.save(update_fields=["status", "submitted_at", "updated_at"])
        return response.Response(self.get_serializer(count).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def approve(self, request, pk=None):
        count = FixedAssetCount.objects.select_for_update().get(pk=self.get_object().pk)
        if count.status != FixedAssetCount.Status.SUBMITTED:
            return response.Response({"detail": "只有待复核盘点任务可以批准。"}, status=status.HTTP_409_CONFLICT)
        apply_differences = bool(request.data.get("apply_differences", False))
        changed = []
        for line in count.lines.select_for_update(of=("self",)).select_related("asset"):
            if not line.has_difference or not apply_differences:
                continue
            asset = line.asset
            before = {
                "department": asset.department, "location": asset.location,
                "custodian": asset.custodian, "status": asset.status,
            }
            asset.department = line.observed_department
            asset.location = line.observed_location
            asset.custodian = line.observed_custodian
            asset.status = line.observed_status
            asset.save(update_fields=["department", "location", "custodian", "status", "updated_at"])
            FixedAssetEvent.objects.create(
                asset=asset, event_type=FixedAssetEvent.EventType.COUNT, event_date=count.count_date,
                from_department=before["department"], to_department=asset.department,
                from_location=before["location"], to_location=asset.location,
                from_custodian=before["custodian"], to_custodian=asset.custodian,
                reason=f"盘点任务 {count.number} 差异复核", created_by=request.user,
            )
            changed.append(asset.code)
        count.status = FixedAssetCount.Status.APPROVED
        count.reviewed_by = request.user
        count.reviewed_at = timezone.now()
        count.save(update_fields=["status", "reviewed_by", "reviewed_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="fixed_asset_count.approve", entity_type="FixedAssetCount",
            entity_id=str(count.pk), after={"apply_differences": apply_differences, "changed_assets": changed},
        )
        return response.Response(self.get_serializer(count).data)
