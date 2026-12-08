import json

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from integrations.services import panda_product_repair_plan, repair_panda_product_import


class Command(BaseCommand):
    help = "Preview or apply the PANDA inactive-product inventory repair."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Apply the repair in one database transaction.")
        parser.add_argument("--username", default="", help="Audit actor username used with --apply.")

    def handle(self, *args, **options):
        if not options["apply"]:
            self.stdout.write(json.dumps(panda_product_repair_plan(), ensure_ascii=False, indent=2, default=str))
            return

        username = str(options.get("username") or "").strip()
        user_query = get_user_model().objects.filter(is_active=True)
        user = user_query.filter(username=username).first() if username else user_query.order_by("pk").first()
        if user is None:
            raise CommandError("No active ERP user is available for the audit record.")
        if username and user.username != username:
            raise CommandError(f"Active ERP user not found: {username}")

        result = repair_panda_product_import(user=user)
        self.stdout.write(json.dumps(result, ensure_ascii=False, indent=2, default=str))
        self.stdout.write(self.style.SUCCESS("PANDA product and inventory repair completed."))
