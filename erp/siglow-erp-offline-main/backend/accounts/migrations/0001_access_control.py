from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    initial = True
    dependencies = [("auth", "0012_alter_user_first_name_max_length"), migrations.swappable_dependency(settings.AUTH_USER_MODEL)]
    operations = [
        migrations.CreateModel(
            name="UserProfile",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)), ("updated_at", models.DateTimeField(auto_now=True)),
                ("employee_code", models.CharField(blank=True, max_length=40)), ("department", models.CharField(blank=True, max_length=80)),
                ("job_title", models.CharField(blank=True, max_length=80)),
                ("data_scope", models.CharField(choices=[("all", "全部数据"), ("department", "本部门数据"), ("own", "本人数据")], default="own", max_length=20)),
                ("active_from", models.DateField(blank=True, null=True)), ("active_until", models.DateField(blank=True, null=True)),
                ("force_password_change", models.BooleanField(default=False)), ("last_access_review_at", models.DateTimeField(blank=True, null=True)),
                ("user", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name="erp_profile", to=settings.AUTH_USER_MODEL)),
            ], options={"ordering": ["user__username"]},
        ),
        migrations.CreateModel(
            name="RoleAccessRule",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)), ("updated_at", models.DateTimeField(auto_now=True)),
                ("resource", models.CharField(help_text="DRF basename，例如 product、sales-order", max_length=100)),
                ("can_read", models.BooleanField(default=True)), ("can_create", models.BooleanField(default=False)),
                ("can_update", models.BooleanField(default=False)), ("can_delete", models.BooleanField(default=False)),
                ("can_approve", models.BooleanField(default=False)), ("can_import", models.BooleanField(default=False)),
                ("can_export", models.BooleanField(default=False)), ("can_send", models.BooleanField(default=False)),
                ("data_scope", models.CharField(choices=[("all", "全部数据"), ("department", "本部门数据"), ("own", "本人数据")], default="own", max_length=20)),
                ("allowed_fields", models.JSONField(blank=True, default=list)), ("denied_fields", models.JSONField(blank=True, default=list)),
                ("active", models.BooleanField(default=True)),
                ("group", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="erp_access_rules", to="auth.group")),
            ], options={"ordering": ["group__name", "resource"]},
        ),
        migrations.AddConstraint(model_name="roleaccessrule", constraint=models.UniqueConstraint(fields=("group", "resource"), name="uq_role_access_resource")),
    ]