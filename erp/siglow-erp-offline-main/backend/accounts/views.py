from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.db import transaction
from django.db.models import Count
from rest_framework import decorators, response, status, viewsets

from core.models import AuditEvent
from .permissions import ADMIN
from .serializers import RoleSerializer, UserAdminSerializer
from .services import ensure_erp_roles


class RoleAdminViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = RoleSerializer

    def get_queryset(self):
        ensure_erp_roles()
        return Group.objects.filter(name__in=ensure_erp_roles().keys()).annotate(user_count=Count("user")).order_by("name")


class UserAdminViewSet(viewsets.ModelViewSet):
    serializer_class = UserAdminSerializer
    queryset = get_user_model().objects.prefetch_related("groups").order_by("username")
    http_method_names = ["get", "post", "put", "patch", "head", "options"]

    @transaction.atomic
    def perform_create(self, serializer):
        user = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user, action="user.create", entity_type="User", entity_id=str(user.pk),
            after={"username": user.username, "roles": list(user.groups.values_list("name", flat=True))}, source="ui",
        )

    @transaction.atomic
    def perform_update(self, serializer):
        target = self.get_object()
        before = {"is_active": target.is_active, "roles": list(target.groups.values_list("name", flat=True))}
        if target == self.request.user and self.request.data.get("is_active") is False:
            from rest_framework.exceptions import ValidationError
            raise ValidationError("不能停用当前登录用户。")
        user = serializer.save()
        if target.groups.filter(name=ADMIN).exists() and not user.groups.filter(name=ADMIN).exists():
            remaining = get_user_model().objects.filter(is_active=True, groups__name=ADMIN).exclude(pk=user.pk).exists()
            if not remaining:
                from rest_framework.exceptions import ValidationError
                raise ValidationError("系统必须保留至少一个启用的 ERP 管理员。")
        AuditEvent.objects.create(
            actor=self.request.user, action="user.update", entity_type="User", entity_id=str(user.pk),
            before=before,
            after={"is_active": user.is_active, "roles": list(user.groups.values_list("name", flat=True))}, source="ui",
        )

    @decorators.action(detail=True, methods=["post"], url_path="reset-password")
    def reset_password(self, request, pk=None):
        password = request.data.get("password", "")
        if len(password) < 10:
            return response.Response({"detail": "临时密码至少 10 位。"}, status=status.HTTP_400_BAD_REQUEST)
        user = self.get_object()
        user.set_password(password)
        user.save(update_fields=["password"])
        AuditEvent.objects.create(
            actor=request.user, action="user.password_reset", entity_type="User", entity_id=str(user.pk),
            after={"username": user.username}, source="ui",
        )
        return response.Response({"detail": "密码已重置。"})
