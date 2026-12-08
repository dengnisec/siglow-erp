from datetime import date, timedelta
from django.contrib.auth import get_user_model
from decimal import Decimal
from django.http import FileResponse
from django.db import transaction
from django.db.models import Max, Q, Sum
from django.template.response import TemplateResponse
from django.utils import timezone
from rest_framework import decorators, response, status, viewsets
from .models import (
    CommercialInvoice, CommercialInvoiceLine, CreditNote, CreditNoteAllocation, CreditNoteLine,
    CommissionPolicy, PaymentAllocation, PaymentReceipt, PaymentRefund, ProformaInvoice, Promotion, PromotionItem, Quotation,
    SalesCommissionAssignment, SalesContract, SalesContractOrder, SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine,
)
from .serializers import (
    CommercialInvoiceSerializer, CreditNoteSerializer, PaymentReceiptSerializer, PaymentRefundSerializer,
    CommissionPolicySerializer, PromotionItemSerializer, PromotionSerializer,
    ProformaInvoiceSerializer, QuotationFollowUpSerializer,
    QuotationSerializer, SalesCommissionAssignmentSerializer, SalesContractSerializer,
    SalesInvoiceSerializer, SalesOrderCompactSerializer, SalesOrderSerializer, sync_invoice_payment_status,
    sync_proforma_payment_status,
)
from core.models import ApprovalRequest, AuditEvent
from inventory.models import InventoryLocation, InventoryReservation, PickingLine, PickingList
from inventory.services import release_order_reservations, reserve_order, reserve_order_partial
from integrations.jobs import prepare_outbound_email, prepare_outbound_job
from integrations.serializers import IntegrationJobSerializer
from accounts.permissions import ADMIN
from catalog.models import Customer
from .quotation_documents import TEXT, build_quotation_pdf, build_quotation_xlsx, product_image_data_uri, quotation_filename
from .commercial_documents import build_commercial_invoice_pdf, build_contract_pdf, build_credit_note_pdf, commercial_filename


def validate_proforma_stage_total(order, stage_sequence, amount_due):
    latest_by_stage = {}
    for item in order.proformas.exclude(status=ProformaInvoice.Status.CANCELLED).order_by("stage_sequence", "version"):
        latest_by_stage[item.stage_sequence] = item
    total = Decimal(str(amount_due))
    for sequence, item in latest_by_stage.items():
        if sequence == int(stage_sequence):
            continue
        total += item.amount_due if item.amount_due is not None else order.gross_total
    if total > order.gross_total:
        return f"各阶段最新 PI 应收合计 {total} 超过订单含税总额 {order.gross_total}。"
    return ""


PI_STAGE_PRESETS = {
    "deposit_30": (Decimal("0.30"), "30% 定金"),
    "first_payment_50": (Decimal("0.50"), "50% 首款"),
    "full_payment_100": (Decimal("1.00"), "100% 全款"),
}


def resolve_proforma_stage(order, *, stage_code, stage_sequence=None, amount_due=None, payment_stage=""):
    stage_code = str(stage_code or (
        "full_payment_100" if not order.proformas.exclude(status=ProformaInvoice.Status.CANCELLED).exists()
        else "remaining_balance"
    )).strip().lower()
    if stage_sequence in (None, ""):
        stage_sequence = (
            order.proformas.exclude(status=ProformaInvoice.Status.CANCELLED)
            .aggregate(value=Max("stage_sequence"))["value"] or 0
        ) + 1
    stage_sequence = int(stage_sequence)
    if stage_sequence < 1:
        raise ValueError("阶段序号必须大于或等于 1。")
    if amount_due not in (None, ""):
        resolved_amount = Decimal(str(amount_due))
    elif stage_code in PI_STAGE_PRESETS:
        resolved_amount = (order.gross_total * PI_STAGE_PRESETS[stage_code][0]).quantize(Decimal("0.01"))
    elif stage_code == "remaining_balance":
        latest_by_stage = {}
        for item in order.proformas.exclude(status=ProformaInvoice.Status.CANCELLED).order_by(
            "stage_sequence", "version"
        ):
            latest_by_stage[item.stage_sequence] = item
        committed = sum((
            item.amount_due if item.amount_due is not None else order.gross_total
            for item in latest_by_stage.values()
        ), Decimal("0"))
        resolved_amount = (order.gross_total - committed).quantize(Decimal("0.01"))
    else:
        raise ValueError("自定义阶段必须填写本阶段应收金额。")
    if resolved_amount <= 0:
        raise ValueError("本阶段应收金额必须大于零。")
    if not payment_stage:
        payment_stage = PI_STAGE_PRESETS.get(stage_code, (None, "剩余尾款" if stage_code == "remaining_balance" else "自定义阶段"))[1]
    return stage_sequence, stage_code, payment_stage, resolved_amount


class SalesOrderViewSet(viewsets.ModelViewSet):
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    queryset = SalesOrder.objects.select_related("customer", "sales_owner", "confirmed_by").prefetch_related(
        "lines__product", "lines__reservations", "lines__picking_lines__picking_list",
        "lines__delivery_lines__delivery_note", "lines__invoice_lines__invoice",
        "picking_lists", "delivery_notes", "packing_lists", "invoices", "proformas", "contracts",
    ).order_by("-created_at")
    serializer_class = SalesOrderSerializer

    def get_serializer_class(self):
        if self.action == "list" and self.request.query_params.get("expanded") not in {"1", "true", "yes"}:
            return SalesOrderCompactSerializer
        return super().get_serializer_class()

    def get_queryset(self):
        queryset = super().get_queryset()
        search = self.request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(number__icontains=search) | Q(customer_po__icontains=search)
                | Q(external_order_id__icontains=search) | Q(customer__name__icontains=search)
                | Q(customer__code__icontains=search)
            )
        for field in ("status", "source", "customer"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        date_from = self.request.query_params.get("date_from")
        date_to = self.request.query_params.get("date_to")
        if date_from:
            queryset = queryset.filter(order_date__gte=date_from)
        if date_to:
            queryset = queryset.filter(order_date__lte=date_to)
        return queryset.distinct()

    @decorators.action(detail=False, methods=["get"], url_path="sales-owners")
    def sales_owners(self, request):
        users = get_user_model().objects.filter(is_active=True).order_by("first_name", "last_name", "username")
        return response.Response([
            {"id": user.id, "username": user.username, "name": user.get_full_name() or user.username, "email": user.email}
            for user in users
        ])

    @decorators.action(detail=False, methods=["get"], url_path="workspace-bootstrap")
    def workspace_bootstrap(self, request):
        queryset = self.get_queryset()
        page = self.paginate_queryset(queryset)
        orders = page if page is not None else queryset
        order_data = SalesOrderCompactSerializer(
            orders, many=True, context=self.get_serializer_context()
        ).data
        if page is not None:
            order_page = self.get_paginated_response(order_data).data
        else:
            order_page = {
                "count": len(order_data),
                "next": None,
                "previous": None,
                "results": order_data,
            }

        customers = [
            {
                "id": item["id"],
                "code": item["code"],
                "name": item["name"],
                "market": item["market_id"],
                "vat_number": item["vat_number"],
                "recipient_code": item["recipient_code"],
                "email": item["email"],
                "shipping_address": item["shipping_address"],
                "payment_terms_days": item["payment_terms_days"],
            }
            for item in Customer.objects.filter(active=True).order_by("code").values(
                "id", "code", "name", "market_id", "vat_number", "recipient_code",
                "email", "shipping_address", "payment_terms_days",
            )
        ]
        locations = list(InventoryLocation.objects.filter(active=True).order_by("code").values(
            "id", "code", "name", "kind", "active",
        ))
        active_orders = SalesOrder.objects.exclude(status=SalesOrder.Status.CANCELLED)
        metrics = {
            "pending_confirmation": active_orders.filter(status=SalesOrder.Status.DRAFT).count(),
            "pending_allocation": active_orders.filter(status=SalesOrder.Status.CONFIRMED).count(),
            "fulfilling": active_orders.filter(
                status__in=[SalesOrder.Status.ALLOCATED, SalesOrder.Status.PICKING]
            ).count(),
            "partially_shipped": active_orders.filter(
                status=SalesOrder.Status.PARTIALLY_SHIPPED
            ).count(),
            "shipped_not_invoiced": active_orders.filter(
                status__in=[SalesOrder.Status.SHIPPED, SalesOrder.Status.PARTIALLY_SHIPPED],
                invoices__isnull=True,
            ).distinct().count(),
        }
        users = get_user_model().objects.filter(is_active=True).order_by(
            "first_name", "last_name", "username"
        )
        owners = [
            {
                "id": user.id,
                "username": user.username,
                "name": user.get_full_name() or user.username,
                "email": user.email,
            }
            for user in users
        ]
        return response.Response({
            "orders": order_page,
            "customers": customers,
            "locations": locations,
            "summary": metrics,
            "sales_owners": owners,
        })

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        orders = SalesOrder.objects.exclude(status=SalesOrder.Status.CANCELLED)
        return response.Response({
            "pending_confirmation": orders.filter(status=SalesOrder.Status.DRAFT).count(),
            "pending_allocation": orders.filter(status=SalesOrder.Status.CONFIRMED).count(),
            "fulfilling": orders.filter(status__in=[SalesOrder.Status.ALLOCATED, SalesOrder.Status.PICKING]).count(),
            "partially_shipped": orders.filter(status=SalesOrder.Status.PARTIALLY_SHIPPED).count(),
            "shipped_not_invoiced": orders.filter(
                status__in=[SalesOrder.Status.SHIPPED, SalesOrder.Status.PARTIALLY_SHIPPED], invoices__isnull=True
            ).distinct().count(),
        })

    @decorators.action(detail=True, methods=["post"])
    def confirm(self, request, pk=None):
        order = SalesOrder.objects.select_for_update(of=("self",)).select_related("customer").get(pk=self.get_object().pk)
        if order.status != SalesOrder.Status.DRAFT:
            return response.Response({"detail": "只有草稿订单可以确认。"}, status=status.HTTP_409_CONFLICT)
        customer = order.customer
        from finance.accounting import resolve_rate

        open_exposure_eur = sum((
            invoice.outstanding_amount * invoice.exchange_rate_to_eur
            for invoice in customer.sales_invoices.exclude(
                status__in=[SalesInvoice.Status.PAID, SalesInvoice.Status.CANCELLED]
            )
        ), Decimal("0"))
        try:
            order.exchange_rate_to_eur = resolve_rate(order.currency, order.order_date, order.exchange_rate_to_eur)
            limit_rate = resolve_rate(customer.credit_currency, order.order_date, None)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        projected_exposure_eur = open_exposure_eur + order.gross_total * order.exchange_rate_to_eur
        credit_limit_eur = customer.credit_limit * limit_rate if customer.credit_limit is not None else None
        approved_override = ApprovalRequest.objects.filter(
            request_type="sales_credit", entity_type="SalesOrder", entity_id=str(order.id),
            status=ApprovalRequest.Status.APPROVED,
        ).exists()
        if not approved_override and (
            customer.credit_hold or (credit_limit_eur is not None and projected_exposure_eur > credit_limit_eur)
        ):
            reason = customer.credit_hold_reason or (
                f"信用敞口 {projected_exposure_eur.quantize(Decimal('0.01'))} EUR 超过额度 "
                f"{credit_limit_eur.quantize(Decimal('0.01'))} EUR"
            )
            order.approval_status = "pending"
            order.hold_reason = reason
            order.save(update_fields=["approval_status", "hold_reason", "updated_at"])
            ApprovalRequest.objects.get_or_create(
                request_type="sales_credit", entity_type="SalesOrder", entity_id=str(order.id), status=ApprovalRequest.Status.PENDING,
                defaults={
                    "summary": f"销售订单 {order.number} 信用审批",
                    "payload": {
                        "reason": reason,
                        "projected_exposure_eur": str(projected_exposure_eur),
                        "credit_limit_eur": str(credit_limit_eur) if credit_limit_eur is not None else "",
                    },
                    "requested_by": request.user,
                },
            )
            return response.Response({"detail": reason, "approval_required": True}, status=status.HTTP_409_CONFLICT)
        assignments = list(order.commission_assignments.select_for_update().select_related("salesperson"))
        if not assignments and order.sales_owner_id:
            assignments = [SalesCommissionAssignment.objects.create(
                order=order, salesperson=order.sales_owner, share_percent=Decimal("100"), role="业务负责人"
            )]
        locked_at = timezone.now()
        for assignment in assignments:
            assignment.salesperson_name_snapshot = assignment.salesperson.get_full_name() or assignment.salesperson.username
            assignment.share_percent_snapshot = assignment.share_percent
            assignment.role_snapshot = assignment.role
            assignment.locked_at = locked_at
            assignment.locked_by = request.user
            assignment.save(update_fields=[
                "salesperson_name_snapshot", "share_percent_snapshot", "role_snapshot", "locked_at", "locked_by"
            ])
        order.mark_confirmed(request.user)
        order.approval_status = "approved"
        order.save(update_fields=[
            "status", "confirmed_at", "confirmed_by", "approval_status", "exchange_rate_to_eur", "updated_at",
        ])
        AuditEvent.objects.create(
            actor=request.user, action="sales.order.confirmed", entity_type="SalesOrder",
            entity_id=str(order.id), before={"status": SalesOrder.Status.DRAFT},
            after={"status": order.status, "commission_assignments_locked": len(assignments)},
        )
        return response.Response(self.get_serializer(order).data)

    @decorators.action(detail=True, methods=["post"])
    def allocate(self, request, pk=None):
        location_id = request.data.get("location")
        if not location_id:
            return response.Response({"location": ["该字段不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            location = InventoryLocation.objects.get(pk=location_id, kind=InventoryLocation.Kind.INTERNAL, active=True)
            reservations = (
                reserve_order_partial(self.get_object(), location, request.user)
                if request.data.get("partial") is True
                else reserve_order(self.get_object(), location, request.user)
            )
        except InventoryLocation.DoesNotExist:
            return response.Response({"location": ["内部库位不存在或未启用。"]}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            messages = getattr(exc, "messages", [str(exc)])
            return response.Response({"detail": messages}, status=status.HTTP_409_CONFLICT)
        return response.Response({
            "reserved": len(reservations), "status": SalesOrder.Status.ALLOCATED,
            "quantities": [{"order_line": item.order_line_id, "location": item.location_id, "quantity": str(item.quantity)} for item in reservations],
        })

    @decorators.action(detail=True, methods=["post"], url_path="create-picking")
    @transaction.atomic
    def create_picking(self, request, pk=None):
        order = self.get_object()
        if order.status not in [SalesOrder.Status.ALLOCATED, SalesOrder.Status.PICKING]:
            return response.Response({"detail": "只有已分配订单可以生成配货单。"}, status=status.HTTP_409_CONFLICT)
        number = request.data.get("number")
        location_id = request.data.get("location")
        if not number or not location_id:
            return response.Response({"detail": "number 和 location 为必填。"}, status=status.HTTP_400_BAD_REQUEST)
        try:
            location = InventoryLocation.objects.get(pk=location_id, kind=InventoryLocation.Kind.INTERNAL, active=True)
        except InventoryLocation.DoesNotExist:
            return response.Response({"location": ["内部库位不存在或未启用。"]}, status=status.HTTP_400_BAD_REQUEST)
        if PickingList.objects.filter(number=number).exists():
            return response.Response({"number": ["配货单号已存在。"]}, status=status.HTTP_400_BAD_REQUEST)
        reservations_at_location = {
            item.order_line_id: item
            for item in InventoryReservation.objects.filter(
                order_line__order=order, location=location, status=InventoryReservation.Status.ACTIVE,
            ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now()))
        }
        if not reservations_at_location:
            return response.Response(
                {"detail": "所选仓库没有本订单的有效库存预留。"},
                status=status.HTTP_409_CONFLICT,
            )
        requested_lines = {int(item["order_line"]): Decimal(str(item["quantity"])) for item in request.data.get("lines", [])}
        picking_lines = []
        for line in order.lines.select_related("product").prefetch_related("picking_lines__picking_list"):
            committed_quantity = sum(
                (
                    item.picked_quantity
                    if item.picking_list.status == PickingList.Status.COMPLETED
                    else item.requested_quantity
                )
                for item in line.picking_lines.all()
                if item.picking_list.status != PickingList.Status.CANCELLED
            )
            remaining = max(line.quantity - committed_quantity, Decimal("0"))
            quantity = requested_lines.get(line.id, remaining if not requested_lines else Decimal("0"))
            if quantity < 0 or quantity > remaining:
                return response.Response(
                    {"detail": f"{line.product.sku} 本次配货数量不能超过剩余待配数量 {remaining}。"},
                    status=status.HTTP_409_CONFLICT,
                )
            if quantity > 0:
                reservation = reservations_at_location.get(line.id)
                if not reservation or quantity > reservation.quantity:
                    return response.Response(
                        {"detail": f"{line.product.sku} 本次配货数量超过所选仓库有效预留 {reservation.quantity if reservation else 0}。"},
                        status=status.HTTP_409_CONFLICT,
                    )
                picking_lines.append((line, quantity, reservation.storage_bin_id))
        if not picking_lines:
            return response.Response({"detail": "没有可生成配货单的剩余数量。"}, status=status.HTTP_409_CONFLICT)
        picking = PickingList.objects.create(number=number, order=order, location=location)
        PickingLine.objects.bulk_create([
            PickingLine(
                picking_list=picking, order_line=line, product=line.product,
                requested_quantity=quantity, storage_bin_id=storage_bin_id,
            )
            for line, quantity, storage_bin_id in picking_lines
        ])
        AuditEvent.objects.create(
            actor=request.user, action="sales.order.picking_created", entity_type="SalesOrder",
            entity_id=str(order.id), after={"picking": picking.number, "line_count": len(picking_lines)},
        )
        return response.Response({"id": picking.id, "number": picking.number}, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        order = SalesOrder.objects.select_for_update().get(pk=self.get_object().pk)
        if order.status in [SalesOrder.Status.SHIPPED, SalesOrder.Status.PARTIALLY_SHIPPED, SalesOrder.Status.INVOICED]:
            return response.Response({"detail": "已有发货或发票的订单不能直接取消。"}, status=status.HTTP_409_CONFLICT)
        active_pickings = list(order.picking_lists.select_for_update().exclude(status=PickingList.Status.CANCELLED))
        if any(picking.status == PickingList.Status.COMPLETED or hasattr(picking, "delivery_note") for picking in active_pickings):
            return response.Response(
                {"detail": "订单已有已完成配货或 DDT，不能直接取消；请走发货撤销或退货流程。"},
                status=status.HTTP_409_CONFLICT,
            )
        before = order.status
        cancelled_pickings = 0
        for picking in active_pickings:
            picking.status = PickingList.Status.CANCELLED
            picking.save(update_fields=["status", "updated_at"])
            cancelled_pickings += 1
        release_order_reservations(order, request.user)
        order.status = SalesOrder.Status.CANCELLED
        order.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="sales.order.cancelled", entity_type="SalesOrder", entity_id=str(order.id),
            before={"status": before}, after={
                "status": order.status, "reason": request.data.get("reason", ""),
                "cancelled_pickings": cancelled_pickings,
            },
        )
        return response.Response(self.get_serializer(order).data)

    @decorators.action(detail=True, methods=["post"], url_path="create-contract")
    @transaction.atomic
    def create_contract(self, request, pk=None):
        order = SalesOrder.objects.select_for_update(of=("self",)).select_related("customer").get(pk=self.get_object().pk)
        if order.status in [SalesOrder.Status.DRAFT, SalesOrder.Status.CANCELLED]:
            return response.Response(
                {"detail": "只有已确认且未取消的订单可以生成销售合同。"},
                status=status.HTTP_409_CONFLICT,
            )
        if order.contracts.exists() or order.contract_links.exists():
            return response.Response({"detail": "该订单已经关联销售合同。"}, status=status.HTTP_409_CONFLICT)
        number = str(request.data.get("number") or "").strip()
        if not number:
            return response.Response({"number": ["合同号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        contract = SalesContract.objects.create(
            number=number, customer=order.customer, order=order,
            start_date=request.data.get("start_date") or date.today(),
            end_date=request.data.get("end_date") or None, currency=order.currency,
            contract_value=order.gross_total, payment_terms=order.payment_terms,
            delivery_terms=order.delivery_terms, notes=request.data.get("notes", ""), created_by=request.user,
        )
        SalesContractOrder.objects.get_or_create(
            contract=contract, order=order, defaults={"linked_by": request.user}
        )
        AuditEvent.objects.create(
            actor=request.user, action="sales.order.contract_generated", entity_type="SalesOrder",
            entity_id=str(order.id), after={"contract_id": contract.id, "number": contract.number},
        )
        return response.Response(SalesContractSerializer(contract).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="create-proforma")
    def create_proforma(self, request, pk=None):
        order = self.get_object()
        if order.status in [SalesOrder.Status.DRAFT, SalesOrder.Status.CANCELLED]:
            return response.Response(
                {"detail": "只有已确认且未取消的订单可以生成 PI。"},
                status=status.HTTP_409_CONFLICT,
            )
        number = str(request.data.get("number") or "").strip()
        if not number:
            return response.Response({"number": ["该字段不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            stage_sequence, stage_code, payment_stage, amount_due = resolve_proforma_stage(
                order,
                stage_code=request.data.get("stage_code"),
                stage_sequence=request.data.get("stage_sequence"),
                amount_due=request.data.get("amount_due"),
                payment_stage=str(request.data.get("payment_stage") or "").strip(),
            )
        except (ValueError, ArithmeticError) as exc:
            return response.Response({"amount_due": [str(exc)]}, status=status.HTTP_400_BAD_REQUEST)
        if order.proformas.filter(stage_sequence=stage_sequence).exists():
            return response.Response({"detail": "该收款阶段已经存在 PI；需要变更时请创建修订版本。"}, status=status.HTTP_409_CONFLICT)
        error = validate_proforma_stage_total(order, stage_sequence, amount_due)
        if error:
            return response.Response({"amount_due": [error]}, status=status.HTTP_409_CONFLICT)
        proforma = ProformaInvoice.objects.create(
            order=order, number=number, issue_date=request.data.get("issue_date") or date.today(),
            valid_until=request.data.get("valid_until") or None,
            stage_sequence=stage_sequence, stage_code=stage_code,
            payment_stage=payment_stage,
            payment_instructions=request.data.get("payment_instructions") or "", amount_due=amount_due,
        )
        return response.Response(ProformaInvoiceSerializer(proforma).data, status=status.HTTP_201_CREATED)


class ProformaInvoiceViewSet(viewsets.ModelViewSet):
    queryset = ProformaInvoice.objects.select_related("order__customer").prefetch_related("order__lines__product").order_by("-issue_date")
    serializer_class = ProformaInvoiceSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]

    def create(self, request, *args, **kwargs):
        return response.Response(
            {"detail": "请从销售订单创建 PI，以校验阶段金额和订单关系。"},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def issue(self, request, pk=None):
        proforma = ProformaInvoice.objects.select_for_update(of=("self",)).select_related("order").get(pk=self.get_object().pk)
        if proforma.issue_block_reason:
            return response.Response({"detail": proforma.issue_block_reason}, status=status.HTTP_409_CONFLICT)
        error = validate_proforma_stage_total(proforma.order, proforma.stage_sequence, proforma.amount_due or proforma.order.gross_total)
        if error:
            return response.Response({"amount_due": [error]}, status=status.HTTP_409_CONFLICT)
        proforma.status = ProformaInvoice.Status.ISSUED
        proforma.issued_at = timezone.now()
        proforma.save(update_fields=["status", "issued_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="sales.proforma.issued", entity_type="ProformaInvoice",
            entity_id=str(proforma.id), after={"number": proforma.number, "stage": proforma.stage_sequence, "version": proforma.version},
        )
        return response.Response(self.get_serializer(proforma).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def revise(self, request, pk=None):
        source = ProformaInvoice.objects.select_for_update(of=("self",)).select_related("order").get(pk=self.get_object().pk)
        if source.status not in [ProformaInvoice.Status.ISSUED, ProformaInvoice.Status.PARTIALLY_PAID]:
            return response.Response({"detail": "只有已签发且未结清的 PI 可以修订。"}, status=status.HTTP_409_CONFLICT)
        if source.paid_amount > 0:
            return response.Response({"detail": "已有到账记录的 PI 不能修订；请先处理回款关联。"}, status=status.HTTP_409_CONFLICT)
        number = str(request.data.get("number") or "").strip()
        if not number:
            return response.Response({"number": ["修订版本必须提供新编号。"]}, status=status.HTTP_400_BAD_REQUEST)
        latest_version = source.order.proformas.filter(stage_sequence=source.stage_sequence).aggregate(value=Max("version"))["value"] or source.version
        amount_due = Decimal(str(request.data.get("amount_due") or source.amount_due or source.order.gross_total))
        error = validate_proforma_stage_total(source.order, source.stage_sequence, amount_due)
        if error:
            return response.Response({"amount_due": [error]}, status=status.HTTP_409_CONFLICT)
        revised = ProformaInvoice.objects.create(
            number=number, order=source.order, stage_sequence=source.stage_sequence,
            stage_code=request.data.get("stage_code") or source.stage_code, version=latest_version + 1,
            revised_from=source, issue_date=request.data.get("issue_date") or date.today(),
            valid_until=request.data.get("valid_until") or source.valid_until,
            payment_instructions=request.data.get("payment_instructions", source.payment_instructions),
            payment_stage=request.data.get("payment_stage", source.payment_stage), amount_due=amount_due,
        )
        AuditEvent.objects.create(
            actor=request.user, action="sales.proforma.revised", entity_type="ProformaInvoice",
            entity_id=str(revised.id), after={"source": source.number, "number": revised.number, "version": revised.version},
        )
        return response.Response(self.get_serializer(revised).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        proforma = ProformaInvoice.objects.select_for_update().get(pk=self.get_object().pk)
        if proforma.status == ProformaInvoice.Status.CANCELLED:
            return response.Response(self.get_serializer(proforma).data)
        if proforma.paid_amount > 0:
            return response.Response({"detail": "已有到账记录的 PI 不能取消。"}, status=status.HTTP_409_CONFLICT)
        proforma.status = ProformaInvoice.Status.CANCELLED
        proforma.cancelled_at = timezone.now()
        proforma.save(update_fields=["status", "cancelled_at", "updated_at"])
        return response.Response(self.get_serializer(proforma).data)

    @decorators.action(detail=True, methods=["get"])
    def printable(self, request, pk=None):
        return TemplateResponse(request, "documents/proforma.html", {"proforma": self.get_object()})


class QuotationViewSet(viewsets.ModelViewSet):
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    queryset = Quotation.objects.select_related(
        "customer", "converted_order", "created_by", "approved_by", "revised_from"
    ).prefetch_related("lines__product", "follow_ups__created_by", "contracts").order_by("-issue_date", "-id")
    serializer_class = QuotationSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        search = self.request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(number__icontains=search) | Q(customer_reference__icontains=search)
                | Q(customer__name__icontains=search) | Q(customer__code__icontains=search)
                | Q(contact_name__icontains=search)
            )
        for field in ("status", "language", "customer"):
            value = self.request.query_params.get(field)
            if value:
                queryset = queryset.filter(**{field: value})
        date_from = self.request.query_params.get("date_from")
        date_to = self.request.query_params.get("date_to")
        if date_from:
            queryset = queryset.filter(issue_date__gte=date_from)
        if date_to:
            queryset = queryset.filter(issue_date__lte=date_to)
        return queryset.distinct()

    def perform_create(self, serializer):
        quotation = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user, action="sales.quotation.created", entity_type="Quotation",
            entity_id=str(quotation.id), after={"document_number": quotation.document_number},
        )

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        quotations = Quotation.objects.all()
        expiring_to = date.today() + timedelta(days=7)
        active = quotations.filter(status__in=[Quotation.Status.APPROVED, Quotation.Status.SENT, Quotation.Status.ACCEPTED])
        return response.Response({
            "draft": quotations.filter(status=Quotation.Status.DRAFT).count(),
            "pending_approval": quotations.filter(status=Quotation.Status.PENDING_APPROVAL).count(),
            "awaiting_customer": quotations.filter(status=Quotation.Status.SENT).count(),
            "expiring": quotations.filter(
                status__in=[Quotation.Status.APPROVED, Quotation.Status.SENT],
                valid_until__gte=date.today(), valid_until__lte=expiring_to,
            ).count(),
            "accepted_not_converted": quotations.filter(
                status=Quotation.Status.ACCEPTED, converted_order__isnull=True
            ).count(),
            "active_value": str(sum((quote.total for quote in active.prefetch_related("lines")), Decimal("0"))),
        })

    @decorators.action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        quotation = self.get_object()
        target = request.data.get("status")
        allowed = {
            Quotation.Status.DRAFT: {Quotation.Status.PENDING_APPROVAL, Quotation.Status.REJECTED},
            Quotation.Status.PENDING_APPROVAL: {Quotation.Status.DRAFT, Quotation.Status.REJECTED},
            Quotation.Status.APPROVED: {Quotation.Status.SENT, Quotation.Status.EXPIRED},
            Quotation.Status.SENT: {Quotation.Status.ACCEPTED, Quotation.Status.REJECTED, Quotation.Status.EXPIRED},
            Quotation.Status.ACCEPTED: {Quotation.Status.EXPIRED},
        }
        if target not in allowed.get(quotation.status, set()):
            return response.Response({"detail": "不允许当前报价单执行该状态变更。"}, status=status.HTTP_409_CONFLICT)
        before = quotation.status
        quotation.status = target
        fields = ["status", "updated_at"]
        if target == Quotation.Status.SENT:
            quotation.sent_at = timezone.now()
            fields.append("sent_at")
        quotation.save(update_fields=fields)
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.transitioned", entity_type="Quotation",
            entity_id=str(quotation.id), before={"status": before}, after={"status": target},
        )
        return response.Response(self.get_serializer(quotation).data)

    @decorators.action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        quotation = self.get_object()
        is_admin = request.user.is_superuser or request.user.groups.filter(name=ADMIN).exists()
        if not is_admin:
            return response.Response({"detail": "只有ERP管理员可以批准正式报价。"}, status=status.HTTP_403_FORBIDDEN)
        if quotation.status != Quotation.Status.PENDING_APPROVAL:
            return response.Response({"detail": "只有待审批报价可以批准。"}, status=status.HTTP_409_CONFLICT)
        quotation.status = Quotation.Status.APPROVED
        quotation.approved_by = request.user
        quotation.approved_at = timezone.now()
        quotation.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.approved", entity_type="Quotation",
            entity_id=str(quotation.id), after={"document_number": quotation.document_number},
        )
        return response.Response(self.get_serializer(quotation).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def revise(self, request, pk=None):
        source = self.get_object()
        if source.status == Quotation.Status.DRAFT:
            return response.Response({"detail": "草稿可以直接编辑，无需创建新版本。"}, status=status.HTTP_409_CONFLICT)
        if source.converted_order_id:
            return response.Response({"detail": "已转销售订单的报价不能再创建新版本。"}, status=status.HTTP_409_CONFLICT)
        next_version = (Quotation.objects.filter(number=source.number).aggregate(value=Max("version"))["value"] or 0) + 1
        quotation = Quotation.objects.create(
            number=source.number, version=next_version, revised_from=source, customer=source.customer,
            customer_reference=source.customer_reference, language=source.language, contact_name=source.contact_name,
            contact_email=source.contact_email, customer_name_snapshot=source.customer_name_snapshot,
            customer_vat_snapshot=source.customer_vat_snapshot, billing_address_snapshot=source.billing_address_snapshot,
            shipping_address_snapshot=source.shipping_address_snapshot, issue_date=date.today(),
            valid_until=request.data.get("valid_until") or source.valid_until, currency=source.currency,
            payment_terms=source.payment_terms, delivery_terms=source.delivery_terms, incoterm=source.incoterm,
            delivery_lead_days=source.delivery_lead_days, notes=source.notes, created_by=request.user,
        )
        for line in source.lines.all():
            line.pk = None
            line.quotation = quotation
            line.save()
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.revised", entity_type="Quotation",
            entity_id=str(quotation.id), before={"source": source.document_number},
            after={"document_number": quotation.document_number},
        )
        return response.Response(self.get_serializer(quotation).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["get", "post"], url_path="follow-ups")
    def follow_ups(self, request, pk=None):
        quotation = self.get_object()
        if request.method == "GET":
            return response.Response(QuotationFollowUpSerializer(quotation.follow_ups.select_related("created_by"), many=True).data)
        if quotation.converted_order_id:
            return response.Response({"detail": "报价已转销售订单，请在订单流程中继续跟进。"}, status=status.HTTP_409_CONFLICT)
        serializer = QuotationFollowUpSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        follow_up = serializer.save(quotation=quotation, created_by=request.user)
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.follow_up_added", entity_type="Quotation",
            entity_id=str(quotation.id), after={"follow_up_id": follow_up.id, "stage": follow_up.stage},
        )
        return response.Response(QuotationFollowUpSerializer(follow_up).data, status=status.HTTP_201_CREATED)

    def _accepted_quote(self, quotation):
        if quotation.status not in {Quotation.Status.ACCEPTED, Quotation.Status.CONVERTED}:
            return response.Response({"detail": "只有客户已接受的报价才能生成后续商业单据。"}, status=status.HTTP_409_CONFLICT)
        return None

    @decorators.action(detail=True, methods=["post"], url_path="generate-contract")
    @transaction.atomic
    def generate_contract(self, request, pk=None):
        quotation = self.get_object()
        invalid = self._accepted_quote(quotation)
        if invalid: return invalid
        if quotation.contracts.exists():
            return response.Response({"detail": "该报价已经生成合同。"}, status=status.HTTP_409_CONFLICT)
        number = request.data.get("number")
        if not number:
            return response.Response({"number": ["合同号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        contract = SalesContract.objects.create(
            number=number, customer=quotation.customer, quotation=quotation, order=quotation.converted_order,
            start_date=request.data.get("start_date") or date.today(), end_date=request.data.get("end_date") or None,
            currency=quotation.currency, contract_value=quotation.total, payment_terms=quotation.payment_terms,
            delivery_terms=quotation.delivery_terms, notes=request.data.get("notes", ""), created_by=request.user,
        )
        if quotation.converted_order_id:
            SalesContractOrder.objects.get_or_create(
                contract=contract, order=quotation.converted_order, defaults={"linked_by": request.user}
            )
        AuditEvent.objects.create(actor=request.user, action="sales.quotation.contract_generated", entity_type="Quotation", entity_id=str(quotation.id), after={"contract_id": contract.id, "number": contract.number})
        return response.Response(SalesContractSerializer(contract).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="generate-commercial-invoice")
    @transaction.atomic
    def generate_commercial_invoice(self, request, pk=None):
        quotation = self.get_object()
        invalid = self._accepted_quote(quotation)
        if invalid: return invalid
        if hasattr(quotation, "commercial_invoice"):
            return response.Response({"detail": "该报价已经生成商业发票。"}, status=status.HTTP_409_CONFLICT)
        number = request.data.get("number")
        if not number:
            return response.Response({"number": ["商业发票号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        invoice = CommercialInvoice.objects.create(
            number=number, quotation=quotation, order=quotation.converted_order, customer=quotation.customer,
            customer_name_snapshot=quotation.customer_name_snapshot, billing_address_snapshot=quotation.billing_address_snapshot,
            shipping_address_snapshot=quotation.shipping_address_snapshot, customer_vat_snapshot=quotation.customer_vat_snapshot,
            issue_date=request.data.get("issue_date") or date.today(), currency=quotation.currency,
            incoterm=quotation.incoterm, payment_terms=quotation.payment_terms, notes=request.data.get("notes", ""),
            created_by=request.user,
        )
        CommercialInvoiceLine.objects.bulk_create([
            CommercialInvoiceLine(
                invoice=invoice, product=line.product, sku_snapshot=line.sku_snapshot or line.product.sku,
                description=line.product_name_snapshot or line.description, uom_snapshot=line.uom_snapshot or line.product.base_uom,
                quantity=line.quantity, unit_price=line.unit_price, discount_percent=line.discount_percent, vat_rate=line.vat_rate,
            ) for line in quotation.lines.all()
        ])
        AuditEvent.objects.create(actor=request.user, action="sales.quotation.commercial_invoice_generated", entity_type="Quotation", entity_id=str(quotation.id), after={"commercial_invoice_id": invoice.id, "number": invoice.number})
        return response.Response(CommercialInvoiceSerializer(invoice).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="generate-packing-list")
    @transaction.atomic
    def generate_packing_list(self, request, pk=None):
        return response.Response(
            {"detail": "装箱单必须由完成配货后的 DDT 生成；报价单不能直接生成装箱单。"},
            status=status.HTTP_409_CONFLICT,
        )

    @decorators.action(detail=True, methods=["get"])
    def preview(self, request, pk=None):
        quotation = self.get_object()
        lines = list(quotation.lines.select_related("product"))
        for line in lines:
            line.preview_image_data = product_image_data_uri(line.product)
        return TemplateResponse(
            request, "documents/quotation.html",
            {"quotation": quotation, "labels": TEXT.get(quotation.language, TEXT["en"]), "lines": lines},
        )

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        quotation = self.get_object()
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.pdf_downloaded", entity_type="Quotation",
            entity_id=str(quotation.id), after={"document_number": quotation.document_number},
        )
        return FileResponse(
            build_quotation_pdf(quotation), as_attachment=True,
            filename=quotation_filename(quotation, "pdf"), content_type="application/pdf",
        )

    @decorators.action(detail=True, methods=["get"], url_path="download-xlsx")
    def download_xlsx(self, request, pk=None):
        quotation = self.get_object()
        AuditEvent.objects.create(
            actor=request.user, action="sales.quotation.xlsx_downloaded", entity_type="Quotation",
            entity_id=str(quotation.id), after={"document_number": quotation.document_number},
        )
        return FileResponse(
            build_quotation_xlsx(quotation), as_attachment=True,
            filename=quotation_filename(quotation, "xlsx"),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

    @decorators.action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        quotation = self.get_object()
        events = AuditEvent.objects.filter(entity_type="Quotation", entity_id=str(quotation.id)).select_related("actor")[:100]
        return response.Response([
            {
                "id": event.id, "action": event.action, "occurred_at": event.occurred_at,
                "actor": event.actor.get_full_name() or event.actor.username if event.actor else "系统",
                "before": event.before, "after": event.after,
            } for event in events
        ])

    @decorators.action(detail=True, methods=["post"], url_path="convert-to-order")
    @transaction.atomic
    def convert_to_order(self, request, pk=None):
        quotation = self.get_object()
        if quotation.status != Quotation.Status.ACCEPTED:
            return response.Response({"detail": "只有已接受报价单可以转为销售订单。"}, status=status.HTTP_409_CONFLICT)
        if quotation.converted_order_id:
            return response.Response({"detail": "该报价单已经转为销售订单。"}, status=status.HTTP_409_CONFLICT)
        number = request.data.get("number")
        if not number:
            return response.Response({"number": ["该字段不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        order = SalesOrder.objects.create(
            number=number, customer=quotation.customer, source="quotation", order_date=request.data.get("order_date", date.today()),
            requested_delivery_date=request.data.get("requested_delivery_date") or None, currency=quotation.currency,
            shipping_address=quotation.shipping_address_snapshot, payment_terms=quotation.payment_terms,
            delivery_terms=quotation.delivery_terms, sales_owner=quotation.sales_owner or request.user,
            notes=f"由报价单 {quotation.number} 转换。\n{quotation.notes}".strip(), created_by=request.user,
        )
        SalesOrderLine.objects.bulk_create([
            SalesOrderLine(
                order=order, product=line.product, description=line.description, quantity=line.quantity,
                unit_price=line.unit_price, discount_percent=line.discount_percent, vat_rate=line.vat_rate,
                price_source=line.price_source, applied_promotion=line.applied_promotion,
                commission_rate=line.commission_rate, pricing_trace=line.pricing_trace,
            ) for line in quotation.lines.all()
        ])
        quotation.converted_order = order
        quotation.status = Quotation.Status.CONVERTED
        quotation.save(update_fields=["converted_order", "status", "updated_at"])
        return response.Response(SalesOrderSerializer(order).data, status=status.HTTP_201_CREATED)


class SalesContractViewSet(viewsets.ModelViewSet):
    queryset = SalesContract.objects.select_related("customer", "quotation", "order").prefetch_related(
        "order_links__order__lines__delivery_lines__delivery_note",
        "order_links__order__invoices__payment_allocations",
        "order__lines__delivery_lines__delivery_note", "order__invoices__payment_allocations",
    ).order_by("-start_date", "-id")
    serializer_class = SalesContractSerializer

    @decorators.action(detail=True, methods=["post"], url_path="submit-signature")
    def submit_signature(self, request, pk=None):
        contract = self.get_object()
        if contract.status != SalesContract.Status.DRAFT:
            return response.Response({"detail": "只有草稿合同可以提交签署。"}, status=status.HTTP_409_CONFLICT)
        missing = []
        if contract.contract_value <= 0: missing.append("合同金额")
        if not contract.payment_terms.strip(): missing.append("付款条件")
        if not contract.delivery_terms.strip(): missing.append("交付条款")
        if missing:
            return response.Response({"detail": "请先补全：" + "、".join(missing)}, status=status.HTTP_409_CONFLICT)
        contract.status = SalesContract.Status.PENDING_SIGNATURE
        contract.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="sales.contract.submitted_for_signature", entity_type="SalesContract", entity_id=str(contract.id), after={"status": contract.status})
        return response.Response(self.get_serializer(contract).data)

    @decorators.action(detail=True, methods=["post"])
    def activate(self, request, pk=None):
        contract = self.get_object()
        if contract.status != SalesContract.Status.PENDING_SIGNATURE:
            return response.Response({"detail": "只有待签署合同可以确认生效。"}, status=status.HTTP_409_CONFLICT)
        contract.status = SalesContract.Status.ACTIVE
        contract.signed_at = timezone.now()
        contract.activated_at = timezone.now()
        contract.save(update_fields=["status", "signed_at", "activated_at", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="sales.contract.activated", entity_type="SalesContract", entity_id=str(contract.id), after={"status": contract.status})
        return response.Response(self.get_serializer(contract).data)

    @decorators.action(detail=True, methods=["post"], url_path="link-order")
    def link_order(self, request, pk=None):
        contract = self.get_object()
        if contract.status not in [SalesContract.Status.DRAFT, SalesContract.Status.PENDING_SIGNATURE, SalesContract.Status.ACTIVE]:
            return response.Response({"detail": "当前合同状态不能关联订单。"}, status=status.HTTP_409_CONFLICT)
        try:
            order = SalesOrder.objects.get(pk=request.data.get("order"))
        except SalesOrder.DoesNotExist:
            return response.Response({"order": ["销售订单不存在。"]}, status=status.HTTP_400_BAD_REQUEST)
        if order.customer_id != contract.customer_id or order.currency != contract.currency:
            return response.Response({"order": ["订单客户或币种与合同不一致。"]}, status=status.HTTP_409_CONFLICT)
        link, created = SalesContractOrder.objects.get_or_create(contract=contract, order=order, defaults={"linked_by": request.user})
        if not created:
            return response.Response({"detail": "该订单已经关联到合同。"}, status=status.HTTP_409_CONFLICT)
        AuditEvent.objects.create(actor=request.user, action="sales.contract.order_linked", entity_type="SalesContract", entity_id=str(contract.id), after={"order": order.number})
        return response.Response(self.get_serializer(contract).data)

    @decorators.action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        contract = self.get_object()
        if contract.status != SalesContract.Status.ACTIVE:
            return response.Response({"detail": "只有履行中的合同可以完成。"}, status=status.HTTP_409_CONFLICT)
        blockers = SalesContractSerializer(contract, context={"request": request}).get_blockers(contract)
        if blockers:
            return response.Response({"detail": "合同尚不能完成。", "blockers": blockers}, status=status.HTTP_409_CONFLICT)
        contract.status = SalesContract.Status.COMPLETED
        contract.completed_at = timezone.now()
        contract.save(update_fields=["status", "completed_at", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="sales.contract.completed", entity_type="SalesContract", entity_id=str(contract.id), after={"status": contract.status})
        return response.Response(self.get_serializer(contract).data)

    @decorators.action(detail=True, methods=["post"])
    def terminate(self, request, pk=None):
        contract = self.get_object()
        reason = str(request.data.get("reason", "")).strip()
        if contract.status not in [SalesContract.Status.PENDING_SIGNATURE, SalesContract.Status.ACTIVE]:
            return response.Response({"detail": "当前合同状态不能终止。"}, status=status.HTTP_409_CONFLICT)
        if len(reason) < 3:
            return response.Response({"reason": ["终止原因至少需要3个字符。"]}, status=status.HTTP_400_BAD_REQUEST)
        contract.status = SalesContract.Status.TERMINATED
        contract.terminated_at = timezone.now()
        contract.termination_reason = reason
        contract.save(update_fields=["status", "terminated_at", "termination_reason", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="sales.contract.terminated", entity_type="SalesContract", entity_id=str(contract.id), after={"status": contract.status, "reason": reason})
        return response.Response(self.get_serializer(contract).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        contract = self.get_object()
        return FileResponse(build_contract_pdf(contract), as_attachment=True, filename=commercial_filename("CONTRACT", contract.number, contract.customer.name), content_type="application/pdf")


class CommercialInvoiceViewSet(viewsets.ModelViewSet):
    http_method_names = ["get", "put", "patch", "post", "head", "options"]
    queryset = CommercialInvoice.objects.select_related("quotation", "order", "customer").prefetch_related("lines__product").order_by("-issue_date", "-id")
    serializer_class = CommercialInvoiceSerializer

    @decorators.action(detail=True, methods=["post"])
    def finalize(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status != CommercialInvoice.Status.DRAFT:
            return response.Response({"detail": "只有商业发票草稿可以确认。"}, status=status.HTTP_409_CONFLICT)
        invoice.status = CommercialInvoice.Status.FINALIZED
        invoice.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(actor=request.user, action="sales.commercial_invoice.finalized", entity_type="CommercialInvoice", entity_id=str(invoice.id), after={"status": invoice.status})
        return response.Response(self.get_serializer(invoice).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        invoice = self.get_object()
        return FileResponse(build_commercial_invoice_pdf(invoice), as_attachment=True, filename=commercial_filename("COMMERCIAL_INVOICE", invoice.number, invoice.customer_name_snapshot), content_type="application/pdf")


class SalesInvoiceViewSet(viewsets.ModelViewSet):
    queryset = SalesInvoice.objects.select_related(
        "customer", "order", "delivery_note", "created_by", "reviewed_by", "issued_by", "sdi_prepared_by"
    ).prefetch_related("lines__product", "payment_allocations").order_by("-invoice_date", "-id")
    serializer_class = SalesInvoiceSerializer

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        invoices = SalesInvoice.objects.exclude(
            status=SalesInvoice.Status.CANCELLED
        ).prefetch_related("lines", "payment_allocations", "credit_allocations")
        date_from = request.query_params.get("date_from")
        date_to = request.query_params.get("date_to")
        if date_from:
            invoices = invoices.filter(invoice_date__gte=date_from)
        if date_to:
            invoices = invoices.filter(invoice_date__lte=date_to)
        today = date.today()
        currencies = {}
        totals = {"invoice_count": 0, "open_count": 0, "paid_count": 0, "overdue_count": 0}
        for invoice in invoices:
            row = currencies.setdefault(invoice.currency, {
                "currency": invoice.currency,
                "invoice_total": Decimal("0"), "outstanding": Decimal("0"),
                "overdue": Decimal("0"), "base_eur": Decimal("0"),
                "invoice_count": 0, "open_count": 0, "paid_count": 0, "overdue_count": 0,
            })
            row["invoice_count"] += 1
            totals["invoice_count"] += 1
            row["invoice_total"] += invoice.total
            row["base_eur"] += invoice.total * invoice.exchange_rate_to_eur
            is_open = invoice.status in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]
            is_overdue = bool(
                is_open and invoice.due_date and invoice.due_date < today and invoice.outstanding_amount > 0
            )
            if is_open:
                row["open_count"] += 1
                totals["open_count"] += 1
                row["outstanding"] += invoice.outstanding_amount
            if invoice.status == SalesInvoice.Status.PAID:
                row["paid_count"] += 1
                totals["paid_count"] += 1
            if is_overdue:
                row["overdue_count"] += 1
                totals["overdue_count"] += 1
                row["overdue"] += invoice.outstanding_amount
        amount_fields = ["invoice_total", "outstanding", "overdue", "base_eur"]
        rows = []
        for row in currencies.values():
            rows.append({
                **row,
                **{key: str(row[key].quantize(Decimal("0.01"))) for key in amount_fields},
            })
        return response.Response({
            "date_from": date_from or "", "date_to": date_to or "",
            **totals, "currencies": sorted(rows, key=lambda item: item["currency"]),
        })

    def _source_quantity_errors(self, invoice):
        from fulfillment.models import DeliveryNote
        errors = []
        if not invoice.order_id and not invoice.delivery_note_id:
            return errors
        if invoice.delivery_note_id:
            if invoice.delivery_note.status != DeliveryNote.Status.SHIPPED:
                return ["只能为已经确认发货的 DDT 开具发票。"]
            source = {line.id: line.quantity for line in invoice.delivery_note.lines.all()}
            prior = SalesInvoiceLine.objects.filter(
                delivery_note_line__delivery_note=invoice.delivery_note,
                invoice__status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID],
            ).exclude(invoice=invoice).values("delivery_note_line_id").annotate(total=Sum("quantity"))
            source_field = "delivery_note_line_id"
        else:
            source = {line.id: line.shipped_quantity for line in invoice.order.lines.all()}
            prior = SalesInvoiceLine.objects.filter(
                order_line__order=invoice.order,
                invoice__status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID],
            ).exclude(invoice=invoice).values("order_line_id").annotate(total=Sum("quantity"))
            source_field = "order_line_id"
        already = {row[source_field]: row["total"] for row in prior}
        current = {}
        for line in invoice.lines.all():
            if not line.product_id:
                errors.append("关联订单或DDT的发票明细必须选择商品。")
                continue
            source_id = line.delivery_note_line_id if invoice.delivery_note_id else line.order_line_id
            if not source_id:
                errors.append("发票明细缺少对应的DDT行或订单行。")
                continue
            current[source_id] = current.get(source_id, Decimal("0")) + line.quantity
        for source_id, quantity in current.items():
            remaining = source.get(source_id, Decimal("0")) - already.get(source_id, Decimal("0"))
            if quantity > remaining:
                errors.append(f"来源行 {source_id} 可开票数量为 {max(remaining, Decimal('0'))}，本次为 {quantity}。")
        return errors

    def _sync_order_invoice_status(self, order):
        if not order or order.status != SalesOrder.Status.SHIPPED:
            return
        invoiced = {
            row["order_line_id"]: row["total"] for row in SalesInvoiceLine.objects.filter(
                invoice__order=order,
                invoice__status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID],
            ).values("order_line_id").annotate(total=Sum("quantity"))
        }
        if all(invoiced.get(line.id, Decimal("0")) >= line.quantity for line in order.lines.all()):
            order.status = SalesOrder.Status.INVOICED
            order.save(update_fields=["status", "updated_at"])

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def review(self, request, pk=None):
        invoice = SalesInvoice.objects.select_for_update().get(pk=self.get_object().pk)
        if invoice.status != SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "只有草稿发票可以复核。"}, status=status.HTTP_409_CONFLICT)
        if invoice.reviewed_by_id:
            return response.Response({"detail": "发票已经复核。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser and invoice.created_by_id == request.user.id:
            return response.Response({"detail": "制单人不能复核本人创建的发票。"}, status=status.HTTP_409_CONFLICT)
        if not invoice.lines.exists():
            return response.Response({"detail": "发票至少需要一条明细。"}, status=status.HTTP_409_CONFLICT)
        invoice.reviewed_by = request.user
        invoice.reviewed_at = timezone.now()
        invoice.review_note = str(request.data.get("note", "")).strip()
        invoice.save(update_fields=["reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="finance.invoice.reviewed", entity_type="SalesInvoice",
            entity_id=str(invoice.pk), after={"review_note": invoice.review_note},
        )
        return response.Response(self.get_serializer(invoice).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def issue(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status != SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "只有草稿发票可以确认开具。"}, status=status.HTTP_409_CONFLICT)
        if not invoice.lines.exists():
            return response.Response({"detail": "发票至少需要一条明细。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser:
            if not invoice.reviewed_by_id:
                return response.Response({"detail": "发票须经财务主管复核后才能签发。"}, status=status.HTTP_409_CONFLICT)
            if request.user.id in {invoice.created_by_id, invoice.reviewed_by_id}:
                return response.Response({"detail": "签发人必须与制单人、复核人分离。"}, status=status.HTTP_409_CONFLICT)
        if not (invoice.customer.vat_number or invoice.customer.fiscal_code):
            return response.Response({"detail": "客户 VAT 税号或税务代码不能为空。"}, status=status.HTTP_409_CONFLICT)
        has_billing_address = bool(invoice.customer.billing_address) or invoice.customer.addresses.filter(
            address_type="billing", active=True
        ).exists()
        if not has_billing_address:
            return response.Response({"detail": "客户开票地址不能为空。"}, status=status.HTTP_409_CONFLICT)
        if not invoice.due_date:
            return response.Response({"detail": "发票到期日不能为空。"}, status=status.HTTP_409_CONFLICT)
        allowed_rates = {Decimal("0"), Decimal("4"), Decimal("5"), Decimal("10"), Decimal("22")}
        invalid_rates = sorted({line.vat_rate for line in invoice.lines.all() if line.vat_rate not in allowed_rates})
        if invalid_rates:
            return response.Response({"detail": f"存在未受控 VAT 税率：{', '.join(map(str, invalid_rates))}"}, status=status.HTTP_409_CONFLICT)
        errors = self._source_quantity_errors(invoice)
        if errors:
            return response.Response({"detail": "发票来源数量校验失败。", "errors": errors}, status=status.HTTP_409_CONFLICT)
        invoice.status = SalesInvoice.Status.ISSUED
        invoice.issued_by = request.user
        invoice.issued_at = timezone.now()
        invoice.save(update_fields=["status", "issued_by", "issued_at", "updated_at"])
        from finance.accounting import post_sales_invoice
        try:
            post_sales_invoice(invoice, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        from .invoice_documents import archive_invoice_document
        from .models import SalesInvoiceDocument
        archive_invoice_document(invoice, SalesInvoiceDocument.Kind.PDF, request.user)
        archive_invoice_document(invoice, SalesInvoiceDocument.Kind.XLSX, request.user)
        self._sync_order_invoice_status(invoice.order)
        AuditEvent.objects.create(
            actor=request.user, action="finance.invoice.issued", entity_type="SalesInvoice",
            entity_id=str(invoice.id), before={"status": SalesInvoice.Status.DRAFT}, after={"status": invoice.status},
        )
        return response.Response(self.get_serializer(invoice).data)

    @decorators.action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status != SalesInvoice.Status.DRAFT:
            return response.Response(
                {"detail": "正式发票不能直接取消；请通过贷项通知单更正。"},
                status=status.HTTP_409_CONFLICT,
            )
        if invoice.paid_amount > 0:
            return response.Response({"detail": "已有回款分配的发票不能取消。"}, status=status.HTTP_409_CONFLICT)
        if invoice.status == SalesInvoice.Status.PAID:
            return response.Response({"detail": "已结清发票不能取消。"}, status=status.HTTP_409_CONFLICT)
        before = invoice.status
        invoice.status = SalesInvoice.Status.CANCELLED
        invoice.save(update_fields=["status", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="finance.invoice.cancelled", entity_type="SalesInvoice",
            entity_id=str(invoice.id), before={"status": before}, after={"status": invoice.status, "reason": request.data.get("reason", "")},
        )
        return response.Response(self.get_serializer(invoice).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        from io import BytesIO
        from .invoice_documents import archive_invoice_document
        from .models import SalesInvoiceDocument
        invoice = self.get_object()
        if invoice.status == SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "草稿发票不能下载正式文件。"}, status=status.HTTP_409_CONFLICT)
        archive = archive_invoice_document(invoice, SalesInvoiceDocument.Kind.PDF, request.user)
        return FileResponse(BytesIO(bytes(archive.content)), as_attachment=True, filename=archive.filename, content_type=archive.content_type)

    @decorators.action(detail=True, methods=["get"], url_path="download-xlsx")
    def download_xlsx(self, request, pk=None):
        from io import BytesIO
        from .invoice_documents import archive_invoice_document
        from .models import SalesInvoiceDocument
        invoice = self.get_object()
        if invoice.status == SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "草稿发票不能下载正式文件。"}, status=status.HTTP_409_CONFLICT)
        archive = archive_invoice_document(invoice, SalesInvoiceDocument.Kind.XLSX, request.user)
        return FileResponse(BytesIO(bytes(archive.content)), as_attachment=True, filename=archive.filename, content_type=archive.content_type)

    @decorators.action(detail=True, methods=["post"], url_path="prepare-sdi")
    def prepare_sdi(self, request, pk=None):
        from django.core.exceptions import ValidationError
        from .fatturapa import archive_fatturapa_xml
        invoice = self.get_object()
        if invoice.status not in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID, SalesInvoice.Status.PAID]:
            return response.Response({"detail": "只有已开具发票可以准备 SDI 发送。"}, status=status.HTTP_409_CONFLICT)
        if invoice.sdi_status in [
            SalesInvoice.SdiStatus.READY,
            SalesInvoice.SdiStatus.SENT,
            SalesInvoice.SdiStatus.DELIVERED,
        ]:
            return response.Response(
                {"detail": "该发票已有进行中或已完成的 SDI 流程，不能重复准备。"},
                status=status.HTTP_409_CONFLICT,
            )
        if not request.user.is_superuser and invoice.issued_by_id == request.user.id:
            return response.Response({"detail": "发票签发人不能同时准备 SDI 提交。"}, status=status.HTTP_409_CONFLICT)
        try:
            archive = archive_fatturapa_xml(invoice, request.user)
        except ValidationError as exc:
            return response.Response(exc.message_dict, status=status.HTTP_409_CONFLICT)
        job = prepare_outbound_job(
            connector="sdi", operation="submit_sales_invoice", entity=invoice, user=request.user,
            payload={
                "invoice_number": invoice.number,
                "customer_id": invoice.customer_id,
                "total": str(invoice.total),
                "fiscal_xml": {
                    "archive_id": archive.pk,
                    "filename": archive.filename,
                    "sha256": archive.sha256,
                    "version": archive.version,
                },
            },
        )
        invoice.sdi_status = SalesInvoice.SdiStatus.READY
        invoice.sdi_prepared_by = request.user
        invoice.sdi_external_id = ""
        invoice.sdi_last_error = ""
        invoice.sdi_submitted_at = None
        invoice.sdi_receipt_at = None
        invoice.save(update_fields=[
            "sdi_status", "sdi_prepared_by", "sdi_external_id", "sdi_last_error",
            "sdi_submitted_at", "sdi_receipt_at", "updated_at",
        ])
        return response.Response(IntegrationJobSerializer(job).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"], url_path="prepare-email")
    def prepare_email(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status == SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "草稿发票不能准备对外邮件。"}, status=status.HTTP_409_CONFLICT)
        if not invoice.customer.email:
            return response.Response({"detail": "客户未维护普通收件邮箱，不能准备发票邮件。"}, status=status.HTTP_409_CONFLICT)
        from .invoice_documents import archive_invoice_document
        from .models import SalesInvoiceDocument
        pdf = archive_invoice_document(invoice, SalesInvoiceDocument.Kind.PDF, request.user)
        xlsx = archive_invoice_document(invoice, SalesInvoiceDocument.Kind.XLSX, request.user)
        email = prepare_outbound_email(
            entity=invoice, user=request.user, recipient=invoice.customer.email,
            subject=f"Invoice {invoice.number}",
            body=f"Dear {invoice.customer.name},\n\nPlease find attached invoice {invoice.number}.\n",
            document_number=invoice.number, operation="send_sales_invoice",
            attachments=[
                {"archive_type": "sales_invoice_document", "archive_id": pdf.pk, "label": pdf.filename, "sha256": pdf.sha256},
                {"archive_type": "sales_invoice_document", "archive_id": xlsx.pk, "label": xlsx.filename, "sha256": xlsx.sha256},
            ],
        )
        return response.Response(IntegrationJobSerializer(email.integration_job).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["get"], url_path="download-fatturapa-xml")
    def download_fatturapa_xml(self, request, pk=None):
        from io import BytesIO
        from django.core.exceptions import ValidationError
        from .fatturapa import archive_fatturapa_xml
        invoice = self.get_object()
        if invoice.status == SalesInvoice.Status.DRAFT:
            return response.Response({"detail": "草稿发票不能生成正式 FatturaPA XML。"}, status=status.HTTP_409_CONFLICT)
        try:
            archive = archive_fatturapa_xml(invoice, request.user)
        except ValidationError as exc:
            return response.Response(exc.message_dict, status=status.HTTP_409_CONFLICT)
        return FileResponse(
            BytesIO(bytes(archive.content)), as_attachment=True,
            filename=archive.filename, content_type="application/xml",
        )


class PaymentReceiptViewSet(viewsets.ModelViewSet):
    queryset = PaymentReceipt.objects.select_related(
        "customer", "contract", "order", "proforma"
    ).prefetch_related("allocations__invoice").order_by("-payment_date", "-id")
    serializer_class = PaymentReceiptSerializer

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        from .receipt_documents import build_payment_receipt_pdf

        receipt = self.get_object()
        if receipt.status not in [PaymentReceipt.Status.POSTED, PaymentReceipt.Status.REVERSED]:
            return response.Response(
                {"detail": "只有已入账或已冲销回款可以生成正式收款凭证。"},
                status=status.HTTP_409_CONFLICT,
            )
        return FileResponse(
            build_payment_receipt_pdf(receipt), as_attachment=True,
            filename=f"PAYMENT-RECEIPT-{receipt.number}.pdf", content_type="application/pdf",
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def allocate(self, request, pk=None):
        receipt = PaymentReceipt.objects.select_for_update().get(pk=self.get_object().pk)
        if receipt.status != PaymentReceipt.Status.POSTED:
            return response.Response({"detail": "只有已入账回款可以核销。"}, status=status.HTTP_409_CONFLICT)
        allocations = request.data.get("allocations") or []
        if not allocations:
            return response.Response({"allocations": ["至少需要一条核销明细。"]}, status=status.HTTP_400_BAD_REQUEST)
        requested = sum((Decimal(str(item.get("amount") or 0)) for item in allocations), Decimal("0"))
        if requested <= 0 or requested > receipt.unallocated_amount:
            return response.Response({"allocations": ["核销金额必须大于零且不能超过未分配余额。"]}, status=status.HTTP_400_BAD_REQUEST)
        invoice_ids = [item.get("invoice") for item in allocations]
        if len(invoice_ids) != len(set(invoice_ids)):
            return response.Response({"allocations": ["同一张发票不能重复。"]}, status=status.HTTP_400_BAD_REQUEST)
        invoices = {item.id: item for item in SalesInvoice.objects.select_for_update().filter(pk__in=invoice_ids)}
        if len(invoices) != len(invoice_ids):
            return response.Response({"allocations": ["存在无效发票。"]}, status=status.HTTP_400_BAD_REQUEST)
        created = []
        for item in allocations:
            invoice = invoices[item["invoice"]]
            amount = Decimal(str(item["amount"]))
            if invoice.customer_id != receipt.customer_id or invoice.currency != receipt.currency:
                return response.Response({"allocations": [f"发票 {invoice.number} 的客户或币种不匹配。"]}, status=status.HTTP_409_CONFLICT)
            if invoice.status not in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]:
                return response.Response({"allocations": [f"发票 {invoice.number} 当前不能核销。"]}, status=status.HTTP_409_CONFLICT)
            if amount <= 0 or amount > invoice.outstanding_amount:
                return response.Response({"allocations": [f"发票 {invoice.number} 的核销金额超过未收余额。"]}, status=status.HTTP_409_CONFLICT)
            allocation, was_created = PaymentAllocation.objects.get_or_create(
                receipt=receipt, invoice=invoice, defaults={"amount": amount}
            )
            if not was_created:
                return response.Response({"allocations": [f"回款已核销到发票 {invoice.number}。"]}, status=status.HTTP_409_CONFLICT)
            created.append(allocation)
        for invoice in invoices.values():
            sync_invoice_payment_status(invoice)
        AuditEvent.objects.create(
            actor=request.user, action="finance.receipt.allocated", entity_type="PaymentReceipt",
            entity_id=str(receipt.id), after={"amount": str(requested), "invoices": invoice_ids},
        )
        return response.Response(self.get_serializer(receipt).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def unallocate(self, request, pk=None):
        receipt = PaymentReceipt.objects.select_for_update().get(pk=self.get_object().pk)
        if receipt.status != PaymentReceipt.Status.POSTED:
            return response.Response({"detail": "只有已入账回款可以反核销。"}, status=status.HTTP_409_CONFLICT)
        allocation_id = request.data.get("allocation")
        try:
            allocation = receipt.allocations.select_related("invoice").get(pk=allocation_id)
        except PaymentAllocation.DoesNotExist:
            return response.Response({"allocation": ["核销记录不存在。"]}, status=status.HTTP_400_BAD_REQUEST)
        draft_commission_lines = allocation.commission_lines.filter(settlement__status="draft")
        released_drafts = list(draft_commission_lines.values_list("settlement__number", flat=True))
        if released_drafts:
            draft_commission_lines.delete()
        active_commission_lines = allocation.commission_lines.exclude(
            settlement__status__in=["draft", "reversed"]
        ).select_related("settlement")
        if active_commission_lines.exists():
            settlements = ", ".join(
                active_commission_lines.values_list("settlement__number", flat=True).distinct()
            )
            return response.Response(
                {"detail": f"该核销已进入佣金结算 {settlements}；请先冲销对应佣金结算后再反核销。"},
                status=status.HTTP_409_CONFLICT,
            )
        invoice = allocation.invoice
        before = str(allocation.amount)
        allocation.delete()
        sync_invoice_payment_status(invoice)
        AuditEvent.objects.create(
            actor=request.user, action="finance.receipt.unallocated", entity_type="PaymentReceipt",
            entity_id=str(receipt.id), after={
                "invoice": invoice.number, "amount": before,
                "released_draft_commission_settlements": released_drafts,
            },
        )
        return response.Response(self.get_serializer(receipt).data)

    @decorators.action(detail=False, methods=["get"])
    def summary(self, request):
        invoices = SalesInvoice.objects.exclude(status__in=[SalesInvoice.Status.DRAFT, SalesInvoice.Status.CANCELLED]).select_related("customer").prefetch_related("lines", "payment_allocations", "credit_allocations")
        customers = {}
        for invoice in invoices:
            row = customers.setdefault((invoice.customer_id, invoice.currency), {
                "customer": invoice.customer_id, "customer_code": invoice.customer.code,
                "customer_name": invoice.customer.name, "currency": invoice.currency,
                "invoice_total": Decimal("0"), "paid": Decimal("0"), "credited": Decimal("0"),
                "outstanding": Decimal("0"), "overdue": Decimal("0"), "invoice_count": 0,
            })
            row["invoice_total"] += invoice.total; row["paid"] += invoice.paid_amount
            row["credited"] += invoice.credited_amount; row["outstanding"] += invoice.outstanding_amount
            row["invoice_count"] += 1
            if invoice.due_date and invoice.due_date < date.today(): row["overdue"] += invoice.outstanding_amount
        for row in customers.values():
            for key in ["invoice_total", "paid", "credited", "outstanding", "overdue"]: row[key] = str(row[key])
        return response.Response({"customers": list(customers.values())})

    @decorators.action(detail=False, methods=["get"])
    def aging(self, request):
        today = date.today()
        bucket_names = ["missing_due_date", "current", "1_30", "31_60", "61_90", "over_90"]
        buckets_by_currency = {}
        rows = []
        invoices = SalesInvoice.objects.filter(status__in=[SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]).select_related("customer").prefetch_related("lines", "payment_allocations", "credit_allocations")
        for invoice in invoices:
            outstanding = invoice.outstanding_amount
            if outstanding <= 0:
                continue
            days = (today - invoice.due_date).days if invoice.due_date else None
            bucket = (
                "missing_due_date" if days is None else
                "current" if days <= 0 else
                "1_30" if days <= 30 else
                "31_60" if days <= 60 else
                "61_90" if days <= 90 else "over_90"
            )
            currency_buckets = buckets_by_currency.setdefault(
                invoice.currency, {name: Decimal("0") for name in bucket_names}
            )
            currency_buckets[bucket] += outstanding
            rows.append({
                "invoice": invoice.id, "number": invoice.number, "customer": invoice.customer_id,
                "customer_name": invoice.customer.name, "due_date": invoice.due_date,
                "days_overdue": max(days, 0) if days is not None else None,
                "bucket": bucket, "outstanding": str(outstanding), "currency": invoice.currency,
            })
        serialized_buckets = {
            currency: {key: str(value) for key, value in values.items()}
            for currency, values in buckets_by_currency.items()
        }
        return response.Response({"as_of": today, "buckets_by_currency": serialized_buckets, "rows": rows})

    @decorators.action(detail=False, methods=["get"], url_path="customer-statement")
    def customer_statement(self, request):
        """Return a currency-specific customer ledger without double counting settlements.

        Invoices are debits. Receipts and issued credit notes are credits. Refunds are
        debits because money returned to the customer consumes an existing credit.
        Payment allocations are deliberately not separate ledger entries: the receipt
        already records the cash movement and adding allocations again would reduce the
        balance twice.
        """
        customer_id = request.query_params.get("customer")
        currency = str(request.query_params.get("currency") or "EUR").upper()
        date_from_raw = request.query_params.get("date_from")
        date_to_raw = request.query_params.get("date_to")
        if not customer_id:
            return response.Response({"customer": ["请选择客户。"]}, status=status.HTTP_400_BAD_REQUEST)
        if currency not in {"EUR", "USD", "CNY"}:
            return response.Response({"currency": ["币种必须是 EUR、USD 或 CNY。"]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            date_from = date.fromisoformat(date_from_raw) if date_from_raw else None
            date_to = date.fromisoformat(date_to_raw) if date_to_raw else date.today()
        except ValueError:
            return response.Response({"date": ["日期格式必须为 YYYY-MM-DD。"]}, status=status.HTTP_400_BAD_REQUEST)
        if date_from and date_from > date_to:
            return response.Response({"date_from": ["开始日期不能晚于结束日期。"]}, status=status.HTTP_400_BAD_REQUEST)

        entries = []
        invoices = SalesInvoice.objects.filter(
            customer_id=customer_id, currency=currency,
        ).exclude(status__in=[SalesInvoice.Status.DRAFT, SalesInvoice.Status.CANCELLED]).prefetch_related("lines")
        for invoice in invoices:
            entries.append({
                "date": invoice.invoice_date,
                "number": invoice.number,
                "kind": "invoice",
                "description": "销售发票",
                "debit": invoice.total,
                "credit": Decimal("0"),
                "status": invoice.status,
                "source_id": invoice.id,
            })
        receipts = PaymentReceipt.objects.filter(
            customer_id=customer_id, currency=currency, status=PaymentReceipt.Status.POSTED,
        )
        for receipt in receipts:
            entries.append({
                "date": receipt.payment_date,
                "number": receipt.number,
                "kind": "receipt",
                "description": "客户回款",
                "debit": Decimal("0"),
                "credit": receipt.amount,
                "status": "allocated" if receipt.unallocated_amount <= 0 else "partially_unallocated",
                "source_id": receipt.id,
            })
        credit_notes = CreditNote.objects.filter(
            customer_id=customer_id, currency=currency,
        ).exclude(status__in=[CreditNote.Status.DRAFT, CreditNote.Status.CANCELLED]).prefetch_related("lines")
        for credit_note in credit_notes:
            entries.append({
                "date": credit_note.issue_date,
                "number": credit_note.number,
                "kind": "credit_note",
                "description": "贷项通知单",
                "debit": Decimal("0"),
                "credit": credit_note.total,
                "status": credit_note.status,
                "source_id": credit_note.id,
            })
        refunds = PaymentRefund.objects.filter(
            customer_id=customer_id, currency=currency, status=PaymentRefund.Status.PAID
        )
        for refund in refunds:
            entries.append({
                "date": refund.refund_date,
                "number": refund.number,
                "kind": "refund",
                "description": "客户退款",
                "debit": refund.amount,
                "credit": Decimal("0"),
                "status": "posted",
                "source_id": refund.id,
            })

        entries.sort(key=lambda item: (item["date"], item["kind"], item["number"]))
        opening_balance = sum(
            (item["debit"] - item["credit"] for item in entries if date_from and item["date"] < date_from),
            Decimal("0"),
        )
        period_entries = [
            item for item in entries
            if (not date_from or item["date"] >= date_from) and item["date"] <= date_to
        ]
        running_balance = opening_balance
        serialized_entries = []
        for item in period_entries:
            running_balance += item["debit"] - item["credit"]
            serialized_entries.append({
                **item,
                "date": item["date"].isoformat(),
                "debit": str(item["debit"]),
                "credit": str(item["credit"]),
                "balance": str(running_balance),
            })
        period_debit = sum((item["debit"] for item in period_entries), Decimal("0"))
        period_credit = sum((item["credit"] for item in period_entries), Decimal("0"))
        customer = invoices.first().customer if invoices.exists() else receipts.first().customer if receipts.exists() else credit_notes.first().customer if credit_notes.exists() else refunds.first().customer if refunds.exists() else None
        if customer is None:
            from catalog.models import Customer
            customer = Customer.objects.filter(pk=customer_id).first()
        if customer is None:
            return response.Response({"customer": ["客户不存在。"]}, status=status.HTTP_404_NOT_FOUND)
        return response.Response({
            "customer": customer.id,
            "customer_code": customer.code,
            "customer_name": customer.name,
            "currency": currency,
            "date_from": date_from,
            "date_to": date_to,
            "opening_balance": str(opening_balance),
            "period_debit": str(period_debit),
            "period_credit": str(period_credit),
            "closing_balance": str(opening_balance + period_debit - period_credit),
            "entries": serialized_entries,
        })

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        return response.Response(
            {"detail": "回款记录不能删除；如需更正，请使用冲销流程。"},
            status=status.HTTP_409_CONFLICT,
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def review(self, request, pk=None):
        from django.utils import timezone
        receipt = PaymentReceipt.objects.select_for_update().get(pk=self.get_object().pk)
        if receipt.status != PaymentReceipt.Status.DRAFT:
            return response.Response({"detail": "只有草稿回款可以复核。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser and receipt.created_by_id == request.user.id:
            return response.Response({"detail": "制单人与复核人必须分离。"}, status=status.HTTP_409_CONFLICT)
        receipt.status = PaymentReceipt.Status.REVIEWED
        receipt.reviewed_by = request.user
        receipt.reviewed_at = timezone.now()
        receipt.save(update_fields=["status", "reviewed_by", "reviewed_at", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="finance.receipt.reviewed", entity_type="PaymentReceipt",
            entity_id=str(receipt.id), after={"status": receipt.status},
        )
        return response.Response(self.get_serializer(receipt).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def post(self, request, pk=None):
        from django.utils import timezone
        from finance.models import CashbookEntry
        from finance.accounting import post_payment_receipt
        receipt = PaymentReceipt.objects.select_for_update().get(pk=self.get_object().pk)
        if receipt.status != PaymentReceipt.Status.REVIEWED:
            return response.Response({"detail": "只有已复核回款可以入账。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser and receipt.reviewed_by_id == request.user.id:
            return response.Response({"detail": "复核人与出纳入账人必须分离。"}, status=status.HTTP_409_CONFLICT)
        receipt.status = PaymentReceipt.Status.POSTED
        receipt.posted_by = request.user
        receipt.posted_at = timezone.now()
        receipt.save(update_fields=["status", "posted_by", "posted_at", "updated_at"])
        CashbookEntry.objects.get_or_create(
            number=f"CB-{receipt.number}",
            defaults={
                "entry_date": receipt.payment_date, "entry_type": CashbookEntry.EntryType.RECEIPT,
                "account_name": receipt.method, "counterparty": receipt.customer.name,
                "amount": receipt.amount, "currency": receipt.currency,
                "reference_type": "PaymentReceipt", "reference_id": str(receipt.pk),
                "description": receipt.reference, "posted": True, "created_by": request.user,
            },
        )
        try:
            post_payment_receipt(receipt, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        AuditEvent.objects.create(
            actor=request.user, action="finance.receipt.posted", entity_type="PaymentReceipt",
            entity_id=str(receipt.id), after={"status": receipt.status},
        )
        return response.Response(self.get_serializer(receipt).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reverse(self, request, pk=None):
        from django.utils import timezone
        from finance.models import CashbookEntry
        receipt = PaymentReceipt.objects.select_for_update().get(pk=self.get_object().pk)
        if receipt.status != PaymentReceipt.Status.POSTED:
            return response.Response({"detail": "只有已入账回款可以冲销。"}, status=status.HTTP_409_CONFLICT)
        if not request.user.is_superuser and receipt.posted_by_id == request.user.id:
            return response.Response({"detail": "出纳入账人与冲销审批人必须分离。"}, status=status.HTTP_409_CONFLICT)
        if receipt.refunds.exists():
            return response.Response({"detail": "已有退款记录的回款不能直接冲销。"}, status=status.HTTP_409_CONFLICT)
        invoices = list({allocation.invoice for allocation in receipt.allocations.select_related("invoice")})
        receipt.allocations.all().delete()
        receipt.status = PaymentReceipt.Status.REVERSED
        receipt.reversed_by = request.user
        receipt.reversed_at = timezone.now()
        receipt.save(update_fields=["status", "reversed_by", "reversed_at", "updated_at"])
        CashbookEntry.objects.get_or_create(
            number=f"CB-REV-{receipt.number}",
            defaults={
                "entry_date": date.today(), "entry_type": CashbookEntry.EntryType.ADJUSTMENT,
                "account_name": receipt.method, "counterparty": receipt.customer.name,
                "amount": receipt.amount, "currency": receipt.currency,
                "reference_type": "PaymentReceiptReversal", "reference_id": str(receipt.pk),
                "description": request.data.get("reason", "回款冲销"), "posted": True,
                "created_by": request.user,
            },
        )
        for invoice in invoices:
            sync_invoice_payment_status(invoice)
        sync_proforma_payment_status(receipt.proforma)
        AuditEvent.objects.create(
            actor=request.user, action="finance.receipt.reversed", entity_type="PaymentReceipt",
            entity_id=str(receipt.id), after={"status": receipt.status, "reason": request.data.get("reason", "")},
        )
        return response.Response(self.get_serializer(receipt).data)


class CreditNoteViewSet(viewsets.ModelViewSet):
    queryset = CreditNote.objects.select_related(
        "customer", "sales_return", "invoice", "order"
    ).prefetch_related("lines__product", "allocations__invoice", "refunds").order_by("-issue_date", "-id")
    serializer_class = CreditNoteSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]

    @decorators.action(detail=False, methods=["post"], url_path="from-return")
    @transaction.atomic
    def from_return(self, request):
        from inventory.models import SalesReturn
        return_id = request.data.get("sales_return")
        number = str(request.data.get("number") or "").strip()
        if not number:
            return response.Response({"number": ["贷项通知单号不能为空。"]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            sales_return = SalesReturn.objects.select_for_update(of=("self",)).select_related(
                "customer", "sales_order", "sales_invoice"
            ).prefetch_related("lines__product", "lines__invoice_line").get(pk=return_id)
        except SalesReturn.DoesNotExist:
            return response.Response({"sales_return": ["销售退货单不存在。"]}, status=status.HTTP_400_BAD_REQUEST)
        if sales_return.source_type != SalesReturn.SourceType.ERP_INVOICE:
            return response.Response({"detail": "零售平台或门店退货不得重复生成内部贷项通知单。"}, status=status.HTTP_409_CONFLICT)
        if sales_return.status not in [SalesReturn.Status.INSPECTED, SalesReturn.Status.COMPLETED]:
            return response.Response({"detail": "只有质检完成的 ERP 发票退货单可以生成贷项通知单。"}, status=status.HTTP_409_CONFLICT)
        if not sales_return.sales_invoice_id or not sales_return.sales_order_id:
            return response.Response({"detail": "退货单缺少原订单或原发票。"}, status=status.HTTP_409_CONFLICT)
        if CreditNote.objects.filter(sales_return=sales_return).exists():
            return response.Response({"detail": "该退货单已经生成贷项通知单。"}, status=status.HTTP_409_CONFLICT)
        lines = list(sales_return.lines.all())
        if not lines or any(not line.invoice_line_id for line in lines):
            return response.Response({"detail": "退货明细必须全部关联原发票行。"}, status=status.HTTP_409_CONFLICT)
        credit_note = CreditNote.objects.create(
            number=number,
            customer=sales_return.customer,
            sales_return=sales_return,
            invoice=sales_return.sales_invoice,
            order=sales_return.sales_order,
            issue_date=request.data.get("issue_date") or date.today(),
            currency=sales_return.sales_invoice.currency,
            reason=sales_return.reason,
            notes=request.data.get("notes", ""),
            created_by=request.user,
        )
        CreditNoteLine.objects.bulk_create([
            CreditNoteLine(
                credit_note=credit_note,
                return_line=line,
                invoice_line=line.invoice_line,
                product=line.product,
                description=line.invoice_line.description,
                quantity=line.quantity,
                unit_price=line.invoice_line.unit_price,
                discount_percent=line.invoice_line.discount_percent,
                vat_rate=line.invoice_line.vat_rate,
            ) for line in lines
        ])
        AuditEvent.objects.create(
            actor=request.user, action="finance.credit_note.created", entity_type="CreditNote",
            entity_id=str(credit_note.id), after={"number": credit_note.number, "return": sales_return.number},
        )
        return response.Response(self.get_serializer(credit_note).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def issue(self, request, pk=None):
        credit_note = CreditNote.objects.select_for_update().get(pk=self.get_object().pk)
        if credit_note.status != CreditNote.Status.DRAFT:
            return response.Response({"detail": "只有草稿贷项通知单可以开具。"}, status=status.HTTP_409_CONFLICT)
        if not credit_note.lines.exists():
            return response.Response({"detail": "贷项通知单没有明细。"}, status=status.HTTP_409_CONFLICT)
        invoice = SalesInvoice.objects.select_for_update().get(pk=credit_note.invoice_id)
        apply_amount = min(credit_note.total, invoice.outstanding_amount)
        if apply_amount > 0:
            CreditNoteAllocation.objects.create(credit_note=credit_note, invoice=invoice, amount=apply_amount)
        credit_note.status = (
            CreditNote.Status.SETTLED if credit_note.available_amount <= 0 else
            CreditNote.Status.PARTIALLY_SETTLED if apply_amount > 0 else CreditNote.Status.ISSUED
        )
        credit_note.issued_at = timezone.now()
        credit_note.save(update_fields=["status", "issued_at", "updated_at"])
        from finance.accounting import post_credit_note
        try:
            post_credit_note(credit_note, request.user)
        except ValueError as exc:
            transaction.set_rollback(True)
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        sync_invoice_payment_status(invoice)
        AuditEvent.objects.create(
            actor=request.user, action="finance.credit_note.issued", entity_type="CreditNote",
            entity_id=str(credit_note.id), after={"status": credit_note.status, "applied": str(apply_amount)},
        )
        return response.Response(self.get_serializer(credit_note).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def cancel(self, request, pk=None):
        credit_note = CreditNote.objects.select_for_update().get(pk=self.get_object().pk)
        if credit_note.status != CreditNote.Status.DRAFT:
            return response.Response({"detail": "只有未开具的草稿贷项通知单可以取消。"}, status=status.HTTP_409_CONFLICT)
        credit_note.status = CreditNote.Status.CANCELLED
        credit_note.cancelled_at = timezone.now()
        credit_note.save(update_fields=["status", "cancelled_at", "updated_at"])
        return response.Response(self.get_serializer(credit_note).data)

    @decorators.action(detail=True, methods=["get"], url_path="download-pdf")
    def download_pdf(self, request, pk=None):
        credit_note = self.get_object()
        return FileResponse(
            build_credit_note_pdf(credit_note), as_attachment=True,
            filename=commercial_filename("CREDIT_NOTE", credit_note.number, credit_note.customer.name),
            content_type="application/pdf",
        )

    @decorators.action(detail=True, methods=["post"], url_path="prepare-sdi")
    def prepare_sdi(self, request, pk=None):
        from django.core.exceptions import ValidationError
        from .fatturapa import archive_fatturapa_xml
        credit_note = self.get_object()
        if credit_note.status not in [
            CreditNote.Status.ISSUED, CreditNote.Status.PARTIALLY_SETTLED, CreditNote.Status.SETTLED,
        ]:
            return response.Response(
                {"detail": "只有已开具贷项通知单可以准备 SDI 发送。"}, status=status.HTTP_409_CONFLICT
            )
        if credit_note.sdi_status in [
            SalesInvoice.SdiStatus.READY,
            SalesInvoice.SdiStatus.SENT,
            SalesInvoice.SdiStatus.DELIVERED,
        ]:
            return response.Response(
                {"detail": "该贷项通知单已有进行中或已完成的 SDI 流程，不能重复准备。"},
                status=status.HTTP_409_CONFLICT,
            )
        try:
            archive = archive_fatturapa_xml(credit_note, request.user)
        except ValidationError as exc:
            return response.Response(exc.message_dict, status=status.HTTP_409_CONFLICT)
        job = prepare_outbound_job(
            connector="sdi", operation="submit_credit_note", entity=credit_note, user=request.user,
            payload={
                "credit_note_number": credit_note.number,
                "original_invoice_number": credit_note.invoice.number,
                "original_invoice_date": str(credit_note.invoice.invoice_date),
                "customer_id": credit_note.customer_id,
                "total": str(credit_note.total),
                "fiscal_xml": {
                    "archive_id": archive.pk,
                    "filename": archive.filename,
                    "sha256": archive.sha256,
                    "version": archive.version,
                },
            },
        )
        credit_note.sdi_status = SalesInvoice.SdiStatus.READY
        credit_note.sdi_external_id = ""
        credit_note.sdi_last_error = ""
        credit_note.sdi_submitted_at = None
        credit_note.sdi_receipt_at = None
        credit_note.save(update_fields=[
            "sdi_status", "sdi_external_id", "sdi_last_error",
            "sdi_submitted_at", "sdi_receipt_at", "updated_at",
        ])
        return response.Response(IntegrationJobSerializer(job).data, status=status.HTTP_201_CREATED)

    @decorators.action(detail=True, methods=["get"], url_path="download-fatturapa-xml")
    def download_fatturapa_xml(self, request, pk=None):
        from io import BytesIO
        from django.core.exceptions import ValidationError
        from .fatturapa import archive_fatturapa_xml
        credit_note = self.get_object()
        if credit_note.status == CreditNote.Status.DRAFT:
            return response.Response({"detail": "草稿贷项通知单不能生成正式 FatturaPA XML。"}, status=status.HTTP_409_CONFLICT)
        try:
            archive = archive_fatturapa_xml(credit_note, request.user)
        except ValidationError as exc:
            return response.Response(exc.message_dict, status=status.HTTP_409_CONFLICT)
        return FileResponse(
            BytesIO(bytes(archive.content)), as_attachment=True,
            filename=archive.filename, content_type="application/xml",
        )

    @decorators.action(detail=True, methods=["get"])
    def printable(self, request, pk=None):
        return TemplateResponse(request, "documents/credit_note.html", {"credit_note": self.get_object()})


class PaymentRefundViewSet(viewsets.ModelViewSet):
    queryset = PaymentRefund.objects.select_related("customer", "receipt", "credit_note").order_by("-refund_date", "-id")
    serializer_class = PaymentRefundSerializer
    http_method_names = ["get", "post", "head", "options"]

    def perform_create(self, serializer):
        item = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user, action="payment_refund.request", entity_type="PaymentRefund",
            entity_id=str(item.pk), after={"number": item.number, "amount": str(item.amount), "status": item.status},
        )

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def approve(self, request, pk=None):
        item = PaymentRefund.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRefund.Status.REQUESTED:
            return response.Response({"detail": "只有待审批退款可以批准。"}, status=status.HTTP_409_CONFLICT)
        if item.created_by_id == request.user.id and not request.user.is_superuser:
            return response.Response({"detail": "退款申请人不能审批自己的申请。"}, status=status.HTTP_403_FORBIDDEN)
        item.status = PaymentRefund.Status.APPROVED
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = str(request.data.get("review_note", "")).strip()
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_refund.approve", entity_type="PaymentRefund",
            entity_id=str(item.pk), after={"status": item.status, "note": item.review_note},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reject(self, request, pk=None):
        item = PaymentRefund.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRefund.Status.REQUESTED:
            return response.Response({"detail": "只有待审批退款可以驳回。"}, status=status.HTTP_409_CONFLICT)
        note = str(request.data.get("review_note", "")).strip()
        if not note:
            return response.Response({"detail": "驳回原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        item.status = PaymentRefund.Status.REJECTED
        item.reviewed_by = request.user
        item.reviewed_at = timezone.now()
        item.review_note = note
        item.save(update_fields=["status", "reviewed_by", "reviewed_at", "review_note", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_refund.reject", entity_type="PaymentRefund",
            entity_id=str(item.pk), after={"status": item.status, "note": note},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def pay(self, request, pk=None):
        from finance.accounting import post_payment_refund
        from finance.models import CashbookEntry

        item = PaymentRefund.objects.select_for_update(of=("self",)).select_related("customer", "receipt", "credit_note").get(
            pk=self.get_object().pk
        )
        if item.status not in [PaymentRefund.Status.APPROVED, PaymentRefund.Status.FAILED]:
            return response.Response({"detail": "只有已批准或付款失败的退款可以执行付款。"}, status=status.HTTP_409_CONFLICT)
        reference = str(request.data.get("reference") or item.reference).strip()
        if not reference:
            return response.Response({"detail": "实际退款的银行或现金凭证号不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        item.reference = reference
        try:
            journal = post_payment_refund(item, request.user)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        CashbookEntry.objects.get_or_create(
            number=f"CB-{item.number}",
            defaults={
                "entry_date": item.refund_date, "entry_type": CashbookEntry.EntryType.PAYMENT,
                "account_name": item.method, "counterparty": item.customer.name, "amount": item.amount,
                "currency": item.currency, "exchange_rate_to_eur": journal.exchange_rate_to_eur,
                "reference_type": "PaymentRefund", "reference_id": str(item.pk),
                "description": reference, "posted": True, "created_by": request.user,
            },
        )
        item.status = PaymentRefund.Status.PAID
        item.paid_by = request.user
        item.paid_at = timezone.now()
        item.failure_reason = ""
        item.save(update_fields=[
            "status", "reference", "paid_by", "paid_at", "failure_reason", "exchange_rate_to_eur", "updated_at"
        ])
        self._sync_source(item)
        AuditEvent.objects.create(
            actor=request.user, action="payment_refund.pay", entity_type="PaymentRefund", entity_id=str(item.pk),
            after={"status": item.status, "reference": reference, "journal": journal.number},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def fail(self, request, pk=None):
        item = PaymentRefund.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRefund.Status.APPROVED:
            return response.Response({"detail": "只有已批准退款可以登记付款失败。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"detail": "失败原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        item.status = PaymentRefund.Status.FAILED
        item.failure_reason = reason
        item.save(update_fields=["status", "failure_reason", "updated_at"])
        AuditEvent.objects.create(
            actor=request.user, action="payment_refund.fail", entity_type="PaymentRefund",
            entity_id=str(item.pk), after={"status": item.status, "reason": reason},
        )
        return response.Response(self.get_serializer(item).data)

    @decorators.action(detail=True, methods=["post"])
    @transaction.atomic
    def reverse(self, request, pk=None):
        from finance.accounting import reverse_payment_refund
        from finance.models import CashbookEntry

        item = PaymentRefund.objects.select_for_update().get(pk=self.get_object().pk)
        if item.status != PaymentRefund.Status.PAID:
            return response.Response({"detail": "只有已支付退款可以冲销。"}, status=status.HTTP_409_CONFLICT)
        reason = str(request.data.get("reason", "")).strip()
        if not reason:
            return response.Response({"detail": "冲销原因不能为空。"}, status=status.HTTP_400_BAD_REQUEST)
        original_cash = CashbookEntry.objects.filter(
            reference_type="PaymentRefund", reference_id=str(item.pk), posted=True
        ).first()
        if not original_cash or hasattr(original_cash, "reversal_entry"):
            return response.Response({"detail": "退款现金账不存在或已经冲销。"}, status=status.HTTP_409_CONFLICT)
        try:
            journal = reverse_payment_refund(item, request.user, reason)
        except ValueError as exc:
            return response.Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        CashbookEntry.objects.create(
            number=f"REV-{original_cash.number}", entry_date=timezone.localdate(),
            entry_type=CashbookEntry.EntryType.ADJUSTMENT, account_name=original_cash.account_name,
            counterparty=original_cash.counterparty, amount=original_cash.amount, currency=original_cash.currency,
            exchange_rate_to_eur=original_cash.exchange_rate_to_eur, reference_type="PaymentRefundReversal",
            reference_id=str(item.pk), description=reason, posted=True, created_by=request.user,
            reversal_of=original_cash,
        )
        item.status = PaymentRefund.Status.REVERSED
        item.reversed_by = request.user
        item.reversed_at = timezone.now()
        item.reversal_reason = reason
        item.save(update_fields=["status", "reversed_by", "reversed_at", "reversal_reason", "updated_at"])
        self._sync_source(item)
        AuditEvent.objects.create(
            actor=request.user, action="payment_refund.reverse", entity_type="PaymentRefund",
            entity_id=str(item.pk), before={"status": PaymentRefund.Status.PAID},
            after={"status": item.status, "reason": reason, "journal": journal.number},
        )
        return response.Response(self.get_serializer(item).data)

    @staticmethod
    def _sync_source(item):
        if item.credit_note_id:
            credit_note = item.credit_note
            credit_note.status = (
                CreditNote.Status.SETTLED if credit_note.available_amount <= 0
                else CreditNote.Status.PARTIALLY_SETTLED if credit_note.refunded_amount > 0
                else CreditNote.Status.ISSUED
            )
            credit_note.save(update_fields=["status", "updated_at"])
        if item.receipt_id and item.receipt.proforma_id:
            sync_proforma_payment_status(item.receipt.proforma)


class SalesCommissionAssignmentViewSet(viewsets.ModelViewSet):
    queryset = SalesCommissionAssignment.objects.select_related("order", "salesperson").order_by("order", "id")
    serializer_class = SalesCommissionAssignmentSerializer
    search_fields = ["order__number", "salesperson__username", "role"]

    def get_queryset(self):
        queryset = super().get_queryset()
        order = self.request.query_params.get("order")
        return queryset.filter(order_id=order) if order else queryset

    def perform_destroy(self, instance):
        if instance.order.status != SalesOrder.Status.DRAFT or instance.locked_at:
            from rest_framework.exceptions import ValidationError
            raise ValidationError({"order": "订单确认后佣金归属已锁定，不能删除。"})
        instance.delete()


class CommissionPolicyViewSet(viewsets.ModelViewSet):
    queryset = CommissionPolicy.objects.select_related(
        "customer", "category", "product", "created_by"
    )
    serializer_class = CommissionPolicySerializer
    search_fields = ["code", "name", "customer__name", "category__name_zh", "product__sku"]
    ordering_fields = ["effective_from", "priority", "code", "version"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class PromotionViewSet(viewsets.ModelViewSet):
    queryset = Promotion.objects.select_related("category", "created_by").prefetch_related("items__product")
    serializer_class = PromotionSerializer
    search_fields = ["code", "name", "category__name_zh"]
    ordering_fields = ["start_date", "end_date", "code", "status"]


class PromotionItemViewSet(viewsets.ModelViewSet):
    queryset = PromotionItem.objects.select_related("promotion", "product")
    serializer_class = PromotionItemSerializer
    search_fields = ["promotion__code", "product__sku", "product__name_zh"]

    def get_queryset(self):
        queryset = super().get_queryset()
        promotion = self.request.query_params.get("promotion")
        return queryset.filter(promotion_id=promotion) if promotion else queryset
