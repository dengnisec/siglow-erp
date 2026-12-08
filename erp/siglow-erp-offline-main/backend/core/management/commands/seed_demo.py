from datetime import date
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from catalog.models import Customer, Product, Supplier
from inventory.models import InventoryLocation
from accounts.permissions import ADMIN
from accounts.services import ensure_erp_roles


class Command(BaseCommand):
    help = "创建本地演示用户和基础资料（可重复执行）"

    def handle(self, *args, **options):
        user, created = get_user_model().objects.get_or_create(username="demo")
        if created:
            user.set_password("demo-change-me")
            user.is_staff = True
            user.save()
        roles = ensure_erp_roles()
        user.groups.add(roles[ADMIN])
        Product.objects.get_or_create(sku="DEMO-001", defaults={"name_zh": "演示商品", "name_it": "Prodotto demo", "name_en": "Demo product", "wholesale_price": 12.5})
        Customer.objects.get_or_create(code="CUS-IT-001", defaults={"name": "Demo Supermercato SRL", "market": "italian"})
        Customer.objects.get_or_create(code="CUS-CN-001", defaults={"name": "演示华人超市", "market": "chinese"})
        Supplier.objects.get_or_create(code="SUP-CN-001", defaults={"name": "演示中国供应商"})
        InventoryLocation.objects.get_or_create(code="MAIN", defaults={"name": "意大利主仓", "kind": "internal"})
        InventoryLocation.objects.get_or_create(code="SUPPLIER", defaults={"name": "供应商虚拟库", "kind": "supplier"})
        InventoryLocation.objects.get_or_create(code="CUSTOMERS", defaults={"name": "客户虚拟库位", "kind": "customer"})
        self.stdout.write(self.style.SUCCESS(f"演示数据已就绪 ({date.today()})，用户 demo"))
