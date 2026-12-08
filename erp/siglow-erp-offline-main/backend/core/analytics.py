from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import DecimalField, F, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from catalog.models import Product
from fulfillment.models import DeliveryNote
from finance.models import CommissionSettlement, ExpenseAllocation, SalesCostAllocation
from inventory.models import InventoryLocation
from purchasing.models import InboundShipment, InventoryValuationLayer, PurchaseOrder
from sales.models import PaymentReceipt, Quotation, SalesContract, SalesInvoice, SalesOrder


MONEY = Decimal("0.01")


def _money(value):
    return str((value or Decimal("0")).quantize(MONEY))


def _percent(numerator, denominator):
    if not denominator:
        return None
    return round(float(numerator) / float(denominator) * 100, 1)


def _change(current, previous):
    if not previous:
        return None
    return round((float(current) - float(previous)) / abs(float(previous)) * 100, 1)


def _parse_date(raw, fallback):
    if not raw:
        return fallback
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _period_bounds(request):
    today = timezone.localdate()
    default_start = today.replace(day=1)
    start = _parse_date(request.query_params.get("start"), default_start)
    end = _parse_date(request.query_params.get("end"), today)
    if start is None or end is None:
        return None, "日期必须使用 YYYY-MM-DD 格式。"
    if end < start:
        return None, "结束日期不能早于开始日期。"
    if (end - start).days > 1095:
        return None, "单次分析范围不能超过三年。"
    days = (end - start).days + 1
    previous_end = start - timedelta(days=1)
    previous_start = previous_end - timedelta(days=days - 1)
    return (start, end, previous_start, previous_end), None


def _order_total(order):
    return sum((line.line_total for line in order.lines.all()), Decimal("0"))


def _po_total(order):
    return sum((line.quantity * line.unit_price for line in order.lines.all()), Decimal("0"))


def _invoice_total(invoice):
    return invoice.total


def _bucket_key(value, use_days):
    return value.isoformat() if use_days else value.strftime("%Y-%m")


class ManagementAnalyticsView(APIView):
    """Read-only period analysis. It never treats missing cost data as zero cost."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        bounds, error = _period_bounds(request)
        if error:
            return Response({"detail": error}, status=400)
        start, end, previous_start, previous_end = bounds

        current = self._period_snapshot(start, end)
        previous = self._period_snapshot(previous_start, previous_end)
        inventory = self._inventory_snapshot()
        quality = self._data_quality(current, inventory)

        return Response(
            {
                "generated_at": timezone.localtime().isoformat(),
                "period": {
                    "start": start.isoformat(),
                    "end": end.isoformat(),
                    "previous_start": previous_start.isoformat(),
                    "previous_end": previous_end.isoformat(),
                },
                "kpis": {
                    "sales_revenue": self._metric(current["sales_revenue"], previous["sales_revenue"], "EUR"),
                    "orders": self._metric(current["orders"], previous["orders"], "张"),
                    "average_order_value": self._metric(current["average_order_value"], previous["average_order_value"], "EUR"),
                    "fulfillment_rate": self._metric(current["fulfillment_rate"], previous["fulfillment_rate"], "%"),
                    "invoice_total": self._metric(current["invoice_total"], previous["invoice_total"], "EUR"),
                    "receipt_total": self._metric(current["receipt_total"], previous["receipt_total"], "EUR"),
                    "collection_rate": self._metric(current["collection_rate"], previous["collection_rate"], "%"),
                    "gross_margin": (
                        self._metric(current["gross_margin"], previous["gross_margin"], "EUR")
                        if current["gross_margin_available"]
                        else {
                            "value": None, "previous_value": None, "unit": "EUR",
                            "change_percent": None, "status": "unavailable",
                            "reason": f"当前期间开票成本覆盖 {current['gross_margin_coverage']}%，未覆盖部分不会按零成本计算。",
                        }
                    ),
                },
                "trend": current["trend"],
                "pipeline": current["pipeline"],
                "sales": {
                    "top_customers": current["top_customers"],
                    "top_products": current["top_products"],
                    "sources": current["sources"],
                    "profitability": current["profitability"],
                },
                "purchasing": {
                    "purchase_total": _money(current["purchase_total"]),
                    "purchase_orders": current["purchase_orders"],
                    "active_inbound": InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED).count(),
                    "overdue_inbound": InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED).filter(
                        eta__lt=timezone.localdate()
                    ).count(),
                    "missing_eta": InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED).filter(
                        eta__isnull=True
                    ).count(),
                    "top_suppliers": current["top_suppliers"],
                },
                "inventory": inventory,
                "finance": {
                    "invoice_count": current["invoice_count"],
                    "receipt_count": current["receipt_count"],
                    "invoice_total": _money(current["invoice_total"]),
                    "receipt_total": _money(current["receipt_total"]),
                    "overdue_receivables": current["overdue_receivables"],
                    "outstanding_total": _money(current["outstanding_total"]),
                },
                "data_quality": quality,
            }
        )

    @staticmethod
    def _metric(current, previous, unit):
        value = _money(current) if isinstance(current, Decimal) else current
        previous_value = _money(previous) if isinstance(previous, Decimal) else previous
        return {
            "value": value,
            "previous_value": previous_value,
            "unit": unit,
            "change_percent": _change(current or 0, previous or 0),
            "status": "available",
        }

    def _period_snapshot(self, start, end):
        orders = list(
            SalesOrder.objects.filter(order_date__range=(start, end))
            .exclude(status=SalesOrder.Status.CANCELLED)
            .select_related("customer")
            .prefetch_related("lines__product")
        )
        quotations = Quotation.objects.filter(issue_date__range=(start, end))
        contracts = SalesContract.objects.filter(start_date__range=(start, end))
        deliveries = DeliveryNote.objects.filter(issue_date__range=(start, end))
        invoices = list(
            SalesInvoice.objects.filter(invoice_date__range=(start, end))
            .exclude(status=SalesInvoice.Status.CANCELLED)
            .select_related("customer", "order")
            .prefetch_related(
                "lines__product", "lines__order_line__order__customer",
                "lines__order_line__cost_allocations", "lines__commission_lines__settlement",
                "payment_allocations", "credit_allocations",
            )
        )
        receipts = list(PaymentReceipt.objects.filter(payment_date__range=(start, end)))
        purchase_orders = list(
            PurchaseOrder.objects.filter(order_date__range=(start, end))
            .exclude(status=PurchaseOrder.Status.CANCELLED)
            .select_related("supplier")
            .prefetch_related("lines")
        )

        order_values = [(order, _order_total(order)) for order in orders]
        sales_revenue = sum((value for _, value in order_values), Decimal("0"))
        invoice_total = sum((_invoice_total(invoice) for invoice in invoices), Decimal("0"))
        cogs = Decimal("0")
        costed_quantity = Decimal("0")
        invoice_quantity = Decimal("0")
        for invoice in invoices:
            for line in invoice.lines.all():
                invoice_quantity += line.quantity
                if not line.order_line_id:
                    continue
                allocations = list(line.order_line.cost_allocations.all())
                allocated_quantity = sum((item.quantity for item in allocations), Decimal("0"))
                if allocated_quantity <= 0:
                    continue
                allocated_cost = sum((item.quantity * item.unit_cost_eur for item in allocations), Decimal("0"))
                covered_quantity = min(line.quantity, allocated_quantity)
                cogs += covered_quantity * allocated_cost / allocated_quantity
                costed_quantity += covered_quantity
        gross_margin_coverage = _percent(costed_quantity, invoice_quantity) if invoice_quantity else 0.0
        gross_margin_available = bool(invoice_quantity > 0 and costed_quantity >= invoice_quantity)
        gross_margin = invoice_total - cogs if gross_margin_available else None
        profitability = self._profitability(invoices, start, end)
        receipt_total = sum((receipt.amount for receipt in receipts), Decimal("0"))
        purchase_values = [(order, _po_total(order)) for order in purchase_orders]
        purchase_total = sum((value for _, value in purchase_values), Decimal("0"))
        completed = sum(1 for order in orders if order.status in [SalesOrder.Status.SHIPPED, SalesOrder.Status.INVOICED])

        customer_values = defaultdict(Decimal)
        product_values = defaultdict(lambda: {"revenue": Decimal("0"), "quantity": Decimal("0"), "name": "", "sku": ""})
        source_values = defaultdict(lambda: {"revenue": Decimal("0"), "orders": 0})
        for order, value in order_values:
            customer_values[(order.customer.code, order.customer.name)] += value
            source_values[order.source]["revenue"] += value
            source_values[order.source]["orders"] += 1
            for line in order.lines.all():
                key = line.product_id
                row = product_values[key]
                row["sku"] = line.product.sku
                row["name"] = line.product.name_zh or line.product.name_it or line.product.name_en
                row["quantity"] += line.quantity
                row["revenue"] += line.line_total

        supplier_values = defaultdict(lambda: {"amount": Decimal("0"), "orders": 0})
        for po, value in purchase_values:
            key = (po.supplier.code, po.supplier.name)
            supplier_values[key]["amount"] += value
            supplier_values[key]["orders"] += 1

        today = timezone.localdate()
        overdue = [
            invoice for invoice in invoices
            if invoice.due_date and invoice.due_date < today and invoice.outstanding_amount > 0
        ]
        outstanding = sum((invoice.outstanding_amount for invoice in invoices), Decimal("0"))

        return {
            "orders": len(orders),
            "sales_revenue": sales_revenue,
            "average_order_value": sales_revenue / len(orders) if orders else Decimal("0"),
            "fulfillment_rate": round(completed / len(orders) * 100, 1) if orders else None,
            "invoice_total": invoice_total,
            "gross_margin": gross_margin,
            "gross_margin_available": gross_margin_available,
            "gross_margin_coverage": gross_margin_coverage,
            "profitability": profitability,
            "receipt_total": receipt_total,
            "collection_rate": round(float(receipt_total / invoice_total * 100), 1) if invoice_total else None,
            "invoice_count": len(invoices),
            "receipt_count": len(receipts),
            "overdue_receivables": len(overdue),
            "outstanding_total": outstanding,
            "purchase_total": purchase_total,
            "purchase_orders": len(purchase_orders),
            "trend": self._trend(start, end, order_values, invoices, receipts),
            "pipeline": [
                {"id": "quotations", "label": "报价", "count": quotations.count()},
                {"id": "contracts", "label": "合同", "count": contracts.count()},
                {"id": "orders", "label": "订单", "count": len(orders)},
                {"id": "deliveries", "label": "发货", "count": deliveries.count()},
                {"id": "invoices", "label": "发票", "count": len(invoices)},
                {"id": "receipts", "label": "回款", "count": len(receipts)},
            ],
            "top_customers": [
                {"code": key[0], "name": key[1], "revenue": _money(value), "share": _percent(value, sales_revenue)}
                for key, value in sorted(customer_values.items(), key=lambda item: item[1], reverse=True)[:8]
            ],
            "top_products": [
                {**value, "revenue": _money(value["revenue"]), "quantity": str(value["quantity"].quantize(Decimal("0.001")))}
                for _, value in sorted(product_values.items(), key=lambda item: item[1]["revenue"], reverse=True)[:8]
            ],
            "sources": [
                {"source": key or "unknown", "orders": value["orders"], "revenue": _money(value["revenue"])}
                for key, value in sorted(source_values.items(), key=lambda item: item[1]["revenue"], reverse=True)
            ],
            "top_suppliers": [
                {"code": key[0], "name": key[1], "orders": value["orders"], "amount": _money(value["amount"])}
                for key, value in sorted(supplier_values.items(), key=lambda item: item[1]["amount"], reverse=True)[:8]
            ],
        }

    @staticmethod
    def _profitability(invoices, start, end):
        def bucket(label, key):
            return {
                "key": str(key), "label": label, "revenue": Decimal("0"),
                "inventory_cost": Decimal("0"), "other_expense": Decimal("0"),
                "commission": Decimal("0"), "quantity": Decimal("0"),
                "costed_quantity": Decimal("0"), "cost_sources": set(),
            }

        orders, customers, products = {}, {}, {}
        invoice_line_ids = set()
        for invoice in invoices:
            rate = invoice.exchange_rate_to_eur or Decimal("0")
            for line in invoice.lines.all():
                invoice_line_ids.add(line.pk)
                order = line.order_line.order if line.order_line_id else invoice.order
                customer = order.customer if order else invoice.customer
                product = line.product or (line.order_line.product if line.order_line_id else None)
                revenue = line.net_total * rate
                allocations = list(line.order_line.cost_allocations.all()) if line.order_line_id else []
                allocated_quantity = sum((item.quantity for item in allocations), Decimal("0"))
                covered = min(line.quantity, allocated_quantity)
                inventory_cost = Decimal("0")
                if allocated_quantity > 0:
                    allocation_cost = sum(
                        (item.quantity * item.unit_cost_eur for item in allocations), Decimal("0")
                    )
                    inventory_cost = covered * allocation_cost / allocated_quantity
                targets = []
                if order:
                    targets.append(orders.setdefault(order.pk, bucket(order.number, order.pk)))
                targets.append(customers.setdefault(
                    customer.pk, bucket(f"{customer.code} · {customer.name}", customer.pk)
                ))
                if product:
                    name = product.name_zh or product.name_it or product.name_en
                    targets.append(products.setdefault(
                        product.pk, bucket(f"{product.sku} · {name}", product.pk)
                    ))
                for row in targets:
                    row["revenue"] += revenue
                    row["inventory_cost"] += inventory_cost
                    row["quantity"] += line.quantity
                    row["costed_quantity"] += covered
                    if allocations:
                        row["cost_sources"].add("inventory_valuation_layer")

        expenses = ExpenseAllocation.objects.filter(expense_date__range=(start, end)).select_related(
            "sales_order__customer", "product"
        )
        unallocated_expense = Decimal("0")
        for item in expenses:
            amount = item.amount * item.exchange_rate_to_eur
            if item.sales_order_id:
                order_row = orders.setdefault(item.sales_order_id, bucket(item.sales_order.number, item.sales_order_id))
                order_row["other_expense"] += amount
                order_row["cost_sources"].add(f"expense:{item.expense_type}")
                customer = item.sales_order.customer
                customer_row = customers.setdefault(
                    customer.pk, bucket(f"{customer.code} · {customer.name}", customer.pk)
                )
                customer_row["other_expense"] += amount
                customer_row["cost_sources"].add(f"expense:{item.expense_type}")
            else:
                unallocated_expense += amount
            if item.product_id:
                product = item.product
                name = product.name_zh or product.name_it or product.name_en
                product_row = products.setdefault(product.pk, bucket(f"{product.sku} · {name}", product.pk))
                product_row["other_expense"] += amount
                product_row["cost_sources"].add(f"expense:{item.expense_type}")

        from finance.models import CommissionSettlementLine
        commission_lines = CommissionSettlementLine.objects.filter(
            invoice_line_id__in=invoice_line_ids,
            settlement__status__in=[CommissionSettlement.Status.APPROVED, CommissionSettlement.Status.PAID],
        ).select_related(
            "settlement", "invoice_line__invoice__customer", "invoice_line__invoice__order",
            "invoice_line__order_line__order__customer", "invoice_line__product",
        )
        for item in commission_lines:
            amount = item.commission_amount * item.settlement.exchange_rate_to_eur
            line = item.invoice_line
            order = line.order_line.order if line.order_line_id else line.invoice.order
            customer = order.customer if order else line.invoice.customer
            product = line.product or (line.order_line.product if line.order_line_id else None)
            targets = []
            if order:
                targets.append(orders.setdefault(order.pk, bucket(order.number, order.pk)))
            targets.append(customers.setdefault(
                customer.pk, bucket(f"{customer.code} · {customer.name}", customer.pk)
            ))
            if product:
                name = product.name_zh or product.name_it or product.name_en
                targets.append(products.setdefault(product.pk, bucket(f"{product.sku} · {name}", product.pk)))
            for row in targets:
                row["commission"] += amount
                row["cost_sources"].add("commission_settlement")

        def serialize(rows):
            result = []
            for row in rows.values():
                profit = row["revenue"] - row["inventory_cost"] - row["other_expense"] - row["commission"]
                complete = row["quantity"] > 0 and row["costed_quantity"] >= row["quantity"]
                result.append({
                    "key": row["key"], "label": row["label"], "revenue": _money(row["revenue"]),
                    "inventory_cost": _money(row["inventory_cost"]), "other_expense": _money(row["other_expense"]),
                    "commission": _money(row["commission"]), "profit": _money(profit) if complete else None,
                    "cost_complete": complete, "cost_coverage": _percent(row["costed_quantity"], row["quantity"]),
                    "cost_sources": sorted(row["cost_sources"]),
                })
            return sorted(result, key=lambda item: Decimal(item["revenue"]), reverse=True)[:100]

        return {
            "orders": serialize(orders), "customers": serialize(customers), "products": serialize(products),
            "unallocated_expense": _money(unallocated_expense),
        }

    @staticmethod
    def _trend(start, end, order_values, invoices, receipts):
        use_days = (end - start).days <= 45
        rows = defaultdict(lambda: {"sales": Decimal("0"), "invoices": Decimal("0"), "receipts": Decimal("0"), "orders": 0})
        for order, value in order_values:
            key = _bucket_key(order.order_date, use_days)
            rows[key]["sales"] += value
            rows[key]["orders"] += 1
        for invoice in invoices:
            rows[_bucket_key(invoice.invoice_date, use_days)]["invoices"] += invoice.total
        for receipt in receipts:
            rows[_bucket_key(receipt.payment_date, use_days)]["receipts"] += receipt.amount
        return [
            {"label": key, "sales": _money(value["sales"]), "invoices": _money(value["invoices"]), "receipts": _money(value["receipts"]), "orders": value["orders"]}
            for key, value in sorted(rows.items())
        ]

    @staticmethod
    def _inventory_snapshot():
        decimal_field = DecimalField(max_digits=20, decimal_places=3)
        zero = Value(Decimal("0"), output_field=decimal_field)
        products = list(
            Product.objects.filter(active=True, no_stock=False)
            .annotate(
                incoming=Coalesce(Sum("stock_movements__quantity", filter=Q(stock_movements__destination_location__kind=InventoryLocation.Kind.INTERNAL)), zero),
                outgoing=Coalesce(Sum("stock_movements__quantity", filter=Q(stock_movements__source_location__kind=InventoryLocation.Kind.INTERNAL)), zero),
            )
            .annotate(stock_balance=F("incoming") - F("outgoing"))
        )
        covered = [product for product in products if (product.average_purchase_price or product.purchase_price) > 0]
        inventory_value = sum(
            (product.stock_balance * (product.average_purchase_price or product.purchase_price) for product in covered),
            Decimal("0"),
        )
        return {
            "tracked_products": len(products),
            "negative_products": sum(1 for product in products if product.stock_balance < 0),
            "zero_products": sum(1 for product in products if product.stock_balance == 0),
            "positive_products": sum(1 for product in products if product.stock_balance > 0),
            "estimated_value": _money(inventory_value),
            "cost_covered_products": len(covered),
            "cost_coverage_percent": _percent(len(covered), len(products)),
            "valuation_layers": InventoryValuationLayer.objects.count(),
        }

    @staticmethod
    def _data_quality(current, inventory):
        issues = []
        if not inventory["valuation_layers"]:
            issues.append({"severity": "critical", "label": "历史成本计价层", "detail": "尚无库存计价层，毛利与库存历史成本不可审计。"})
        if inventory["cost_coverage_percent"] is None or inventory["cost_coverage_percent"] < 100:
            issues.append({"severity": "warning", "label": "商品成本覆盖", "detail": f"当前成本字段覆盖 {inventory['cost_coverage_percent'] or 0}%，库存金额仅供估算。"})
        if not current["invoice_count"]:
            issues.append({"severity": "info", "label": "开票数据", "detail": "所选期间没有有效销售发票，不能评价实际开票收入。"})
        if not current["receipt_count"]:
            issues.append({"severity": "info", "label": "回款数据", "detail": "所选期间没有回款记录，不能评价回款表现。"})
        if not current["gross_margin_available"]:
            issues.append({"severity": "critical", "label": "销售成本覆盖", "detail": f"当前期间开票成本覆盖 {current['gross_margin_coverage'] or 0}%，毛利暂不计算。"})
        missing_eta = InboundShipment.objects.exclude(status=InboundShipment.Status.RECEIVED).filter(eta__isnull=True).count()
        if missing_eta:
            issues.append({"severity": "warning", "label": "在途 ETA", "detail": f"{missing_eta} 批未完成在途货物缺少 ETA。"})
        return {
            "score": max(0, 100 - sum(25 if item["severity"] == "critical" else 10 if item["severity"] == "warning" else 5 for item in issues)),
            "issues": issues,
            "basis": ["销售额按未取消销售订单净额统计", "开票与回款按各自业务日期统计", "库存金额仅统计具备采购成本字段的当前正负库存", "毛利使用销售出库关联的历史计价层；未完全覆盖时不计算"],
        }
