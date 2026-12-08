import os

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from integrations.credential_store import CredentialStoreError, decrypt_secret, encrypt_secret
from integrations.models import MailboxAccount


class Command(BaseCommand):
    help = "将现有 Windows DPAPI 邮箱密文转换为 NAS 可用的 Fernet 密文。"

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **options):
        if not os.getenv("SIGLOW_MAILBOX_CREDENTIAL_KEY", "").strip():
            raise CommandError("缺少 SIGLOW_MAILBOX_CREDENTIAL_KEY。")

        candidates = list(
            MailboxAccount.objects.exclude(credential_ciphertext="").exclude(
                credential_ciphertext__startswith="fernet:v1:"
            )
        )
        if options["dry_run"]:
            self.stdout.write(f"待转换邮箱账户：{len(candidates)}")
            return

        converted = 0
        try:
            with transaction.atomic():
                for mailbox in candidates:
                    plaintext = decrypt_secret(mailbox.credential_ciphertext)
                    mailbox.credential_ciphertext = encrypt_secret(plaintext)
                    mailbox.save(update_fields=["credential_ciphertext", "updated_at"])
                    converted += 1
        except CredentialStoreError as exc:
            raise CommandError(str(exc)) from exc

        self.stdout.write(self.style.SUCCESS(f"已转换邮箱账户：{converted}"))
