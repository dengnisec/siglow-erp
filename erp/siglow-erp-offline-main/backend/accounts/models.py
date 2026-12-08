from django.conf import settings
from django.contrib.auth.models import Group
from django.db import models
from core.models import TimeStampedModel


class UserProfile(TimeStampedModel):
    class DataScope(models.TextChoices):
        ALL = "all", "全部数据"
        DEPARTMENT = "department", "本部门数据"
        OWN = "own", "本人数据"

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="erp_profile")
    employee_code = models.CharField(max_length=40, blank=True)
    department = models.CharField(max_length=80, blank=True)
    job_title = models.CharField(max_length=80, blank=True)
    data_scope = models.CharField(max_length=20, choices=DataScope.choices, default=DataScope.OWN)
    active_from = models.DateField(null=True, blank=True)
    active_until = models.DateField(null=True, blank=True)
    force_password_change = models.BooleanField(default=False)
    last_access_review_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["user__username"]


class RoleAccessRule(TimeStampedModel):
    class DataScope(models.TextChoices):
        ALL = "all", "全部数据"
        DEPARTMENT = "department", "本部门数据"
        OWN = "own", "本人数据"

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="erp_access_rules")
    resource = models.CharField(max_length=100, help_text="DRF basename，例如 product、sales-order")
    can_read = models.BooleanField(default=True)
    can_create = models.BooleanField(default=False)
    can_update = models.BooleanField(default=False)
    can_delete = models.BooleanField(default=False)
    can_approve = models.BooleanField(default=False)
    can_import = models.BooleanField(default=False)
    can_export = models.BooleanField(default=False)
    can_send = models.BooleanField(default=False)
    data_scope = models.CharField(max_length=20, choices=DataScope.choices, default=DataScope.OWN)
    allowed_fields = models.JSONField(default=list, blank=True)
    denied_fields = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["group__name", "resource"]
        constraints = [models.UniqueConstraint(fields=["group", "resource"], name="uq_role_access_resource")]

    def __str__(self):
        return f"{self.group.name}: {self.resource}"