import re
from collections import defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction

from catalog.models import CustomerAddress


def normalize(value):
    return re.sub(r"[^0-9A-Z]+", "", (value or "").upper())


class Command(BaseCommand):
    help = "Preview or merge exact duplicate physical customer addresses."

    def add_arguments(self, parser):
        parser.add_argument("--commit", action="store_true")

    def handle(self, *args, **options):
        commit = options["commit"]
        groups = defaultdict(list)
        for row in CustomerAddress.objects.select_related("customer").order_by("customer_id", "id"):
            key = (
                row.customer_id,
                normalize(row.address_line), normalize(row.postal_code), normalize(row.city),
                normalize(row.province), normalize(row.country),
            )
            groups[key].append(row)

        candidates = []
        skipped = []
        for rows in groups.values():
            if len(rows) < 2 or not rows[0].address_line.strip():
                continue
            contacts = {normalize(row.contact_name) for row in rows if row.contact_name.strip()}
            phones = {normalize(row.phone) for row in rows if row.phone.strip()}
            if len(contacts) > 1 or len(phones) > 1:
                skipped.append(rows)
            else:
                candidates.append(rows)

        self.stdout.write(f"MODE={'COMMIT' if commit else 'DRY-RUN'}")
        self.stdout.write(f"GROUPS={len(candidates)} ROWS_TO_REMOVE={sum(len(rows)-1 for rows in candidates)} SKIPPED_CONFLICTS={len(skipped)}")
        for rows in candidates:
            self.stdout.write(
                f"MERGE customer={rows[0].customer.code} keep={rows[0].code} remove={','.join(row.code for row in rows[1:])}"
            )
        for rows in skipped:
            self.stdout.write(
                f"SKIP customer={rows[0].customer.code} codes={','.join(row.code for row in rows)} reason=contact-conflict"
            )
        if not commit:
            return

        with transaction.atomic():
            for rows in candidates:
                primary = rows[0]
                purposes = []
                defaults = []
                for row in rows:
                    row_purposes = row.purposes or [row.address_type]
                    row_defaults = row.default_purposes or ([row.address_type] if row.is_default else [])
                    purposes.extend(purpose for purpose in row_purposes if purpose not in purposes)
                    defaults.extend(purpose for purpose in row_defaults if purpose not in defaults)
                    if not primary.contact_name and row.contact_name:
                        primary.contact_name = row.contact_name
                    if not primary.phone and row.phone:
                        primary.phone = row.phone
                primary.purposes = purposes
                primary.default_purposes = defaults
                primary.address_type = purposes[0]
                primary.is_default = bool(defaults)
                primary.active = any(row.active for row in rows)
                if primary.code.startswith("LEGACY-") and {"billing", "shipping"}.issubset(purposes):
                    primary.name = "默认开票/收货地址"
                primary.save()
                CustomerAddress.objects.filter(pk__in=[row.pk for row in rows[1:]]).delete()
        self.stdout.write(self.style.SUCCESS("Duplicate addresses merged."))
