from datetime import date, timedelta
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase
from accounts.permissions import SALES
from accounts.services import ensure_erp_roles
from catalog.models import Customer, Product
from finance.models import ExpenseAllocation
from fulfillment.models import DeliveryNote
from integrations.models import SourceSnapshot
from inventory.models import InventoryCount, InventoryCountLine, InventoryLocation, StockMovement
from purchasing.models import InboundShipment
from sales.models import SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine
from .models import ActionPlan, BusinessGoal, CustomReport, GoalStage, OperationalAlert, TaskProgressReport


class OperationalAlertApiTests(APITestCase):
    def setUp(self):
        self.admin = get_user_model().objects.create_superuser(
            "alert-admin", password="test-pass-123"
        )
        self.client.force_authenticate(self.admin)
        self.customer = Customer.objects.create(
            code="ALERT-CUSTOMER", name="Alert customer", market=Customer.Market.ITALIAN
        )

    def test_refresh_creates_and_advances_sdi_submission_deadline_alert(self):
        today = timezone.localdate()
        invoice = SalesInvoice.objects.create(
            number="INV-SDI-DEADLINE",
            customer=self.customer,
            invoice_date=today - timedelta(days=10),
            due_date=today + timedelta(days=30),
            currency="EUR",
            exchange_rate_to_eur=1,
            status=SalesInvoice.Status.ISSUED,
            sdi_status=SalesInvoice.SdiStatus.READY,
            created_by=self.admin,
        )

        warning = self.client.post("/api/v1/operational-alerts/refresh/", {}, format="json")
        self.assertEqual(warning.status_code, 200, warning.data)
        due_alert = OperationalAlert.objects.get(
            category="sdi_submission_due", source_type="SalesInvoice", source_id=str(invoice.pk)
        )
        self.assertEqual(due_alert.severity, OperationalAlert.Severity.WARNING)
        self.assertIn("尚无真实提交或送达回执", due_alert.detail)

        invoice.invoice_date = today - timedelta(days=13)
        invoice.save(update_fields=["invoice_date", "updated_at"])
        overdue = self.client.post("/api/v1/operational-alerts/refresh/", {}, format="json")
        self.assertEqual(overdue.status_code, 200, overdue.data)
        overdue_alert = OperationalAlert.objects.get(
            category="sdi_submission_overdue", source_type="SalesInvoice", source_id=str(invoice.pk)
        )
        self.assertEqual(overdue_alert.severity, OperationalAlert.Severity.CRITICAL)
        due_alert.refresh_from_db()
        self.assertEqual(due_alert.status, OperationalAlert.Status.RESOLVED)

    def test_refresh_creates_logistics_bill_alert_after_seven_days(self):
        order = SalesOrder.objects.create(
            number="SO-LOGISTICS-ALERT", customer=self.customer,
            order_date=timezone.localdate(), status=SalesOrder.Status.SHIPPED,
        )
        location = InventoryLocation.objects.create(
            code="LOGISTICS-ALERT-WH", name="Alert warehouse", kind=InventoryLocation.Kind.INTERNAL,
        )
        note = DeliveryNote.objects.create(
            number="DDT-LOGISTICS-ALERT", order=order, source_location=location,
            issue_date=timezone.localdate() - timedelta(days=8),
            shipping_address="Via Alert 1", tracking_number="TRK-ALERT",
            status=DeliveryNote.Status.SHIPPED,
            shipped_at=timezone.now() - timedelta(days=8), created_by=self.admin,
        )
        result = self.client.post("/api/v1/operational-alerts/refresh/", {}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        alert = OperationalAlert.objects.get(
            category="logistics_charge_missing", source_type="DeliveryNote", source_id=str(note.pk),
        )
        self.assertEqual(alert.status, OperationalAlert.Status.OPEN)
        self.assertIn("尚未登记物流账单", alert.title)

    def test_refresh_creates_receivable_alert_exactly_seven_days_before_due(self):
        today = timezone.localdate()
        inside = SalesInvoice.objects.create(
            number="INV-DUE-IN-7", customer=self.customer, invoice_date=today,
            due_date=today + timedelta(days=7), currency="USD", exchange_rate_to_eur="0.92",
            status=SalesInvoice.Status.ISSUED, created_by=self.admin,
        )
        outside = SalesInvoice.objects.create(
            number="INV-DUE-IN-8", customer=self.customer, invoice_date=today,
            due_date=today + timedelta(days=8), currency="EUR", exchange_rate_to_eur="1",
            status=SalesInvoice.Status.ISSUED, created_by=self.admin,
        )
        SalesInvoiceLine.objects.create(
            invoice=inside, description="Due in seven days", quantity="1", unit_price="100", vat_rate="0"
        )
        SalesInvoiceLine.objects.create(
            invoice=outside, description="Due in eight days", quantity="1", unit_price="100", vat_rate="0"
        )
        refreshed = self.client.post("/api/v1/operational-alerts/refresh/", {}, format="json")
        self.assertEqual(refreshed.status_code, 200, refreshed.data)
        alert = OperationalAlert.objects.get(
            category="receivable_due", source_type="SalesInvoice", source_id=str(inside.pk)
        )
        self.assertEqual(alert.due_date, inside.due_date)
        self.assertEqual(alert.severity, OperationalAlert.Severity.WARNING)
        self.assertIn("USD", alert.detail)
        self.assertFalse(OperationalAlert.objects.filter(
            category="receivable_due", source_type="SalesInvoice", source_id=str(outside.pk)
        ).exists())


class GoalAndPlanApiTests(APITestCase):
    def setUp(self):
        self.admin = get_user_model().objects.create_user("goal-admin", password="test-pass-123", is_superuser=True)
        self.client.force_authenticate(self.admin)

    def test_create_goal_and_action_plan(self):
        goal_response = self.client.post("/api/v1/business-goals/", {
            "title": "季度销售目标", "category": "sales", "period_type": "quarter",
            "owner_name": "Sales Team", "start_date": "2026-10-01", "end_date": "2026-12-31",
            "target_value": "100000", "current_value": "25000", "unit": "EUR",
            "weight": "60", "status": "active", "notes": "", "display_order": 1,
        }, format="json")
        self.assertEqual(goal_response.status_code, 201, goal_response.data)
        goal = BusinessGoal.objects.get()
        self.assertEqual(str(goal.progress_percent), "25.00")
        plan_response = self.client.post("/api/v1/action-plans/", {
            "goal": goal.id, "title": "完成重点客户报价", "owner_name": "Sales Team",
            "due_date": "2026-10-31", "priority": "high", "status": "in_progress",
            "notes": "", "display_order": 1,
        }, format="json")
        self.assertEqual(plan_response.status_code, 201, plan_response.data)
        self.assertEqual(ActionPlan.objects.get().goal, goal)

    def test_plan_due_date_must_be_inside_goal_period(self):
        goal = BusinessGoal.objects.create(
            title="月度目标", start_date=date(2026, 10, 1), end_date=date(2026, 10, 31), target_value=10,
        )
        response = self.client.post("/api/v1/action-plans/", {
            "goal": goal.id, "title": "越界计划", "due_date": "2026-11-01",
            "priority": "medium", "status": "todo", "display_order": 0,
        }, format="json")
        self.assertEqual(response.status_code, 400, response.data)

    def test_goals_cannot_be_hard_deleted(self):
        goal = BusinessGoal.objects.create(
            title="保留目标", start_date=date(2026, 10, 1), end_date=date(2026, 10, 31), target_value=10,
        )
        response = self.client.delete(f"/api/v1/business-goals/{goal.id}/")
        self.assertEqual(response.status_code, 405)
        self.assertTrue(BusinessGoal.objects.filter(pk=goal.pk).exists())

    def test_non_admin_can_read_but_cannot_write(self):
        user = get_user_model().objects.create_user("goal-reader", password="test-pass-123")
        user.groups.add(ensure_erp_roles()[SALES])
        self.client.force_authenticate(user)
        read = self.client.get("/api/v1/business-goals/")
        self.assertEqual(read.status_code, 200)
        write = self.client.post("/api/v1/business-goals/", {
            "title": "不可写目标", "category": "sales", "period_type": "month",
            "start_date": "2026-10-01", "end_date": "2026-10-31", "target_value": "1",
            "current_value": "0", "weight": "100", "status": "draft", "display_order": 0,
        }, format="json")
        self.assertEqual(write.status_code, 403)

    def test_period_filter_includes_goals_overlapping_selected_range(self):
        BusinessGoal.objects.create(
            title="跨季度目标",
            start_date=date(2026, 9, 1),
            end_date=date(2026, 11, 30),
            target_value=10,
        )
        BusinessGoal.objects.create(
            title="范围外目标",
            start_date=date(2027, 1, 1),
            end_date=date(2027, 1, 31),
            target_value=10,
        )

        response = self.client.get("/api/v1/business-goals/?start=2026-10-01&end=2026-10-31")

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([goal["title"] for goal in response.data["results"]], ["跨季度目标"])

    def test_assigned_user_can_report_progress_but_other_user_cannot(self):
        worker = get_user_model().objects.create_user("goal-worker", password="test-pass-123")
        outsider = get_user_model().objects.create_user("goal-outsider", password="test-pass-123")
        sales_group = ensure_erp_roles()[SALES]
        worker.groups.add(sales_group)
        outsider.groups.add(sales_group)
        goal = BusinessGoal.objects.create(
            title="协作目标",
            start_date=date(2026, 10, 1),
            end_date=date(2026, 12, 31),
            target_value=100,
            status=BusinessGoal.Status.ACTIVE,
        )
        stage = GoalStage.objects.create(
            goal=goal,
            name="任务执行",
            sequence=1,
            status=GoalStage.Status.ACTIVE,
        )
        plan = ActionPlan.objects.create(
            goal=goal,
            stage=stage,
            title="完成客户拜访",
            assignee=worker,
            due_date=date(2026, 11, 30),
            status=ActionPlan.Status.IN_PROGRESS,
        )

        self.client.force_authenticate(worker)
        response = self.client.post(
            f"/api/v1/action-plans/{plan.id}/report/",
            {
                "progress_percent": "40",
                "status": ActionPlan.Status.IN_PROGRESS,
                "stage": stage.id,
                "summary": "已经完成第一批客户拜访。",
                "blocker": "两家客户待确认采购预算。",
                "next_action": "下周继续跟进报价。",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.data)
        plan.refresh_from_db()
        self.assertEqual(str(plan.progress_percent), "40.00")
        self.assertEqual(TaskProgressReport.objects.filter(action_plan=plan, reporter=worker).count(), 1)

        self.client.force_authenticate(outsider)
        forbidden = self.client.post(
            f"/api/v1/action-plans/{plan.id}/report/",
            {
                "progress_percent": "50",
                "status": ActionPlan.Status.IN_PROGRESS,
                "stage": stage.id,
                "summary": "不应允许的汇报。",
            },
            format="json",
        )
        self.assertEqual(forbidden.status_code, 403, forbidden.data)
        self.assertEqual(TaskProgressReport.objects.filter(action_plan=plan).count(), 1)

    def test_task_stage_must_belong_to_same_goal(self):
        first = BusinessGoal.objects.create(
            title="目标一", start_date=date(2026, 10, 1), end_date=date(2026, 12, 31), target_value=10
        )
        second = BusinessGoal.objects.create(
            title="目标二", start_date=date(2026, 10, 1), end_date=date(2026, 12, 31), target_value=10
        )
        foreign_stage = GoalStage.objects.create(goal=second, name="外部阶段", sequence=1)

        response = self.client.post(
            "/api/v1/action-plans/",
            {
                "goal": first.id,
                "stage": foreign_stage.id,
                "title": "错误阶段任务",
                "due_date": "2026-11-30",
                "priority": "medium",
                "status": "todo",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 400, response.data)


class DashboardSummaryApiTests(APITestCase):
    def setUp(self):
        self.admin = get_user_model().objects.create_user(
            "dashboard-admin", password="test-pass-123", is_superuser=True
        )
        self.client.force_authenticate(self.admin)
        self.customer = Customer.objects.create(
            code="DASH-CUSTOMER", name="Dashboard customer", market=Customer.Market.ITALIAN
        )
        self.product = Product.objects.create(sku="DASH-NEG", name_zh="Negative stock product")
        self.counted_product = Product.objects.create(sku="DASH-COUNTED", name_zh="Counted product")
        self.internal = InventoryLocation.objects.create(
            code="DASH-MAIN", name="Dashboard main", kind=InventoryLocation.Kind.INTERNAL
        )
        self.customer_location = InventoryLocation.objects.create(
            code="DASH-CUSTOMER-LOC", name="Dashboard customer", kind=InventoryLocation.Kind.CUSTOMER
        )
        StockMovement.objects.create(
            product=self.product,
            source_location=self.internal,
            destination_location=self.customer_location,
            quantity=5,
            movement_type=StockMovement.MovementType.SHIPMENT,
            movement_date=timezone.now(),
            reference="DASH-SHIPMENT",
        )
        SalesOrder.objects.create(
            number="DASH-OPEN",
            customer=self.customer,
            order_date=timezone.localdate(),
            status=SalesOrder.Status.CONFIRMED,
        )
        SalesOrder.objects.create(
            number="DASH-COMPLETE",
            customer=self.customer,
            order_date=timezone.localdate(),
            status=SalesOrder.Status.SHIPPED,
        )
        inventory_count = InventoryCount.objects.create(
            number="DASH-COUNT", location=self.internal, status=InventoryCount.Status.COUNTING
        )
        InventoryCountLine.objects.create(
            inventory_count=inventory_count,
            product=self.product,
            expected_quantity=-5,
            counted_quantity=-5,
        )
        InventoryCountLine.objects.create(
            inventory_count=inventory_count,
            product=self.counted_product,
            expected_quantity=0,
        )
        InboundShipment.objects.create(
            reference="DASH-INBOUND",
            eta=timezone.localdate() - timedelta(days=1),
            target_location=self.internal,
            status=InboundShipment.Status.IN_TRANSIT,
        )
        goal = BusinessGoal.objects.create(
            title="Dashboard goal",
            start_date=timezone.localdate() - timedelta(days=30),
            end_date=timezone.localdate() + timedelta(days=30),
            target_value=100,
            current_value=25,
            status=BusinessGoal.Status.ACTIVE,
        )
        ActionPlan.objects.create(
            goal=goal,
            title="Overdue dashboard action",
            due_date=timezone.localdate() - timedelta(days=1),
            status=ActionPlan.Status.IN_PROGRESS,
        )
        SourceSnapshot.objects.create(
            source_type=SourceSnapshot.SourceType.PANDA,
            source_path="test-dashboard.sqlite",
            status=SourceSnapshot.Status.PARTIAL,
            total_records=10,
            matched_records=7,
            warning_records=3,
        )

    def test_dashboard_summary_returns_live_aggregates(self):
        response = self.client.get("/api/v1/dashboard-summary/")

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["sales"]["orders_open"], 1)
        self.assertEqual(response.data["sales"]["orders_completed"], 1)
        self.assertEqual(response.data["sales"]["fulfillment_rate"], 50.0)
        self.assertEqual(response.data["warehouse"]["negative_products"], 1)
        self.assertEqual(response.data["warehouse"]["active_counts"], 1)
        self.assertEqual(response.data["warehouse"]["count_progress"], 50.0)
        self.assertEqual(response.data["purchasing"]["inbound_overdue"], 1)
        self.assertEqual(response.data["goals"]["active"], 1)
        self.assertEqual(response.data["goals"]["average_progress"], 25.0)
        self.assertEqual(response.data["goals"]["overdue_actions"], 1)
        self.assertEqual(response.data["integrations"]["panda"]["warning_records"], 3)
        self.assertEqual(response.data["details"]["open_orders"][0]["number"], "DASH-OPEN")
        self.assertEqual(response.data["details"]["negative_stock"][0]["sku"], "DASH-NEG")
        self.assertEqual(response.data["details"]["inbound_risks"][0]["reference"], "DASH-INBOUND")
        self.assertEqual(response.data["details"]["goal_actions"][0]["title"], "Overdue dashboard action")
        self.assertEqual(len(response.data["workflow_breaks"]), 6)
        self.assertIn("inbound", {alert["target"] for alert in response.data["alerts"]})
        self.assertIn("products", {alert["target"] for alert in response.data["alerts"]})

    def test_dashboard_summary_requires_authentication(self):
        self.client.force_authenticate(user=None)
        response = self.client.get("/api/v1/dashboard-summary/")
        self.assertIn(response.status_code, [401, 403])


class ManagementAnalyticsApiTests(APITestCase):
    def setUp(self):
        self.admin = get_user_model().objects.create_user(
            "analytics-admin", password="test-pass-123", is_superuser=True
        )
        self.client.force_authenticate(self.admin)
        self.customer = Customer.objects.create(
            code="ANA-CUSTOMER", name="Analytics customer", market=Customer.Market.ITALIAN
        )
        self.product = Product.objects.create(
            sku="ANA-PRODUCT", name_zh="Analytics product", purchase_price="4.00"
        )
        self.order = SalesOrder.objects.create(
            number="ANA-ORDER", customer=self.customer, order_date=date(2026, 10, 5),
            source="manual", status=SalesOrder.Status.SHIPPED,
        )
        self.order_line = SalesOrderLine.objects.create(
            order=self.order, product=self.product, description="Analytics product",
            quantity="10", unit_price="12.00", discount_percent="0", vat_rate="22",
        )

    def test_period_analytics_returns_comparison_and_breakdowns(self):
        response = self.client.get("/api/v1/management-analytics/?start=2026-10-01&end=2026-10-10")

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["kpis"]["orders"]["value"], 1)
        self.assertEqual(response.data["kpis"]["sales_revenue"]["value"], "120.00")
        self.assertEqual(response.data["kpis"]["sales_revenue"]["previous_value"], "0.00")
        self.assertEqual(response.data["kpis"]["fulfillment_rate"]["value"], 100.0)
        self.assertEqual(response.data["kpis"]["gross_margin"]["status"], "unavailable")
        self.assertEqual(response.data["sales"]["top_customers"][0]["code"], "ANA-CUSTOMER")
        self.assertEqual(response.data["sales"]["top_products"][0]["sku"], "ANA-PRODUCT")
        self.assertEqual(response.data["period"]["previous_start"], "2026-09-21")
        self.assertEqual(response.data["period"]["previous_end"], "2026-09-30")

    def test_profitability_includes_expenses_and_marks_missing_inventory_cost(self):
        invoice = SalesInvoice.objects.create(
            number="ANA-INVOICE", customer=self.customer, order=self.order,
            invoice_date=date(2026, 10, 6), currency="EUR", exchange_rate_to_eur="1",
            status=SalesInvoice.Status.ISSUED,
        )
        SalesInvoiceLine.objects.create(
            invoice=invoice, product=self.product, order_line=self.order_line,
            description="Analytics product", quantity="10", unit_price="12", vat_rate="22",
        )
        ExpenseAllocation.objects.create(
            number="ANA-FREIGHT", expense_type=ExpenseAllocation.ExpenseType.FREIGHT,
            expense_date=date(2026, 10, 7), sales_order=self.order, product=self.product,
            amount="20", currency="EUR", exchange_rate_to_eur="1", created_by=self.admin,
        )

        response = self.client.get("/api/v1/management-analytics/?start=2026-10-01&end=2026-10-10")

        self.assertEqual(response.status_code, 200, response.data)
        order_row = response.data["sales"]["profitability"]["orders"][0]
        self.assertEqual(order_row["revenue"], "120.00")
        self.assertEqual(order_row["other_expense"], "20.00")
        self.assertIsNone(order_row["profit"])
        self.assertFalse(order_row["cost_complete"])
        self.assertIn("expense:freight", order_row["cost_sources"])

    def test_invalid_period_is_rejected(self):
        response = self.client.get("/api/v1/management-analytics/?start=2026-10-10&end=2026-10-01")
        self.assertEqual(response.status_code, 400, response.data)

    def test_management_analytics_requires_authentication(self):
        self.client.force_authenticate(user=None)
        response = self.client.get("/api/v1/management-analytics/")
        self.assertIn(response.status_code, [401, 403])


class CustomReportApiTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("report-admin", password="test-pass-123")
        self.client.force_authenticate(self.user)
        Product.objects.create(sku="REPORT-001", ean="8050000000001", name_zh="Report product")

    def test_create_preview_run_and_export_report(self):
        created = self.client.post("/api/v1/custom-reports/", {
            "name": "Product report", "source": "products", "columns": ["sku", "name"],
            "filters": {"search": "REPORT-001"}, "frequency": "manual",
            "recipients": ["finance@example.com"], "active": True,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        report_id = created.data["id"]

        preview = self.client.get(f"/api/v1/custom-reports/{report_id}/preview/")
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data["total"], 1)
        self.assertEqual(preview.data["rows"][0]["sku"], "REPORT-001")

        run = self.client.post(f"/api/v1/custom-reports/{report_id}/run/", {"queue_email": True}, format="json")
        self.assertEqual(run.status_code, 200, run.data)
        self.assertEqual(run.data["row_count"], 1)
        self.assertEqual(CustomReport.objects.get(pk=report_id).runs.count(), 1)
        from integrations.models import OutboundEmail
        self.assertTrue(OutboundEmail.objects.filter(entity_type="CustomReport", recipient_email="finance@example.com").exists())

        exported = self.client.get(f"/api/v1/custom-reports/{report_id}/export/")
        self.assertEqual(exported.status_code, 200)
        self.assertEqual(exported["Content-Type"], "text/csv; charset=utf-8")
        self.assertIn(b"REPORT-001", exported.content)

    def test_invalid_report_column_is_rejected(self):
        response = self.client.post("/api/v1/custom-reports/", {
            "name": "Invalid report", "source": "products", "columns": ["password"],
            "frequency": "manual", "recipients": [], "active": True,
        }, format="json")
        self.assertEqual(response.status_code, 400, response.data)
