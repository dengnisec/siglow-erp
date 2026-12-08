import time

from django.core.management.base import BaseCommand
from django.utils import timezone

from integrations.mailbox_connector import MailboxConnectorError, sync_mailbox
from integrations.models import MailboxAccount


class Command(BaseCommand):
    help = "Synchronize active live IMAP mailboxes once, or continuously with --watch."

    def add_arguments(self, parser):
        parser.add_argument("--mailbox", type=str, help="Mailbox code; defaults to all active live mailboxes.")
        parser.add_argument("--watch", action="store_true", help="Keep running and respect each mailbox interval.")
        parser.add_argument("--limit", type=int, default=100, help="Maximum messages inspected per mailbox and run.")

    def _eligible(self, mailbox):
        if not mailbox.last_sync_attempt_at:
            return True
        elapsed = (timezone.now() - mailbox.last_sync_attempt_at).total_seconds()
        return elapsed >= mailbox.sync_interval_minutes * 60

    def _run(self, options):
        queryset = MailboxAccount.objects.filter(active=True, mode=MailboxAccount.Mode.LIVE)
        if options.get("mailbox"):
            queryset = queryset.filter(code=options["mailbox"])
        processed = 0
        for mailbox in queryset:
            if options["watch"] and not self._eligible(mailbox):
                continue
            try:
                result = sync_mailbox(mailbox, limit=max(1, min(options["limit"], 500)))
                self.stdout.write(self.style.SUCCESS(f"{mailbox.code}: {result}"))
            except MailboxConnectorError as exc:
                self.stderr.write(self.style.ERROR(f"{mailbox.code}: {exc}"))
            processed += 1
        return processed

    def handle(self, *args, **options):
        if not options["watch"]:
            self._run(options)
            return
        self.stdout.write("Mailbox watcher started. Stop with Ctrl+C.")
        while True:
            self._run(options)
            time.sleep(30)
