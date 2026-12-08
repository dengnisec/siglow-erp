from django.core.management.base import BaseCommand
from django.db import transaction

from catalog.models import Customer, CustomerAddress


ADDRESS_SPECS = (
    ("billing", "billing_address", "LEGACY-BILLING", "默认开票地址"),
    ("shipping", "shipping_address", "LEGACY-SHIPPING", "默认收货地址"),
)


class Command(BaseCommand):
    help = "将客户旧默认地址迁入正式地址簿；默认仅预览，使用 --commit 正式写入。"

    def add_arguments(self, parser):
        parser.add_argument("--commit", action="store_true", help="正式创建地址记录")

    def handle(self, *args, **options):
        commit = options["commit"]
        planned = created = skipped_blank = skipped_existing = 0
        rows = []

        for customer in Customer.objects.order_by("code", "id"):
            for address_type, source_field, code, name in ADDRESS_SPECS:
                raw = (getattr(customer, source_field, "") or "").strip()
                if not raw:
                    skipped_blank += 1
                    continue
                if CustomerAddress.objects.filter(
                    customer=customer, address_type=address_type
                ).exists():
                    skipped_existing += 1
                    continue
                planned += 1
                rows.append((customer, address_type, code, name, raw))

        self.stdout.write(
            f"MODE={'COMMIT' if commit else 'DRY-RUN'} "
            f"PLANNED={planned} SKIP_BLANK={skipped_blank} "
            f"SKIP_EXISTING={skipped_existing}"
        )

        for customer, address_type, code, name, raw in rows:
            self.stdout.write(
                f"{customer.code}|{address_type}|{code}|{raw}"
            )

        if commit:
            with transaction.atomic():
                for customer, address_type, code, name, raw in rows:
                    CustomerAddress.objects.create(
                        customer=customer,
                        code=code,
                        name=name,
                        address_type=address_type,
                        address_line=raw,
                        country="IT",
                        is_default=True,
                        active=True,
                    )
                    created += 1
            self.stdout.write(self.style.SUCCESS(f"CREATED={created}"))
        else:
            self.stdout.write("未写入数据库；使用 --commit 执行。")
