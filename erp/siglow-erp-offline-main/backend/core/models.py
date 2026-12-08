from decimal import Decimal
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class AuditEvent(models.Model):
    occurred_at = models.DateTimeField(auto_now_add=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    action = models.CharField(max_length=80)
    entity_type = models.CharField(max_length=80)
    entity_id = models.CharField(max_length=80)
    before = models.JSONField(default=dict, blank=True)
    after = models.JSONField(default=dict, blank=True)
    source = models.CharField(max_length=40, default="ui")
    correlation_id = models.CharField(max_length=120, blank=True)

    class Meta:
        ordering = ["-occurred_at"]


class AccountingPeriod(TimeStampedModel):
    name = models.CharField(max_length=80, unique=True)
    start_date = models.DateField()
    end_date = models.DateField()
    is_locked = models.BooleanField(default=False)
    locked_at = models.DateTimeField(null=True, blank=True)
    locked_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-start_date"]


class ApprovalRequest(TimeStampedModel):
    class Status(models.TextChoices):
        PENDING = "pending", "待审批"
        APPROVED = "approved", "已批准"
        REJECTED = "rejected", "已拒绝"
        CANCELLED = "cancelled", "已取消"

    request_type = models.CharField(max_length=40, db_index=True)
    entity_type = models.CharField(max_length=80)
    entity_id = models.CharField(max_length=80)
    summary = models.CharField(max_length=255)
    payload = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING, db_index=True)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="approval_requests")
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="reviewed_approval_requests")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["entity_type", "entity_id", "status"])]


class DocumentAttachment(TimeStampedModel):
    entity_type = models.CharField(max_length=80, db_index=True)
    entity_id = models.CharField(max_length=80, db_index=True)
    category = models.CharField(max_length=40, blank=True)
    file = models.FileField(upload_to="attachments/%Y/%m/")
    original_name = models.CharField(max_length=255)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-created_at"]


class OperationalAlert(TimeStampedModel):
    class Severity(models.TextChoices):
        INFO = "info", "提示"
        WARNING = "warning", "警告"
        CRITICAL = "critical", "严重"

    class Status(models.TextChoices):
        OPEN = "open", "待处理"
        ACKNOWLEDGED = "acknowledged", "已确认"
        RESOLVED = "resolved", "已解决"
        DISMISSED = "dismissed", "已忽略"

    category = models.CharField(max_length=40, db_index=True)
    severity = models.CharField(max_length=20, choices=Severity.choices, default=Severity.WARNING)
    title = models.CharField(max_length=180)
    detail = models.TextField(blank=True)
    source_type = models.CharField(max_length=80, blank=True)
    source_id = models.CharField(max_length=80, blank=True)
    due_date = models.DateField(null=True, blank=True, db_index=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.OPEN, db_index=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="assigned_operational_alerts",
    )
    acknowledged_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="acknowledged_operational_alerts",
    )
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolution_note = models.TextField(blank=True)

    class Meta:
        ordering = ["status", "-severity", "due_date", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["category", "source_type", "source_id"],
                condition=~models.Q(source_id=""),
                name="uq_active_alert_source",
            )
        ]


class BusinessGoal(TimeStampedModel):
    class Category(models.TextChoices):
        SALES = "sales", "销售"
        INVENTORY = "inventory", "库存"
        PURCHASING = "purchasing", "采购"
        FINANCE = "finance", "财务"
        OPERATIONS = "operations", "运营"
        OTHER = "other", "其他"

    class PeriodType(models.TextChoices):
        YEAR = "year", "年度"
        QUARTER = "quarter", "季度"
        MONTH = "month", "月度"
        CUSTOM = "custom", "自定义"

    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ACTIVE = "active", "进行中"
        PAUSED = "paused", "已暂停"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    class Scope(models.TextChoices):
        COMPANY = "company", "公司"
        DEPARTMENT = "department", "部门"
        PERSONAL = "personal", "个人"

    class Aggregation(models.TextChoices):
        MANUAL = "manual", "人工维护"
        WEIGHTED = "weighted", "子目标加权"
        METRIC = "metric", "业务指标"

    class MetricSource(models.TextChoices):
        MANUAL = "manual", "人工录入"
        SALES_REVENUE = "sales_revenue", "销售收入"
        COLLECTION_RATE = "collection_rate", "回款率"
        PURCHASE_COMPLETION = "purchase_completion", "采购完成率"
        INVENTORY_AVAILABLE = "inventory_available", "可用库存"

    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="children"
    )
    title = models.CharField(max_length=180)
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.OPERATIONS)
    period_type = models.CharField(max_length=20, choices=PeriodType.choices, default=PeriodType.QUARTER)
    scope_type = models.CharField(max_length=20, choices=Scope.choices, default=Scope.COMPANY)
    aggregation_method = models.CharField(max_length=20, choices=Aggregation.choices, default=Aggregation.MANUAL)
    metric_source = models.CharField(max_length=30, choices=MetricSource.choices, default=MetricSource.MANUAL)
    metric_config = models.JSONField(default=dict, blank=True)
    owner_name = models.CharField(max_length=120, blank=True)
    start_date = models.DateField()
    end_date = models.DateField()
    target_value = models.DecimalField(max_digits=18, decimal_places=2, validators=[MinValueValidator(Decimal("0"))])
    current_value = models.DecimalField(max_digits=18, decimal_places=2, default=0, validators=[MinValueValidator(Decimal("0"))])
    unit = models.CharField(max_length=30, blank=True)
    weight = models.DecimalField(max_digits=5, decimal_places=2, default=100, validators=[MinValueValidator(Decimal("0"))])
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField(blank=True)
    acceptance_criteria = models.TextField(blank=True)
    acceptance_note = models.TextField(blank=True)
    accepted_at = models.DateTimeField(null=True, blank=True)
    baseline_locked_at = models.DateTimeField(null=True, blank=True)
    version = models.PositiveIntegerField(default=1)
    display_order = models.PositiveIntegerField(default=0)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="owned_business_goals",
    )
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="created_business_goals")
    accepted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="accepted_business_goals")
    baseline_locked_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="baseline_locked_business_goals")

    class Meta:
        ordering = ["display_order", "end_date", "id"]
        indexes = [
            models.Index(fields=["parent", "display_order"], name="core_goal_parent_order_idx"),
            models.Index(fields=["scope_type", "status"], name="core_goal_scope_status_idx"),
        ]

    @property
    def achievement_percent(self):
        if self.target_value <= 0:
            return Decimal("100") if self.status == self.Status.COMPLETED else Decimal("0")
        return min(self.current_value / self.target_value * Decimal("100"), Decimal("999.99"))

    @property
    def progress_percent(self):
        if self.aggregation_method == self.Aggregation.WEIGHTED:
            children = list(self.children.all())
            if children:
                total_weight = sum((child.weight for child in children), Decimal("0"))
                if total_weight > 0:
                    return min(sum((child.progress_percent * child.weight for child in children), Decimal("0")) / total_weight, Decimal("100"))
        return min(self.achievement_percent, Decimal("100"))

    @property
    def hierarchy_depth(self):
        depth, node, visited = 0, self.parent, {self.pk}
        while node is not None and node.pk not in visited:
            visited.add(node.pk)
            depth += 1
            node = node.parent
        return depth

    def __str__(self):
        return self.title


class GoalStage(TimeStampedModel):
    class Status(models.TextChoices):
        PLANNED = "planned", "未开始"
        ACTIVE = "active", "进行中"
        COMPLETED = "completed", "已完成"
        BLOCKED = "blocked", "受阻"

    goal = models.ForeignKey(BusinessGoal, on_delete=models.CASCADE, related_name="stages")
    name = models.CharField(max_length=120)
    sequence = models.PositiveIntegerField(default=1)
    start_date = models.DateField(null=True, blank=True)
    end_date = models.DateField(null=True, blank=True)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="owned_goal_stages",
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PLANNED)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["sequence", "id"]
        constraints = [
            models.UniqueConstraint(fields=["goal", "sequence"], name="uq_goal_stage_sequence"),
        ]

    def __str__(self):
        return f"{self.goal.title} - {self.name}"


class ActionPlan(TimeStampedModel):
    class Priority(models.TextChoices):
        LOW = "low", "低"
        MEDIUM = "medium", "中"
        HIGH = "high", "高"
        URGENT = "urgent", "紧急"

    class Status(models.TextChoices):
        TODO = "todo", "待开始"
        IN_PROGRESS = "in_progress", "进行中"
        DONE = "done", "已完成"
        BLOCKED = "blocked", "受阻"
        CANCELLED = "cancelled", "已取消"

    goal = models.ForeignKey(BusinessGoal, on_delete=models.PROTECT, related_name="action_plans")
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="children")
    predecessors = models.ManyToManyField("self", symmetrical=False, blank=True, related_name="successors")
    stage = models.ForeignKey(
        GoalStage, null=True, blank=True, on_delete=models.SET_NULL, related_name="action_plans"
    )
    title = models.CharField(max_length=180)
    owner_name = models.CharField(max_length=120, blank=True)
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="assigned_action_plans",
    )
    collaborators = models.ManyToManyField(
        settings.AUTH_USER_MODEL, blank=True, related_name="collaborating_action_plans"
    )
    due_date = models.DateField(null=True, blank=True)
    priority = models.CharField(max_length=20, choices=Priority.choices, default=Priority.MEDIUM)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.TODO)
    notes = models.TextField(blank=True)
    progress_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))],
    )
    weight = models.DecimalField(max_digits=5, decimal_places=2, default=100, validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))])
    blocked_reason = models.TextField(blank=True)
    next_action = models.TextField(blank=True)
    acceptance_criteria = models.TextField(blank=True)
    acceptance_note = models.TextField(blank=True)
    accepted_at = models.DateTimeField(null=True, blank=True)
    override_reason = models.TextField(blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    display_order = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="created_action_plans")
    accepted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="accepted_action_plans")

    class Meta:
        ordering = ["display_order", "due_date", "id"]
        indexes = [
            models.Index(fields=["parent", "display_order"], name="core_task_parent_order_idx"),
        ]

    @property
    def effective_progress_percent(self):
        children = list(self.children.all())
        if not children:
            return self.progress_percent
        total_weight = sum((child.weight for child in children), Decimal("0"))
        if total_weight <= 0:
            return self.progress_percent
        return min(sum((child.effective_progress_percent * child.weight for child in children), Decimal("0")) / total_weight, Decimal("100"))

    @property
    def hierarchy_depth(self):
        depth, node, visited = 0, self.parent, {self.pk}
        while node is not None and node.pk not in visited:
            visited.add(node.pk)
            depth += 1
            node = node.parent
        return depth

    def __str__(self):
        return self.title


class TaskProgressReport(TimeStampedModel):
    action_plan = models.ForeignKey(ActionPlan, on_delete=models.PROTECT, related_name="progress_reports")
    reporter = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        on_delete=models.SET_NULL,
        related_name="task_progress_reports",
    )
    progress_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))],
    )
    status = models.CharField(max_length=20, choices=ActionPlan.Status.choices)
    stage = models.ForeignKey(
        GoalStage, null=True, blank=True, on_delete=models.PROTECT, related_name="progress_reports"
    )
    summary = models.TextField()
    blocker = models.TextField(blank=True)
    next_action = models.TextField(blank=True)

    class Meta:
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return f"{self.action_plan.title} @ {self.created_at:%Y-%m-%d %H:%M}"


class CustomReport(TimeStampedModel):
    class Source(models.TextChoices):
        PRODUCTS = "products", "商品资料"
        INVENTORY = "inventory", "库存余额"
        SALES_ORDERS = "sales_orders", "销售订单"
        PURCHASE_ORDERS = "purchase_orders", "采购订单"

    class Frequency(models.TextChoices):
        MANUAL = "manual", "手动"
        DAILY = "daily", "每天"
        WEEKLY = "weekly", "每周"
        MONTHLY = "monthly", "每月"

    name = models.CharField(max_length=160)
    source = models.CharField(max_length=30, choices=Source.choices)
    columns = models.JSONField(default=list)
    filters = models.JSONField(default=dict, blank=True)
    frequency = models.CharField(max_length=20, choices=Frequency.choices, default=Frequency.MANUAL)
    next_run_at = models.DateTimeField(null=True, blank=True)
    recipients = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)
    last_run_at = models.DateTimeField(null=True, blank=True)
    last_run_status = models.CharField(max_length=30, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="custom_reports"
    )

    class Meta:
        ordering = ["name"]


class CustomReportRun(TimeStampedModel):
    class Status(models.TextChoices):
        SUCCESS = "success", "成功"
        FAILED = "failed", "失败"

    report = models.ForeignKey(CustomReport, on_delete=models.CASCADE, related_name="runs")
    status = models.CharField(max_length=20, choices=Status.choices)
    row_count = models.PositiveIntegerField(default=0)
    file = models.FileField(upload_to="reports/%Y/%m/", blank=True)
    error = models.TextField(blank=True)
    executed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="custom_report_runs",
    )

    class Meta:
        ordering = ["-created_at"]
