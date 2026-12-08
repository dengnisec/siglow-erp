import secrets
from pathlib import Path

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import UserProfile
from accounts.permissions import ADMIN, FINANCE, PURCHASING, SALES, WAREHOUSE
from accounts.services import ensure_erp_roles
from catalog.models import Customer, ExternalProductIdentifier, Product, Supplier
from inventory.models import InventoryLocation


class Command(BaseCommand):
    help = "Create local-only synthetic ERP demo users and one-time passwords."

    roles = {
        "demo-admin": (ADMIN, "系统管理员", "管理"),
        "demo-purchasing": (PURCHASING, "采购测试员", "采购"),
        "demo-warehouse": (WAREHOUSE, "仓库测试员", "仓储"),
        "demo-sales": (SALES, "销售测试员", "销售"),
        "demo-finance": (FINANCE, "财务测试员", "财务"),
    }

    def handle(self, *args, **options):
        if not getattr(settings, "ERP_DEMO_MODE", False):
            raise CommandError("仅允许在 config.settings_demo 下创建本地演示账号。")
        if settings.DATABASES["default"]["ENGINE"] != "django.db.backends.sqlite3":
            raise CommandError("演示账号只能写入 SQLite 隔离库。")

        groups = ensure_erp_roles()
        User = get_user_model()
        credentials = []
        with transaction.atomic():
            for username, (role, display_name, department) in self.roles.items():
                user, created = User.objects.get_or_create(
                    username=username,
                    defaults={"first_name": display_name, "is_active": True},
                )
                user.groups.set([groups[role]])
                user.is_staff = role == ADMIN
                user.is_superuser = False
                user.is_active = True
                user.save(update_fields=["is_staff", "is_superuser", "is_active"])
                UserProfile.objects.update_or_create(
                    user=user,
                    defaults={
                        "department": department,
                        "job_title": "本地演示账号",
                        "data_scope": UserProfile.DataScope.ALL,
                    },
                )
                if created:
                    password = secrets.token_urlsafe(24)
                    user.set_password(password)
                    user.save(update_fields=["password"])
                    credentials.append((username, password, role))

            supplier, _ = Supplier.objects.update_or_create(
                code="DEMO-SUP-001",
                defaults={"name": "本地演示供应商", "country": "CN", "active": True},
            )
            product, _ = Product.objects.update_or_create(
                sku="DEMO-SKU-001",
                defaults={
                    "ean": "8059999999001",
                    "name_zh": "演示商品（虚构）",
                    "name_en": "Synthetic demo product",
                    "supplier": supplier,
                    "base_uom": "PCS",
                },
            )
            for kind, value, identifier_supplier in (
                (ExternalProductIdentifier.Kind.LEGACY_SKU, "DEMO-OLD-001", None),
                (ExternalProductIdentifier.Kind.LEGACY_EAN, "8059999999001", None),
                (ExternalProductIdentifier.Kind.SUPPLIER_SKU, "DEMO-SUP-SKU-001", supplier),
            ):
                ExternalProductIdentifier.objects.update_or_create(
                    kind=kind,
                    value=value,
                    defaults={"product": product, "supplier": identifier_supplier, "source_system": "local_demo"},
                )
            Customer.objects.update_or_create(
                code="DEMO-CUST-001",
                defaults={"name": "本地演示客户（虚构）"},
            )
            InventoryLocation.objects.update_or_create(
                code="DEMO-WH",
                defaults={"name": "本地演示仓库", "kind": InventoryLocation.Kind.INTERNAL, "active": True},
            )

        credential_file = Path(settings.DEMO_ROOT) / "test-accounts.txt"
        if credentials:
            with credential_file.open("a", encoding="utf-8") as handle:
                for username, password, role in credentials:
                    handle.write(f"{username}\t{password}\t{role}\n")
            self.stdout.write(self.style.SUCCESS(f"Created {len(credentials)} accounts; one-time passwords saved to {credential_file}"))
        else:
            self.stdout.write(f"Demo users already exist; credentials file: {credential_file}")
        self.stdout.write("Existing passwords were not reset. No database rows were deleted. No cloud/Supabase users were created.")
