from django.core.management.base import BaseCommand, CommandError

from finance.exchange_rates import ExchangeRateSyncError, sync_ecb_reference_rates


class Command(BaseCommand):
    help = "Fetch ECB daily reference rates and store USD/EUR and CNY/EUR reference rows."

    def handle(self, *args, **options):
        try:
            rows = sync_ecb_reference_rates()
        except ExchangeRateSyncError as exc:
            raise CommandError(str(exc)) from exc
        summary = ", ".join(f"{row.source_currency}/EUR={row.rate} ({row.rate_date})" for row in rows)
        self.stdout.write(self.style.SUCCESS(f"Stored ECB reference rates: {summary}"))
