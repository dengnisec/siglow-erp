from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from rest_framework import serializers

from .permissions import ROLE_NAMES


class RoleSerializer(serializers.ModelSerializer):
    user_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Group
        fields = ["id", "name", "user_count"]
        read_only_fields = ["name", "user_count"]


class UserAdminSerializer(serializers.ModelSerializer):
    role_ids = serializers.PrimaryKeyRelatedField(
        source="groups", many=True, queryset=Group.objects.filter(name__in=ROLE_NAMES), required=False,
    )
    role_names = serializers.SlugRelatedField(source="groups", many=True, read_only=True, slug_field="name")
    password = serializers.CharField(write_only=True, required=False, allow_blank=False, min_length=10)

    class Meta:
        model = get_user_model()
        fields = [
            "id", "username", "first_name", "last_name", "email", "is_active", "is_superuser",
            "last_login", "date_joined", "role_ids", "role_names", "password",
        ]
        read_only_fields = ["is_superuser", "last_login", "date_joined"]

    def create(self, validated_data):
        password = validated_data.pop("password", None)
        groups = validated_data.pop("groups", [])
        user = get_user_model().objects.create_user(password=password, **validated_data)
        user.groups.set(groups)
        return user

    def update(self, instance, validated_data):
        password = validated_data.pop("password", None)
        groups = validated_data.pop("groups", None)
        instance = super().update(instance, validated_data)
        if password:
            instance.set_password(password)
            instance.save(update_fields=["password"])
        if groups is not None:
            instance.groups.set(groups)
        return instance
