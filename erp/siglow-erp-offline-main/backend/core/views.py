from decimal import Decimal
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q, Sum
from django.http import HttpResponse, JsonResponse
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import BasePermission, IsAuthenticated, SAFE_METHODS
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import ADMIN, ERPAccessPermission, ROLE_NAMES

from .models import (
    AccountingPeriod, ActionPlan, ApprovalRequest, AuditEvent, BusinessGoal, DocumentAttachment,
    CustomReport, GoalStage, OperationalAlert, TaskProgressReport,
)
from .serializers import (
    ActionPlanSerializer,
    BusinessGoalSerializer,
    GoalStageSerializer,
    TaskProgressReportCreateSerializer,
    TeamMemberSerializer,
)
from .serializers import AccountingPeriodSerializer, ApprovalRequestSerializer, DocumentAttachmentSerializer
from .serializers import AuditEventSerializer, OperationalAlertSerializer
from .serializers import CustomReportSerializer
from .reporting import available_columns, build_report_rows, execute_report, render_report_csv


class CurrentUserView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({
            "id": request.user.pk,
            "username": request.user.username,
            "display_name": request.user.get_full_name() or request.user.username,
            "is_superuser": request.user.is_superuser,
            "roles": list(request.user.groups.filter(name__in=ROLE_NAMES).values_list("name", flat=True)),
        })


class AuditEventViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditEvent.objects.select_related("actor").all()
    serializer_class = AuditEventSerializer
    search_fields = ["action", "entity_type", "entity_id", "actor__username", "correlation_id"]
    ordering_fields = ["occurred_at", "action", "entity_type"]


class CustomReportViewSet(viewsets.ModelViewSet):
    queryset = CustomReport.objects.select_related("created_by").prefetch_related("runs")
    serializer_class = CustomReportSerializer
    search_fields = ["name", "source"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    @action(detail=False, methods=["get"], url_path="available-columns")
    def columns(self, request):
        return Response(available_columns())

    @action(detail=True, methods=["get"])
    def preview(self, request, pk=None):
        columns, rows = build_report_rows(self.get_object())
        return Response({"columns": columns, "rows": rows[:100], "total": len(rows), "truncated": len(rows) > 100})

    @action(detail=True, methods=["post"])
    def run(self, request, pk=None):
        run, rows = execute_report(self.get_object(), request.user, queue_email=bool(request.data.get("queue_email", True)))
        return Response({"run_id": run.pk, "row_count": len(rows), "file_url": run.file.url})

    @action(detail=True, methods=["get"])
    def export(self, request, pk=None):
        content, _ = render_report_csv(self.get_object())
        result = HttpResponse(content, content_type="text/csv; charset=utf-8")
        result["Content-Disposition"] = f'attachment; filename="custom-report-{self.get_object().pk}.csv"'
        return result


class OperationalAlertViewSet(viewsets.ModelViewSet):
    queryset = OperationalAlert.objects.select_related("assigned_to", "acknowledged_by")
    serializer_class = OperationalAlertSerializer
    search_fields = ["title", "detail", "category", "source_type", "source_id"]
    ordering_fields = ["severity", "due_date", "created_at", "status"]

    def get_queryset(self):
        queryset = super().get_queryset()
        for key in ("status", "category", "severity"):
            value = self.request.query_params.get(key)
            if value:
                queryset = queryset.filter(**{key: value})
        return queryset

    @action(detail=True, methods=["post"])
    def acknowledge(self, request, pk=None):
        alert = self.get_object()
        alert.status = OperationalAlert.Status.ACKNOWLEDGED
        alert.acknowledged_by = request.user
        alert.acknowledged_at = timezone.now()
        alert.save(update_fields=["status", "acknowledged_by", "acknowledged_at", "updated_at"])
        return Response(self.get_serializer(alert).data)

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        alert = self.get_object()
        alert.status = OperationalAlert.Status.RESOLVED
        alert.resolved_at = timezone.now()
        alert.resolution_note = request.data.get("resolution_note", "")
        alert.save(update_fields=["status", "resolved_at", "resolution_note", "updated_at"])
        return Response(self.get_serializer(alert).data)

    @action(detail=False, methods=["post"])
    def refresh(self, request):
        from datetime import timedelta
        from decimal import Decimal
        from catalog.models import Product
        from finance.models import SupplierInvoice
        from fulfillment.models import DeliveryNote, LogisticsCharge
        from inventory.models import StockMovement
        from integrations.models import IntegrationJob
        from purchasing.models import InventoryValuationLayer
        from sales.models import SalesInvoice

        today = timezone.localdate()
        generated = 0
        for invoice in SupplierInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(due_date__lte=today + timedelta(days=7)):
            _, created = OperationalAlert.objects.update_or_create(
                category="payable_due", source_type="SupplierInvoice", source_id=str(invoice.pk),
                defaults={
                    "severity": OperationalAlert.Severity.CRITICAL if invoice.due_date and invoice.due_date < today else OperationalAlert.Severity.WARNING,
                    "title": f"供应商发票 {invoice.number} 即将到期",
                    "detail": f"待付 {invoice.outstanding_amount} {invoice.currency}",
                    "due_date": invoice.due_date, "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        logistics_cutoff = timezone.now() - timedelta(days=7)
        for note in DeliveryNote.objects.filter(status=DeliveryNote.Status.SHIPPED, shipped_at__lte=logistics_cutoff).exclude(
            logistics_charges__status__in=[LogisticsCharge.Status.CONFIRMED, LogisticsCharge.Status.INVOICED]
        ):
            _, created = OperationalAlert.objects.update_or_create(
                category="logistics_charge_missing", source_type="DeliveryNote", source_id=str(note.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"DDT {note.number} 尚未登记物流账单",
                    "detail": "发货已超过 7 天，尚无已确认物流费用单。",
                    "due_date": note.shipped_at.date() + timedelta(days=7) if note.shipped_at else today,
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for charge in LogisticsCharge.objects.filter(status=LogisticsCharge.Status.CONFIRMED).select_related("carrier"):
            expected_date = charge.charge_date + timedelta(days=charge.carrier.payment_terms_days)
            if expected_date > today:
                continue
            _, created = OperationalAlert.objects.update_or_create(
                category="logistics_invoice_missing", source_type="LogisticsCharge", source_id=str(charge.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"物流费用 {charge.number} 尚未匹配发票",
                    "detail": f"承运商 {charge.carrier.name}，费用 {charge.amount} {charge.currency}。",
                    "due_date": expected_date, "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for note in DeliveryNote.objects.filter(status=DeliveryNote.Status.SHIPPED, tracking_status="delivered").filter(proofs__isnull=True):
            _, created = OperationalAlert.objects.update_or_create(
                category="delivery_proof_missing", source_type="DeliveryNote", source_id=str(note.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"DDT {note.number} 已签收但缺少签收凭证",
                    "detail": f"物流单号 {note.tracking_number}。",
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for note in DeliveryNote.objects.filter(status=DeliveryNote.Status.SHIPPED, tracking_status="exception"):
            _, created = OperationalAlert.objects.update_or_create(
                category="delivery_tracking_exception", source_type="DeliveryNote", source_id=str(note.pk),
                defaults={
                    "severity": OperationalAlert.Severity.CRITICAL,
                    "title": f"DDT {note.number} 发生运输异常",
                    "detail": f"承运商 {note.carrier}，物流单号 {note.tracking_number}。",
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for invoice in SalesInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(due_date__lt=today):
            _, created = OperationalAlert.objects.update_or_create(
                category="receivable_overdue", source_type="SalesInvoice", source_id=str(invoice.pk),
                defaults={
                    "severity": OperationalAlert.Severity.CRITICAL,
                    "title": f"客户发票 {invoice.number} 已逾期",
                    "detail": f"待收 {invoice.outstanding_amount} {invoice.currency}",
                    "due_date": invoice.due_date, "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for invoice in SalesInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(
            due_date__gte=today, due_date__lte=today + timedelta(days=7)
        ):
            _, created = OperationalAlert.objects.update_or_create(
                category="receivable_due", source_type="SalesInvoice", source_id=str(invoice.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"客户发票 {invoice.number} 将在 7 天内到期",
                    "detail": f"待收 {invoice.outstanding_amount} {invoice.currency}",
                    "due_date": invoice.due_date, "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for invoice in SalesInvoice.objects.exclude(status__in=["paid", "cancelled"]).filter(due_date__isnull=True):
            _, created = OperationalAlert.objects.update_or_create(
                category="receivable_missing_due_date", source_type="SalesInvoice", source_id=str(invoice.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"客户发票 {invoice.number} 缺少到期日",
                    "detail": f"待收 {invoice.outstanding_amount} {invoice.currency}，无法进入正常账龄与催收计划。",
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        balances = {}
        for row in StockMovement.objects.filter(destination_location__kind="internal").values("product_id").annotate(total=Sum("quantity")):
            balances[row["product_id"]] = balances.get(row["product_id"], Decimal("0")) + row["total"]
        for row in StockMovement.objects.filter(source_location__kind="internal").values("product_id").annotate(total=Sum("quantity")):
            balances[row["product_id"]] = balances.get(row["product_id"], Decimal("0")) - row["total"]
        for product in Product.objects.filter(active=True, no_stock=False, source_min_stock__isnull=False):
            balance = balances.get(product.id, Decimal("0"))
            if balance >= product.source_min_stock:
                continue
            _, created = OperationalAlert.objects.update_or_create(
                category="inventory_below_minimum", source_type="Product", source_id=str(product.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"商品 {product.sku} 低于库存下限",
                    "detail": f"当前 {balance}，下限 {product.source_min_stock}。",
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        cutoff = timezone.now() - timedelta(days=365)
        for layer in InventoryValuationLayer.objects.filter(posted_at__lte=cutoff).select_related("product"):
            used = layer.sales_allocations.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
            remaining = layer.quantity - used
            if remaining <= 0:
                continue
            _, created = OperationalAlert.objects.update_or_create(
                category="inventory_aged", source_type="InventoryValuationLayer", source_id=str(layer.pk),
                defaults={
                    "severity": OperationalAlert.Severity.WARNING,
                    "title": f"商品 {layer.product.sku} 存在 365 天以上库龄库存",
                    "detail": f"成本层剩余 {remaining}，入账日期 {layer.posted_at.date()}。",
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
        for invoice in SalesInvoice.objects.filter(sdi_status__in=["rejected", "failed"]):
            _, created = OperationalAlert.objects.update_or_create(
                category="sdi_rejected", source_type="SalesInvoice", source_id=str(invoice.pk),
                defaults={"severity": OperationalAlert.Severity.CRITICAL, "title": f"SDI 单据 {invoice.number} 发送失败", "status": OperationalAlert.Status.OPEN},
            )
            generated += int(created)
        for invoice in SalesInvoice.objects.filter(
            status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID],
            sdi_status__in=[SalesInvoice.SdiStatus.NOT_CONFIGURED, SalesInvoice.SdiStatus.READY],
        ):
            deadline = invoice.sdi_submission_deadline
            remaining_days = (deadline - today).days
            if remaining_days > 2:
                continue
            overdue_submission = remaining_days < 0
            _, created = OperationalAlert.objects.update_or_create(
                category="sdi_submission_overdue" if overdue_submission else "sdi_submission_due",
                source_type="SalesInvoice",
                source_id=str(invoice.pk),
                defaults={
                    "severity": OperationalAlert.Severity.CRITICAL if overdue_submission else OperationalAlert.Severity.WARNING,
                    "title": (
                        f"SDI 单据 {invoice.number} 已超过内部提交时限"
                        if overdue_submission
                        else f"SDI 单据 {invoice.number} 即将到达内部提交时限"
                    ),
                    "detail": (
                        f"类型 {invoice.sdi_document_type}，业务发生日 {invoice.operation_date or invoice.invoice_date}，"
                        f"计算截止日 {deadline}；尚无真实提交或送达回执。"
                    ),
                    "due_date": deadline,
                    "status": OperationalAlert.Status.OPEN,
                },
            )
            generated += int(created)
            OperationalAlert.objects.filter(
                category=("sdi_submission_due" if overdue_submission else "sdi_submission_overdue"),
                source_type="SalesInvoice",
                source_id=str(invoice.pk),
                status__in=[OperationalAlert.Status.OPEN, OperationalAlert.Status.ACKNOWLEDGED],
            ).update(
                status=OperationalAlert.Status.RESOLVED,
                resolved_at=timezone.now(),
                resolution_note="提交时限状态已刷新。",
            )
        for job in IntegrationJob.objects.filter(status="failed"):
            _, created = OperationalAlert.objects.update_or_create(
                category="integration_failed", source_type="IntegrationJob", source_id=str(job.pk),
                defaults={"severity": OperationalAlert.Severity.WARNING, "title": f"{job.connector} 接口任务失败", "detail": job.last_error, "status": OperationalAlert.Status.OPEN},
            )
            generated += int(created)
        return Response({"created": generated, "open": OperationalAlert.objects.filter(status=OperationalAlert.Status.OPEN).count()})


class AccountingPeriodViewSet(viewsets.ModelViewSet):
    queryset = AccountingPeriod.objects.all()
    serializer_class = AccountingPeriodSerializer

    @action(detail=True, methods=["post"])
    def lock(self, request, pk=None):
        period = self.get_object()
        period.is_locked = True
        period.locked_at = timezone.now()
        period.locked_by = request.user
        period.save(update_fields=["is_locked", "locked_at", "locked_by", "updated_at"])
        return Response(self.get_serializer(period).data)

    @action(detail=True, methods=["post"])
    def unlock(self, request, pk=None):
        if not _is_admin(request.user):
            return Response({"detail": "仅管理员可以解锁会计期间。"}, status=status.HTTP_403_FORBIDDEN)
        period = self.get_object()
        period.is_locked = False
        period.locked_at = None
        period.locked_by = None
        period.save(update_fields=["is_locked", "locked_at", "locked_by", "updated_at"])
        return Response(self.get_serializer(period).data)


class ApprovalRequestViewSet(viewsets.ModelViewSet):
    queryset = ApprovalRequest.objects.select_related("requested_by", "reviewed_by")
    serializer_class = ApprovalRequestSerializer

    def perform_create(self, serializer):
        serializer.save(requested_by=self.request.user)

    @action(detail=True, methods=["post"])
    def review(self, request, pk=None):
        if not _is_admin(request.user):
            return Response({"detail": "仅管理员可以审批。"}, status=status.HTTP_403_FORBIDDEN)
        item = self.get_object()
        decision = request.data.get("decision")
        if item.status != ApprovalRequest.Status.PENDING or decision not in {"approved", "rejected"}:
            return Response({"detail": "审批状态或决定无效。"}, status=status.HTTP_409_CONFLICT)
        item.status = decision
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = request.data.get("note", "")
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        return Response(self.get_serializer(item).data)


class DocumentAttachmentViewSet(viewsets.ModelViewSet):
    queryset = DocumentAttachment.objects.select_related("uploaded_by")
    serializer_class = DocumentAttachmentSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.query_params.get("entity_type"):
            qs = qs.filter(entity_type=self.request.query_params["entity_type"])
        if self.request.query_params.get("entity_id"):
            qs = qs.filter(entity_id=self.request.query_params["entity_id"])
        return qs

    def perform_create(self, serializer):
        serializer.save(uploaded_by=self.request.user)


def health(request):
    return JsonResponse({"status": "ok", "service": "siglow-erp"})


def _is_admin(user):
    return user.is_superuser or user.groups.filter(name=ADMIN).exists()


class GoalExecutionPermission(BasePermission):
    message = "只有管理员或该任务的负责人、协作人可以执行此操作。"

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if _is_admin(user):
            return True
        has_erp_role = user.groups.filter(name__in=ROLE_NAMES).exists()
        if request.method in SAFE_METHODS:
            return has_erp_role
        return has_erp_role and getattr(view, "action", None) == "report"

    def has_object_permission(self, request, view, obj):
        if request.method in SAFE_METHODS or _is_admin(request.user):
            return True
        if getattr(view, "action", None) != "report":
            return False
        return obj.assignee_id == request.user.id or obj.collaborators.filter(pk=request.user.pk).exists()


class TeamMemberListView(APIView):
    permission_classes = [IsAuthenticated, ERPAccessPermission]

    def get(self, request):
        users = get_user_model().objects.filter(
            is_active=True,
        ).filter(Q(is_superuser=True) | Q(groups__name__in=ROLE_NAMES)).distinct().order_by("username")
        return Response(TeamMemberSerializer(users, many=True).data)


class BusinessGoalViewSet(viewsets.ModelViewSet):
    serializer_class = BusinessGoalSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]

    def get_queryset(self):
        queryset = BusinessGoal.objects.select_related(
            "owner", "parent", "accepted_by", "baseline_locked_by"
        ).prefetch_related(
            "children",
            "stages__owner",
            "action_plans__stage",
            "action_plans__assignee",
            "action_plans__collaborators",
            "action_plans__progress_reports__reporter",
            "action_plans__progress_reports__stage",
        ).order_by("display_order", "end_date", "id")
        params = self.request.query_params
        if params.get("start"):
            queryset = queryset.filter(end_date__gte=params["start"])
        if params.get("end"):
            queryset = queryset.filter(start_date__lte=params["end"])
        if params.get("status"):
            queryset = queryset.filter(status=params["status"])
        if params.get("category"):
            queryset = queryset.filter(category=params["category"])
        if params.get("owner"):
            queryset = queryset.filter(owner_id=params["owner"])
        if params.get("parent"):
            queryset = queryset.filter(parent_id=params["parent"])
        if params.get("root_only") in {"1", "true", "yes"}:
            queryset = queryset.filter(parent__isnull=True)
        if params.get("scope_type"):
            queryset = queryset.filter(scope_type=params["scope_type"])
        if params.get("task_owner"):
            queryset = queryset.filter(
                Q(action_plans__assignee_id=params["task_owner"])
                | Q(action_plans__collaborators__id=params["task_owner"])
            )
        if params.get("search"):
            term = params["search"].strip()
            queryset = queryset.filter(
                Q(title__icontains=term) | Q(notes__icontains=term) | Q(action_plans__title__icontains=term)
            )
        return queryset.distinct()

    def perform_create(self, serializer):
        goal = serializer.save(created_by=self.request.user)
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.business_goal.created",
            entity_type="BusinessGoal",
            entity_id=str(goal.id),
            after={"title": goal.title, "status": goal.status, "owner": goal.owner_id},
        )

    def perform_update(self, serializer):
        instance = serializer.instance
        before = {
            "status": instance.status,
            "current_value": str(instance.current_value),
            "owner": instance.owner_id,
            "parent": instance.parent_id,
            "version": instance.version,
        }
        protected = {"start_date", "end_date", "target_value", "weight", "owner", "parent"}
        changed = any(name in serializer.validated_data and serializer.validated_data[name] != getattr(instance, name) for name in protected)
        save_kwargs = {"version": instance.version + 1} if instance.baseline_locked_at and changed else {}
        goal = serializer.save(**save_kwargs)
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.business_goal.updated",
            entity_type="BusinessGoal",
            entity_id=str(goal.id),
            before=before,
            after={
                "status": goal.status, "current_value": str(goal.current_value),
                "owner": goal.owner_id, "parent": goal.parent_id, "version": goal.version,
            },
        )

    @action(detail=True, methods=["post"], url_path="lock-baseline")
    def lock_baseline(self, request, pk=None):
        goal = self.get_object()
        if goal.baseline_locked_at:
            return Response(self.get_serializer(goal).data)
        goal.baseline_locked_at = timezone.now()
        goal.baseline_locked_by = request.user
        goal.save(update_fields=["baseline_locked_at", "baseline_locked_by", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="core.business_goal.baseline_locked",
            entity_type="BusinessGoal", entity_id=str(goal.id),
            after={"version": goal.version, "target_value": str(goal.target_value)},
        )
        return Response(self.get_serializer(goal).data)

    @action(detail=True, methods=["post"])
    def accept(self, request, pk=None):
        goal = self.get_object()
        note = str(request.data.get("note", "")).strip()
        if not note:
            return Response({"detail": "验收说明不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        goal.accepted_by = request.user
        goal.accepted_at = timezone.now()
        goal.acceptance_note = note
        goal.save(update_fields=["accepted_by", "accepted_at", "acceptance_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="core.business_goal.accepted",
            entity_type="BusinessGoal", entity_id=str(goal.id),
            after={"note": note, "status": goal.status},
        )
        return Response(self.get_serializer(goal).data)

    @action(detail=True, methods=["post"], url_path="refresh-metric")
    def refresh_metric(self, request, pk=None):
        goal = self.get_object()
        if goal.aggregation_method != BusinessGoal.Aggregation.METRIC:
            return Response({"detail": "该目标不是业务指标汇总。"}, status=status.HTTP_409_CONFLICT)
        value = self._metric_value(goal)
        before = str(goal.current_value)
        goal.current_value = value
        goal.save(update_fields=["current_value", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="core.business_goal.metric_refreshed",
            entity_type="BusinessGoal", entity_id=str(goal.id),
            before={"current_value": before}, after={"current_value": str(value), "metric_source": goal.metric_source},
        )
        return Response(self.get_serializer(goal).data)

    def _metric_value(self, goal):
        config = goal.metric_config or {}
        product_ids = [int(value) for value in config.get("product_ids", []) if str(value).isdigit()]
        if goal.metric_source in {BusinessGoal.MetricSource.SALES_REVENUE, BusinessGoal.MetricSource.COLLECTION_RATE}:
            from sales.models import SalesInvoice
            invoices = SalesInvoice.objects.filter(
                invoice_date__range=(goal.start_date, goal.end_date),
                status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID],
            ).prefetch_related("lines", "payment_allocations", "credit_allocations")
            total = sum((invoice.subtotal * invoice.exchange_rate_to_eur for invoice in invoices), Decimal("0"))
            if goal.metric_source == BusinessGoal.MetricSource.SALES_REVENUE:
                return total.quantize(Decimal("0.01"))
            settled = sum((invoice.settled_amount * invoice.exchange_rate_to_eur for invoice in invoices), Decimal("0"))
            return (settled / total * Decimal("100")).quantize(Decimal("0.01")) if total > 0 else Decimal("0")
        if goal.metric_source == BusinessGoal.MetricSource.PURCHASE_COMPLETION:
            from purchasing.models import PurchaseOrderLine, PurchaseOrder
            lines = PurchaseOrderLine.objects.filter(
                order__order_date__range=(goal.start_date, goal.end_date)
            ).exclude(order__status=PurchaseOrder.Status.CANCELLED)
            if product_ids:
                lines = lines.filter(product_id__in=product_ids)
            ordered = sum((line.quantity for line in lines), Decimal("0"))
            received = sum((line.received_quantity for line in lines), Decimal("0"))
            return (received / ordered * Decimal("100")).quantize(Decimal("0.01")) if ordered > 0 else Decimal("0")
        if goal.metric_source == BusinessGoal.MetricSource.INVENTORY_AVAILABLE:
            from inventory.models import InventoryReservation, StockMovement
            incoming = StockMovement.objects.filter(destination_location__kind="internal")
            outgoing = StockMovement.objects.filter(source_location__kind="internal")
            reservations = InventoryReservation.objects.filter(status=InventoryReservation.Status.ACTIVE)
            if product_ids:
                incoming = incoming.filter(product_id__in=product_ids)
                outgoing = outgoing.filter(product_id__in=product_ids)
                reservations = reservations.filter(order_line__product_id__in=product_ids)
            stock = (incoming.aggregate(total=Sum("quantity"))["total"] or Decimal("0")) - (outgoing.aggregate(total=Sum("quantity"))["total"] or Decimal("0"))
            reserved = reservations.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
            return max(stock - reserved, Decimal("0")).quantize(Decimal("0.01"))
        return goal.current_value


class GoalStageViewSet(viewsets.ModelViewSet):
    queryset = GoalStage.objects.select_related("goal", "owner").prefetch_related("action_plans")
    serializer_class = GoalStageSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("goal"):
            queryset = queryset.filter(goal_id=self.request.query_params["goal"])
        return queryset

    def perform_create(self, serializer):
        stage = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.goal_stage.created",
            entity_type="GoalStage",
            entity_id=str(stage.id),
            after={"goal": stage.goal_id, "name": stage.name, "status": stage.status},
        )

    def perform_update(self, serializer):
        before = {"name": serializer.instance.name, "status": serializer.instance.status}
        stage = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.goal_stage.updated",
            entity_type="GoalStage",
            entity_id=str(stage.id),
            before=before,
            after={"name": stage.name, "status": stage.status},
        )


class ActionPlanViewSet(viewsets.ModelViewSet):
    queryset = ActionPlan.objects.select_related(
        "goal", "stage", "assignee", "parent", "accepted_by"
    ).prefetch_related(
        "collaborators", "children", "predecessors",
        "progress_reports__reporter", "progress_reports__stage"
    ).order_by("display_order", "due_date", "id")
    serializer_class = ActionPlanSerializer
    permission_classes = [IsAuthenticated, GoalExecutionPermission]
    http_method_names = ["get", "post", "put", "patch", "head", "options"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("goal"):
            queryset = queryset.filter(goal_id=self.request.query_params["goal"])
        if self.request.query_params.get("parent"):
            queryset = queryset.filter(parent_id=self.request.query_params["parent"])
        if self.request.query_params.get("root_only") in {"1", "true", "yes"}:
            queryset = queryset.filter(parent__isnull=True)
        if self.request.query_params.get("assignee"):
            queryset = queryset.filter(
                Q(assignee_id=self.request.query_params["assignee"])
                | Q(collaborators__id=self.request.query_params["assignee"])
            ).distinct()
        return queryset

    def perform_create(self, serializer):
        status_value = serializer.validated_data.get("status", ActionPlan.Status.TODO)
        completed_at = timezone.now() if status_value == ActionPlan.Status.DONE else None
        plan = serializer.save(created_by=self.request.user, completed_at=completed_at)
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.action_plan.created",
            entity_type="ActionPlan",
            entity_id=str(plan.id),
            after={
                "title": plan.title,
                "status": plan.status,
                "goal": plan.goal_id,
                "stage": plan.stage_id,
                "assignee": plan.assignee_id,
            },
        )

    def perform_update(self, serializer):
        before = {
            "status": serializer.instance.status,
            "progress_percent": str(serializer.instance.progress_percent),
            "stage": serializer.instance.stage_id,
            "assignee": serializer.instance.assignee_id,
        }
        status_value = serializer.validated_data.get("status", serializer.instance.status)
        completed_at = timezone.now() if status_value == ActionPlan.Status.DONE else None
        plan = serializer.save(completed_at=completed_at)
        AuditEvent.objects.create(
            actor=self.request.user,
            action="core.action_plan.updated",
            entity_type="ActionPlan",
            entity_id=str(plan.id),
            before=before,
            after={
                "status": plan.status,
                "progress_percent": str(plan.progress_percent),
                "stage": plan.stage_id,
                "assignee": plan.assignee_id,
            },
        )

    @action(detail=True, methods=["post"])
    def accept(self, request, pk=None):
        plan = self.get_object()
        note = str(request.data.get("note", "")).strip()
        if plan.status != ActionPlan.Status.DONE:
            return Response({"detail": "任务完成后才可验收。"}, status=status.HTTP_409_CONFLICT)
        if not note:
            return Response({"detail": "验收说明不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        plan.accepted_by = request.user
        plan.accepted_at = timezone.now()
        plan.acceptance_note = note
        plan.save(update_fields=["accepted_by", "accepted_at", "acceptance_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="core.action_plan.accepted",
            entity_type="ActionPlan", entity_id=str(plan.id),
            after={"note": note, "status": plan.status},
        )
        return Response(self.get_serializer(plan).data)

    @action(detail=True, methods=["post"])
    def report(self, request, pk=None):
        plan = self.get_object()
        payload = TaskProgressReportCreateSerializer(
            data=request.data, context={"action_plan": plan}
        )
        payload.is_valid(raise_exception=True)
        expected_updated_at = payload.validated_data.pop("expected_updated_at", None)
        with transaction.atomic():
            locked = ActionPlan.objects.select_for_update().get(pk=plan.pk)
            if expected_updated_at and locked.updated_at != expected_updated_at:
                return Response(
                    {"detail": "任务已被其他人更新，请刷新后重新提交。"},
                    status=status.HTTP_409_CONFLICT,
                )
            before = {
                "progress_percent": str(locked.progress_percent),
                "status": locked.status,
                "stage": locked.stage_id,
            }
            locked.progress_percent = payload.validated_data["progress_percent"]
            locked.status = payload.validated_data["status"]
            locked.stage = payload.validated_data.get("stage", locked.stage)
            locked.blocked_reason = payload.validated_data.get("blocker", "")
            locked.next_action = payload.validated_data.get("next_action", "")
            locked.completed_at = timezone.now() if locked.status == ActionPlan.Status.DONE else None
            locked.save(update_fields=[
                "progress_percent", "status", "stage", "blocked_reason", "next_action", "completed_at", "updated_at"
            ])
            report = TaskProgressReport.objects.create(
                action_plan=locked,
                reporter=request.user,
                progress_percent=locked.progress_percent,
                status=locked.status,
                stage=locked.stage,
                summary=payload.validated_data["summary"],
                blocker=locked.blocked_reason,
                next_action=locked.next_action,
            )
            AuditEvent.objects.create(
                actor=request.user,
                action="core.action_plan.reported",
                entity_type="ActionPlan",
                entity_id=str(locked.id),
                before=before,
                after={
                    "progress_percent": str(locked.progress_percent),
                    "status": locked.status,
                    "stage": locked.stage_id,
                    "report": report.id,
                },
            )
        return Response(ActionPlanSerializer(locked, context={"request": request}).data)
