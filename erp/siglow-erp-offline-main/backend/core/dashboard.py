from datetime import timedelta
from decimal import Decimal

from django.db.models import Count, DecimalField, F, Max, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from catalog.models import Product
from fulfillment.models import DeliveryNote
from integrations.models import SourceSnapshot
from inventory.models import (
    InventoryCount,
    InventoryCountLine,
    InventoryLocation,
    InventoryReservation,
    InventoryTransfer,
    PickingList,
    SalesReturn,
)
from purchasing.models import InboundShipment, PurchaseOrder, ReplenishmentLine, ReplenishmentRun
from sales.models import PaymentReceipt, Quotation, SalesContract, SalesInvoice, SalesOrder

from .models import ActionPlan, AuditEvent, BusinessGoal


def _percent(numerator, denominator):
    if not denominator:
        return None
    return round(float(numerator) / float(denominator) * 100, 1)


def _decimal(value):
    return str((value or Decimal("0")).quantize(Decimal("0.01")))


class DashboardSummaryView(APIView):
    """Read-only operational aggregates for the ERP command centre."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        today = timezone.localdate()
        week_end = today + timedelta(days=7)

        order_base = SalesOrder.objects.exclude(status=SalesOrder.Status.CANCELLED)
        order_completed = order_base.filter(status__in=[SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED]).count()
        order_total = order_base.count()
        order_open = order_total - order_completed
        open_order_rows = list(
            order_base.exclude(status__in=[SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED])
            .select_related("customer", "sales_owner")
            .prefetch_related("lines")
            .order_by("requested_delivery_date", "order_date", "id")[:8]
        )
        quotation_open = Quotation.objects.filter(
            status__in=[Quotation.Status.DRAFT, Quotation.Status.SENT, Quotation.Status.ACCEPTED]
        ).count()
        picking_open = PickingList.objects.filter(
            status__in=[PickingList.Status.DRAFT, PickingList.Status.IN_PROGRESS]
        ).count()
        ddt_shipped = DeliveryNote.objects.filter(status=DeliveryNote.Status.SHIPPED).count()

        decimal_field = DecimalField(max_digits=20, decimal_places=3)
        zero = Value(Decimal("0"), output_field=decimal_field)
        tracked_products = Product.objects.filter(active=True, no_stock=False).annotate(
            incoming=Coalesce(
                Sum(
                    "stock_movements__quantity",
                    filter=Q(stock_movements__destination_location__kind=InventoryLocation.Kind.INTERNAL),
                ),
                zero,
            ),
            outgoing=Coalesce(
                Sum(
                    "stock_movements__quantity",
                    filter=Q(stock_movements__source_location__kind=InventoryLocation.Kind.INTERNAL),
                ),
                zero,
            ),
            last_movement_at=Max("stock_movements__movement_date"),
        ).annotate(stock_balance=F("incoming") - F("outgoing"))
        negative_products = tracked_products.filter(stock_balance__lt=0).count()
        negative_product_rows = list(
            tracked_products.filter(stock_balance__lt=0)
            .select_related("supplier")
            .order_by("stock_balance", "sku")[:8]
        )
        zero_products = tracked_products.filter(stock_balance=0).count()
        active_reservations = InventoryReservation.objects.filter(status=InventoryReservation.Status.ACTIVE)
        reserved_quantity = active_reservations.aggregate(total=Coalesce(Sum("quantity"), zero))["total"]

        active_count_statuses = [InventoryCount.Status.DRAFT, InventoryCount.Status.COUNTING, InventoryCount.Status.REVIEW]
        active_counts = InventoryCount.objects.filter(status__in=active_count_statuses)
        count_line_stats = InventoryCountLine.objects.filter(inventory_count__status__in=active_count_statuses).aggregate(
            total=Count("id"), counted=Count("id", filter=Q(counted_quantity__isnull=False))
        )
        transfer_open = InventoryTransfer.objects.filter(
            status__in=[InventoryTransfer.Status.DRAFT, InventoryTransfer.Status.CONFIRMED]
        ).count()
        return_open = SalesReturn.objects.filter(
            status__in=[SalesReturn.Status.DRAFT, SalesReturn.Status.APPROVED]
        ).count()

        open_po_statuses = [
            PurchaseOrder.Status.DRAFT,
            PurchaseOrder.Status.CONFIRMED,
            PurchaseOrder.Status.SENT,
            PurchaseOrder.Status.SUPPLIER_CONFIRMED,
            PurchaseOrder.Status.PARTIALLY_RECEIVED,
        ]
        open_purchase_orders = PurchaseOrder.objects.filter(status__in=open_po_statuses).count()
        active_inbound = InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED)
        overdue_inbound = active_inbound.filter(eta__lt=today).count()
        inbound_due_week = active_inbound.filter(eta__gte=today, eta__lte=week_end).count()
        missing_eta = active_inbound.filter(eta__isnull=True).count()
        inbound_risk_rows = list(
            active_inbound.filter(Q(eta__lt=today) | Q(eta__isnull=True))
            .prefetch_related("purchase_orders__supplier", "lines")
            .order_by("eta", "reference")[:8]
        )
        draft_replenishments = ReplenishmentRun.objects.filter(status=ReplenishmentRun.Status.DRAFT)
        replenishment_suggested = ReplenishmentLine.objects.filter(
            run__status=ReplenishmentRun.Status.DRAFT,
            status=ReplenishmentLine.Status.SUGGESTED,
        ).count()
        replenishment_exceptions = ReplenishmentLine.objects.filter(
            run__status=ReplenishmentRun.Status.DRAFT,
            status=ReplenishmentLine.Status.EXCEPTION,
        ).count()
        replenishment_exception_rows = list(
            ReplenishmentLine.objects.filter(
                run__status=ReplenishmentRun.Status.DRAFT,
                status=ReplenishmentLine.Status.EXCEPTION,
            )
            .select_related("product", "location", "supplier")
            .order_by("product__sku")[:8]
        )

        live_invoices = list(
            SalesInvoice.objects.exclude(status=SalesInvoice.Status.CANCELLED).select_related("customer").prefetch_related(
                "lines", "payment_allocations"
            )
        )
        invoice_total = sum((invoice.total for invoice in live_invoices), Decimal("0"))
        paid_total = sum((invoice.paid_amount for invoice in live_invoices), Decimal("0"))
        outstanding_total = sum(
            (
                invoice.outstanding_amount
                for invoice in live_invoices
                if invoice.status in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]
            ),
            Decimal("0"),
        )
        overdue_invoices = sum(
            1
            for invoice in live_invoices
            if invoice.due_date
            and invoice.due_date < today
            and invoice.status in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]
        )
        receipts = list(PaymentReceipt.objects.prefetch_related("allocations"))
        unallocated_receipts = sum((receipt.unallocated_amount for receipt in receipts), Decimal("0"))

        active_goals = list(BusinessGoal.objects.filter(status=BusinessGoal.Status.ACTIVE))
        average_goal_progress = (
            round(sum(float(goal.progress_percent) for goal in active_goals) / len(active_goals), 1)
            if active_goals
            else None
        )
        open_plan_statuses = [ActionPlan.Status.TODO, ActionPlan.Status.IN_PROGRESS, ActionPlan.Status.BLOCKED]
        overdue_plans = ActionPlan.objects.filter(
            goal__status=BusinessGoal.Status.ACTIVE,
            status__in=open_plan_statuses,
            due_date__lt=today,
        ).count()
        due_week_plans = ActionPlan.objects.filter(
            goal__status=BusinessGoal.Status.ACTIVE,
            status__in=open_plan_statuses,
            due_date__gte=today,
            due_date__lte=week_end,
        ).count()
        action_rows = list(
            ActionPlan.objects.filter(goal__status=BusinessGoal.Status.ACTIVE, status__in=open_plan_statuses)
            .select_related("goal", "stage", "assignee")
            .order_by("due_date", "-priority", "id")[:8]
        )

        accepted_quotes = Quotation.objects.filter(status=Quotation.Status.ACCEPTED, converted_order__isnull=True).select_related("customer")
        contract_without_order = SalesContract.objects.filter(status=SalesContract.Status.ACTIVE, order__isnull=True).select_related("customer")
        shipped_without_invoice = order_base.filter(
            status__in=[SalesOrder.Status.PARTIALLY_SHIPPED, SalesOrder.Status.SHIPPED], invoices__isnull=True
        ).select_related("customer").distinct()
        purchase_without_inbound = PurchaseOrder.objects.filter(
            status__in=[PurchaseOrder.Status.CONFIRMED, PurchaseOrder.Status.SENT, PurchaseOrder.Status.SUPPLIER_CONFIRMED],
            shipments__isnull=True,
        ).select_related("supplier").distinct()
        arrived_not_received = InboundShipment.objects.filter(
            status__in=[InboundShipment.Status.ARRIVED, InboundShipment.Status.PARTIALLY_RECEIVED]
        )
        outstanding_invoices = [
            invoice for invoice in live_invoices
            if invoice.status in [SalesInvoice.Status.ISSUED, SalesInvoice.Status.PARTIALLY_PAID]
            and invoice.outstanding_amount > 0
        ]

        def workflow_break(identifier, label, target, total, records):
            return {"id": identifier, "label": label, "target": target, "count": total, "records": records}

        workflow_breaks = [
            workflow_break(
                "quote_to_contract", "报价已接受，尚未转订单", "quotations", accepted_quotes.count(),
                [{"id": row.id, "primary": row.document_number, "secondary": row.customer.name} for row in accepted_quotes[:4]],
            ),
            workflow_break(
                "contract_to_order", "合同履行中，尚未关联订单", "contracts", contract_without_order.count(),
                [{"id": row.id, "primary": row.number, "secondary": row.customer.name} for row in contract_without_order[:4]],
            ),
            workflow_break(
                "shipment_to_invoice", "订单已发货，尚未开票", "orders", shipped_without_invoice.count(),
                [{"id": row.id, "primary": row.number, "secondary": row.customer.name} for row in shipped_without_invoice[:4]],
            ),
            workflow_break(
                "invoice_to_receipt", "发票存在未结应收", "invoices", len(outstanding_invoices),
                [{"id": row.id, "primary": row.number, "secondary": f"{row.customer.name} · {_decimal(row.outstanding_amount)} EUR"} for row in outstanding_invoices[:4]],
            ),
            workflow_break(
                "purchase_to_inbound", "采购已确认，尚未建立在途", "purchases", purchase_without_inbound.count(),
                [{"id": row.id, "primary": row.number, "secondary": row.supplier.name} for row in purchase_without_inbound[:4]],
            ),
            workflow_break(
                "arrival_to_receipt", "货物已到港，尚未完成入库", "inbound", arrived_not_received.count(),
                [{"id": row.id, "primary": row.reference, "secondary": row.get_status_display()} for row in arrived_not_received[:4]],
            ),
        ]

        latest_panda = SourceSnapshot.objects.filter(source_type=SourceSnapshot.SourceType.PANDA).first()
        latest_archive = SourceSnapshot.objects.filter(source_type=SourceSnapshot.SourceType.ARCHIVE).first()

        alerts = []

        def add_alert(severity, title, detail, target):
            alerts.append({"severity": severity, "title": title, "detail": detail, "target": target})

        if overdue_inbound:
            add_alert("critical", "在途 ETA 已逾期", f"{overdue_inbound} 票在途货物已超过 ETA。", "inbound")
        if overdue_invoices:
            add_alert("critical", "应收发票已逾期", f"{overdue_invoices} 张发票超过到期日。", "invoices")
        if negative_products:
            add_alert("warning", "商品出现负库存", f"{negative_products} 个启用且计库存商品账面数量小于 0。", "products")
        if active_counts.count():
            add_alert("warning", "库存盘点尚未结束", f"{active_counts.count()} 张盘点单仍在处理。", "inventory-counts")
        if replenishment_exceptions:
            add_alert("warning", "补货数据存在异常", f"{replenishment_exceptions} 条补货记录需要人工补全数据。", "replenishment")
        if latest_panda and latest_panda.warning_records:
            add_alert(
                "warning",
                "PANDA 快照包含警告",
                f"最近快照有 {latest_panda.warning_records} 条警告；该状态不代表实时同步。",
                "imports",
            )
        if overdue_plans:
            add_alert("warning", "行动计划已逾期", f"{overdue_plans} 项行动计划超过截止日期。", "goals")
        if order_open:
            add_alert("info", "销售订单待继续履约", f"{order_open} 张订单尚未完成发货或开票。", "orders")
        if draft_replenishments.count():
            add_alert("info", "补货建议待审核", f"{draft_replenishments.count()} 批补货建议等待处理。", "replenishment")

        recent_activity = [
            {
                "action": event.action,
                "entity_type": event.entity_type,
                "entity_id": event.entity_id,
                "actor": event.actor.username if event.actor else "系统",
                "occurred_at": timezone.localtime(event.occurred_at).isoformat(),
            }
            for event in AuditEvent.objects.select_related("actor")[:8]
        ]

        return Response(
            {
                "generated_at": timezone.localtime().isoformat(),
                "sales": {
                    "orders_total": order_total,
                    "orders_open": order_open,
                    "orders_completed": order_completed,
                    "fulfillment_rate": _percent(order_completed, order_total),
                    "quotations_open": quotation_open,
                    "contracts_active": SalesContract.objects.filter(status=SalesContract.Status.ACTIVE).count(),
                    "picking_open": picking_open,
                    "ddt_shipped": ddt_shipped,
                },
                "warehouse": {
                    "tracked_products": tracked_products.count(),
                    "negative_products": negative_products,
                    "zero_products": zero_products,
                    "active_reservations": active_reservations.count(),
                    "reserved_quantity": _decimal(reserved_quantity),
                    "active_counts": active_counts.count(),
                    "count_lines_total": count_line_stats["total"],
                    "count_lines_counted": count_line_stats["counted"],
                    "count_progress": _percent(count_line_stats["counted"], count_line_stats["total"]),
                    "transfers_open": transfer_open,
                    "returns_open": return_open,
                },
                "purchasing": {
                    "purchase_orders_open": open_purchase_orders,
                    "inbound_active": active_inbound.count(),
                    "inbound_overdue": overdue_inbound,
                    "inbound_due_week": inbound_due_week,
                    "inbound_missing_eta": missing_eta,
                    "replenishment_runs_draft": draft_replenishments.count(),
                    "replenishment_suggested": replenishment_suggested,
                    "replenishment_exceptions": replenishment_exceptions,
                },
                "finance": {
                    "invoices_total": len(live_invoices),
                    "invoices_overdue": overdue_invoices,
                    "invoice_total": _decimal(invoice_total),
                    "paid_total": _decimal(paid_total),
                    "outstanding_total": _decimal(outstanding_total),
                    "collection_rate": _percent(paid_total, invoice_total),
                    "receipts_total": len(receipts),
                    "unallocated_receipts": _decimal(unallocated_receipts),
                    "sdi_configured": False,
                },
                "goals": {
                    "active": len(active_goals),
                    "average_progress": average_goal_progress,
                    "overdue_actions": overdue_plans,
                    "due_week_actions": due_week_plans,
                },
                "pipeline": [
                    {"id": "quotations", "label": "报价", "count": Quotation.objects.count()},
                    {"id": "contracts", "label": "合同", "count": SalesContract.objects.count()},
                    {"id": "orders", "label": "订单", "count": order_total},
                    {"id": "picking", "label": "配货", "count": PickingList.objects.count()},
                    {"id": "delivery", "label": "DDT", "count": DeliveryNote.objects.count()},
                    {"id": "invoices", "label": "发票", "count": len(live_invoices)},
                    {"id": "receivables", "label": "回款", "count": len(receipts)},
                ],
                "integrations": {
                    "panda": self._snapshot(latest_panda),
                    "archive": self._snapshot(latest_archive),
                    "yougou": {"configured": False, "status": "not_configured"},
                    "sdi": {"configured": False, "status": "not_configured"},
                },
                "alerts": alerts,
                "details": {
                    "open_orders": [
                        {
                            "id": order.id,
                            "number": order.number,
                            "customer": order.customer.name,
                            "amount": _decimal(order.gross_total),
                            "owner": (
                                order.sales_owner.get_full_name() or order.sales_owner.username
                                if order.sales_owner
                                else "未分配"
                            ),
                            "requested_delivery_date": order.requested_delivery_date.isoformat() if order.requested_delivery_date else None,
                            "status": order.get_status_display(),
                            "next_action": {
                                SalesOrder.Status.DRAFT: "确认订单",
                                SalesOrder.Status.CONFIRMED: "创建配货单",
                                SalesOrder.Status.ALLOCATED: "开始配货",
                                SalesOrder.Status.PICKING: "完成配货并发货",
                                SalesOrder.Status.PARTIALLY_SHIPPED: "安排剩余数量发货",
                            }.get(order.status, "继续履约"),
                        }
                        for order in open_order_rows
                    ],
                    "negative_stock": [
                        {
                            "id": product.id,
                            "sku": product.sku,
                            "name": product.name_zh or product.name_it or product.name_en,
                            "balance": str(product.stock_balance.quantize(Decimal("0.001"))),
                            "position": product.position_code or "未设置",
                            "supplier": product.supplier.name if product.supplier else "未设置",
                            "last_movement_at": timezone.localtime(product.last_movement_at).isoformat() if product.last_movement_at else None,
                        }
                        for product in negative_product_rows
                    ],
                    "inbound_risks": [
                        {
                            "id": shipment.id,
                            "reference": shipment.reference,
                            "container_number": shipment.container_number or "未设置",
                            "purchase_orders": [po.number for po in shipment.purchase_orders.all()],
                            "suppliers": sorted({po.supplier.name for po in shipment.purchase_orders.all()}),
                            "eta": shipment.eta.isoformat() if shipment.eta else None,
                            "overdue_days": (today - shipment.eta).days if shipment.eta and shipment.eta < today else None,
                            "status": shipment.get_status_display(),
                        }
                        for shipment in inbound_risk_rows
                    ],
                    "receivables": [
                        {
                            "id": invoice.id,
                            "number": invoice.number,
                            "customer": invoice.customer.name,
                            "due_date": invoice.due_date.isoformat() if invoice.due_date else None,
                            "outstanding": _decimal(invoice.outstanding_amount),
                            "overdue_days": (today - invoice.due_date).days if invoice.due_date and invoice.due_date < today else 0,
                            "status": invoice.get_status_display(),
                        }
                        for invoice in sorted(outstanding_invoices, key=lambda row: (row.due_date or today, row.number))[:8]
                    ],
                    "goal_actions": [
                        {
                            "id": action.id,
                            "goal": action.goal.title,
                            "title": action.title,
                            "stage": action.stage.name if action.stage else "未分阶段",
                            "owner": (
                                action.assignee.get_full_name() or action.assignee.username
                                if action.assignee
                                else action.owner_name or "未分配"
                            ),
                            "due_date": action.due_date.isoformat() if action.due_date else None,
                            "progress": float(action.progress_percent),
                            "status": action.get_status_display(),
                            "next_action": action.next_action or "未填写下一步",
                        }
                        for action in action_rows
                    ],
                    "data_exceptions": [
                        {
                            "id": line.id,
                            "sku": line.product.sku,
                            "name": line.product.name_zh or line.product.name_it or line.product.name_en,
                            "location": line.location.code,
                            "reason": line.reason or "基础数据不完整",
                            "supplier": line.supplier.name if line.supplier else "未设置",
                        }
                        for line in replenishment_exception_rows
                    ],
                },
                "workflow_breaks": workflow_breaks,
                "recent_activity": recent_activity,
            }
        )

    @staticmethod
    def _snapshot(snapshot):
        if snapshot is None:
            return None
        return {
            "status": snapshot.status,
            "total_records": snapshot.total_records,
            "matched_records": snapshot.matched_records,
            "warning_records": snapshot.warning_records,
            "error_records": snapshot.error_records,
            "source_modified_at": snapshot.source_modified_at.isoformat() if snapshot.source_modified_at else None,
            "captured_at": timezone.localtime(snapshot.created_at).isoformat(),
        }
