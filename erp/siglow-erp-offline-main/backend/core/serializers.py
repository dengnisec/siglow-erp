from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import serializers

from .models import (
    AccountingPeriod, ActionPlan, ApprovalRequest, AuditEvent, BusinessGoal, DocumentAttachment,
    CustomReport, CustomReportRun, GoalStage, OperationalAlert, TaskProgressReport,
)


class AccountingPeriodSerializer(serializers.ModelSerializer):
    class Meta:
        model = AccountingPeriod
        fields = "__all__"
        read_only_fields = ["locked_at", "locked_by"]

    def validate(self, attrs):
        start_date = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end_date = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start_date and end_date and end_date < start_date:
            raise serializers.ValidationError({"end_date": "结束日期不能早于开始日期。"})
        if start_date and end_date:
            overlapping = AccountingPeriod.objects.filter(
                start_date__lte=end_date,
                end_date__gte=start_date,
            )
            if self.instance:
                overlapping = overlapping.exclude(pk=self.instance.pk)
            if overlapping.exists():
                raise serializers.ValidationError("会计期间不能与现有期间重叠。")
        return attrs


class ApprovalRequestSerializer(serializers.ModelSerializer):
    requested_by_name = serializers.CharField(source="requested_by.username", read_only=True, allow_null=True)
    reviewed_by_name = serializers.CharField(source="reviewed_by.username", read_only=True, allow_null=True)

    class Meta:
        model = ApprovalRequest
        fields = "__all__"
        read_only_fields = ["status", "requested_by", "reviewed_by", "reviewed_at"]


class DocumentAttachmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = DocumentAttachment
        fields = "__all__"
        read_only_fields = ["uploaded_by"]

    def validate_file(self, value):
        allowed = {"pdf", "png", "jpg", "jpeg", "webp", "xlsx", "xls", "csv"}
        extension = value.name.rsplit(".", 1)[-1].lower() if "." in value.name else ""
        if extension not in allowed:
            raise serializers.ValidationError("不支持该附件格式。")
        if value.size > 10 * 1024 * 1024:
            raise serializers.ValidationError("附件不能超过 10 MB。")
        return value


class TeamMemberSerializer(serializers.ModelSerializer):
    display_name = serializers.SerializerMethodField()

    class Meta:
        model = get_user_model()
        fields = ["id", "username", "first_name", "last_name", "display_name"]

    def get_display_name(self, obj):
        return obj.get_full_name() or obj.username


class GoalStageSerializer(serializers.ModelSerializer):
    owner_name = serializers.SerializerMethodField()
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    task_count = serializers.IntegerField(source="action_plans.count", read_only=True)
    completed_task_count = serializers.SerializerMethodField()

    class Meta:
        model = GoalStage
        fields = "__all__"

    def get_owner_name(self, obj):
        return (obj.owner.get_full_name() or obj.owner.username) if obj.owner else ""

    def get_completed_task_count(self, obj):
        return obj.action_plans.filter(status=ActionPlan.Status.DONE).count()

    def validate(self, attrs):
        goal = attrs.get("goal", getattr(self.instance, "goal", None))
        start_date = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end_date = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start_date and end_date and end_date < start_date:
            raise serializers.ValidationError({"end_date": "阶段结束日期不能早于开始日期。"})
        if goal and start_date and start_date < goal.start_date:
            raise serializers.ValidationError({"start_date": "阶段开始日期不能早于目标开始日期。"})
        if goal and end_date and end_date > goal.end_date:
            raise serializers.ValidationError({"end_date": "阶段结束日期不能晚于目标结束日期。"})
        return attrs


class TaskProgressReportSerializer(serializers.ModelSerializer):
    reporter_name = serializers.SerializerMethodField()
    stage_name = serializers.CharField(source="stage.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = TaskProgressReport
        fields = "__all__"
        read_only_fields = ["action_plan", "reporter"]

    def get_reporter_name(self, obj):
        return (obj.reporter.get_full_name() or obj.reporter.username) if obj.reporter else "系统"


class TaskProgressReportCreateSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField(required=False)
    progress_percent = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=0, max_value=100)
    status = serializers.ChoiceField(choices=ActionPlan.Status.choices)
    stage = serializers.PrimaryKeyRelatedField(queryset=GoalStage.objects.all(), allow_null=True, required=False)
    summary = serializers.CharField()
    blocker = serializers.CharField(required=False, allow_blank=True)
    next_action = serializers.CharField(required=False, allow_blank=True)

    def validate_stage(self, stage):
        plan = self.context["action_plan"]
        if stage and stage.goal_id != plan.goal_id:
            raise serializers.ValidationError("任务阶段必须属于同一个目标。")
        return stage

    def validate(self, attrs):
        if attrs.get("status") == ActionPlan.Status.DONE and attrs.get("progress_percent") != 100:
            raise serializers.ValidationError({"progress_percent": "任务完成时进度必须为 100%。"})
        return attrs


class ActionPlanSerializer(serializers.ModelSerializer):
    goal_title = serializers.CharField(source="goal.title", read_only=True)
    parent_title = serializers.CharField(source="parent.title", read_only=True, default="")
    priority_label = serializers.CharField(source="get_priority_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    stage_name = serializers.CharField(source="stage.name", read_only=True)
    assignee_name = serializers.SerializerMethodField()
    collaborator_names = serializers.SerializerMethodField()
    progress_reports = TaskProgressReportSerializer(many=True, read_only=True)
    child_task_count = serializers.IntegerField(source="children.count", read_only=True)
    effective_progress_percent = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)
    hierarchy_depth = serializers.IntegerField(read_only=True)

    class Meta:
        model = ActionPlan
        fields = "__all__"
        read_only_fields = ["created_by", "completed_at", "accepted_by", "accepted_at", "acceptance_note"]

    def get_assignee_name(self, obj):
        return (obj.assignee.get_full_name() or obj.assignee.username) if obj.assignee else obj.owner_name

    def get_collaborator_names(self, obj):
        return [user.get_full_name() or user.username for user in obj.collaborators.all()]

    def _would_cycle(self, parent):
        current, seen = parent, set()
        while current:
            if self.instance and current.pk == self.instance.pk:
                return True
            if current.pk in seen:
                return True
            seen.add(current.pk)
            current = current.parent
        return False

    def validate(self, attrs):
        goal = attrs.get("goal", getattr(self.instance, "goal", None))
        parent = attrs.get("parent", getattr(self.instance, "parent", None))
        due_date = attrs.get("due_date", getattr(self.instance, "due_date", None))
        stage = attrs.get("stage", getattr(self.instance, "stage", None))
        status_value = attrs.get("status", getattr(self.instance, "status", ActionPlan.Status.TODO))
        override_reason = attrs.get("override_reason", getattr(self.instance, "override_reason", ""))
        predecessors = attrs.get("predecessors")
        if goal and due_date and not (goal.start_date <= due_date <= goal.end_date):
            raise serializers.ValidationError({"due_date": "计划截止日期必须位于目标周期内。"})
        if goal and stage and stage.goal_id != goal.id:
            raise serializers.ValidationError({"stage": "任务阶段必须属于同一个目标。"})
        if parent:
            if goal and parent.goal_id != goal.id:
                raise serializers.ValidationError({"parent": "父任务必须属于同一个目标。"})
            if self._would_cycle(parent):
                raise serializers.ValidationError({"parent": "任务层级不能形成循环。"})
            if parent.hierarchy_depth + 1 > 5:
                raise serializers.ValidationError({"parent": "任务最多允许 5 层。"})
            if due_date and parent.due_date and due_date > parent.due_date:
                raise serializers.ValidationError({"due_date": "子任务截止日期不能晚于父任务。"})
        if predecessors is not None:
            for predecessor in predecessors:
                if self.instance and predecessor.pk == self.instance.pk:
                    raise serializers.ValidationError({"predecessors": "任务不能依赖自身。"})
                if goal and predecessor.goal_id != goal.id:
                    raise serializers.ValidationError({"predecessors": "前置任务必须属于同一个目标。"})
        if status_value == ActionPlan.Status.DONE and self.instance and not override_reason.strip():
            if self.instance.children.exclude(status__in=[ActionPlan.Status.DONE, ActionPlan.Status.CANCELLED]).exists():
                raise serializers.ValidationError({"status": "仍有未完成子任务；如需例外完成，请填写覆盖原因。"})
            if self.instance.predecessors.exclude(status=ActionPlan.Status.DONE).exists():
                raise serializers.ValidationError({"status": "前置任务尚未完成；如需例外完成，请填写覆盖原因。"})
        return attrs


class BusinessGoalSerializer(serializers.ModelSerializer):
    action_plans = ActionPlanSerializer(many=True, read_only=True)
    stages = GoalStageSerializer(many=True, read_only=True)
    parent_title = serializers.CharField(source="parent.title", read_only=True, default="")
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    period_type_label = serializers.CharField(source="get_period_type_display", read_only=True)
    scope_type_label = serializers.CharField(source="get_scope_type_display", read_only=True)
    aggregation_method_label = serializers.CharField(source="get_aggregation_method_display", read_only=True)
    metric_source_label = serializers.CharField(source="get_metric_source_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    progress_percent = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)
    achievement_percent = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=True)
    hierarchy_depth = serializers.IntegerField(read_only=True)
    owner_display = serializers.SerializerMethodField()
    child_goal_count = serializers.IntegerField(source="children.count", read_only=True)
    task_count = serializers.IntegerField(source="action_plans.count", read_only=True)
    completed_task_count = serializers.SerializerMethodField()
    overdue_task_count = serializers.SerializerMethodField()

    class Meta:
        model = BusinessGoal
        fields = "__all__"
        read_only_fields = [
            "created_by", "accepted_by", "accepted_at", "baseline_locked_at",
            "baseline_locked_by", "version",
        ]

    def get_owner_display(self, obj):
        if obj.owner:
            return obj.owner.get_full_name() or obj.owner.username
        return obj.owner_name

    def get_completed_task_count(self, obj):
        return obj.action_plans.filter(status=ActionPlan.Status.DONE).count()

    def get_overdue_task_count(self, obj):
        return obj.action_plans.filter(due_date__lt=timezone.localdate()).exclude(
            status__in=[ActionPlan.Status.DONE, ActionPlan.Status.CANCELLED]
        ).count()

    def _would_cycle(self, parent):
        current, seen = parent, set()
        while current:
            if self.instance and current.pk == self.instance.pk:
                return True
            if current.pk in seen:
                return True
            seen.add(current.pk)
            current = current.parent
        return False

    def validate(self, attrs):
        start_date = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end_date = attrs.get("end_date", getattr(self.instance, "end_date", None))
        weight = attrs.get("weight", getattr(self.instance, "weight", None))
        parent = attrs.get("parent", getattr(self.instance, "parent", None))
        status_value = attrs.get("status", getattr(self.instance, "status", BusinessGoal.Status.DRAFT))
        acceptance_note = attrs.get("acceptance_note", getattr(self.instance, "acceptance_note", ""))
        if start_date and end_date and end_date < start_date:
            raise serializers.ValidationError({"end_date": "结束日期不能早于开始日期。"})
        if weight is not None and weight > 100:
            raise serializers.ValidationError({"weight": "目标权重不能超过 100。"})
        if parent:
            if self._would_cycle(parent):
                raise serializers.ValidationError({"parent": "目标层级不能形成循环。"})
            if parent.hierarchy_depth + 1 > 4:
                raise serializers.ValidationError({"parent": "目标最多允许 4 层。"})
            if start_date and start_date < parent.start_date:
                raise serializers.ValidationError({"start_date": "子目标开始日期不能早于父目标。"})
            if end_date and end_date > parent.end_date:
                raise serializers.ValidationError({"end_date": "子目标结束日期不能晚于父目标。"})
        if self.instance and self.instance.baseline_locked_at:
            protected = ("start_date", "end_date", "target_value", "weight", "owner", "parent")
            changed = [name for name in protected if name in attrs and attrs[name] != getattr(self.instance, name)]
            if changed and not acceptance_note.strip():
                raise serializers.ValidationError({"acceptance_note": "基线已锁定，变更目标基线必须填写变更原因。"})
        if status_value == BusinessGoal.Status.COMPLETED and self.instance and not acceptance_note.strip():
            if self.instance.children.exclude(status__in=[BusinessGoal.Status.COMPLETED, BusinessGoal.Status.CANCELLED]).exists():
                raise serializers.ValidationError({"status": "仍有未完成子目标；如需例外完成，请填写验收说明。"})
            if self.instance.action_plans.exclude(status__in=[ActionPlan.Status.DONE, ActionPlan.Status.CANCELLED]).exists():
                raise serializers.ValidationError({"status": "仍有未完成任务；如需例外完成，请填写验收说明。"})
        return attrs


class OperationalAlertSerializer(serializers.ModelSerializer):
    assigned_to_name = serializers.CharField(source="assigned_to.username", read_only=True, default="")

    class Meta:
        model = OperationalAlert
        fields = "__all__"
        read_only_fields = ["acknowledged_by", "acknowledged_at", "resolved_at"]


class AuditEventSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source="actor.username", read_only=True, default="system")

    class Meta:
        model = AuditEvent
        fields = "__all__"


class CustomReportRunSerializer(serializers.ModelSerializer):
    file_url = serializers.SerializerMethodField()

    class Meta:
        model = CustomReportRun
        fields = "__all__"
        read_only_fields = ["report", "status", "row_count", "file", "error", "executed_by"]

    def get_file_url(self, obj):
        return obj.file.url if obj.file else ""


class CustomReportSerializer(serializers.ModelSerializer):
    runs = CustomReportRunSerializer(many=True, read_only=True)
    source_label = serializers.CharField(source="get_source_display", read_only=True)
    frequency_label = serializers.CharField(source="get_frequency_display", read_only=True)

    class Meta:
        model = CustomReport
        fields = "__all__"
        read_only_fields = ["last_run_at", "last_run_status", "created_by"]

    def validate_columns(self, value):
        from .reporting import SOURCE_COLUMNS
        source = self.initial_data.get("source") or getattr(self.instance, "source", None)
        invalid = [column for column in value if column not in SOURCE_COLUMNS.get(source, {})]
        if invalid:
            raise serializers.ValidationError(f"不支持的字段：{', '.join(invalid)}")
        return value
