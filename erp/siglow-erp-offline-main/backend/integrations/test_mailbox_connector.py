from email.message import EmailMessage
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from integrations.credential_store import decrypt_secret
from integrations.mailbox_connector import (
    FailoverIMAP4SSL, MailboxConnectorError, resolve_mailbox_credential,
    send_outbound_email, sync_mailbox,
)
from integrations.models import InboundEmail, MailboxAccount, OutboundEmail


class FakeIMAP:
    def __init__(self, raw_message=None):
        self.raw_message = raw_message

    def login(self, username, password):
        return "OK", [b"authenticated"]

    def select(self, folder, readonly=True):
        return "OK", [b"1"]

    def uid(self, operation, *args):
        if operation == "search":
            return "OK", [b"41"]
        if operation == "fetch":
            return "OK", [(b"41 (UID 41 FLAGS ())", self.raw_message)]
        raise AssertionError(operation)

    def logout(self):
        return "BYE", [b""]


class FakeSMTP:
    def __init__(self):
        self.messages = []

    def login(self, username, password):
        return 235, b"ok"

    def send_message(self, message, to_addrs=None):
        self.messages.append((message, to_addrs))
        return {}

    def quit(self):
        return 221, b"bye"


def mailbox():
    return MailboxAccount.objects.create(
        code="shoponline", name="Shop Online", email_address="shoponline@siglowitalia.com",
        display_name="shoponline", reply_to="shoponline@siglowitalia.com",
        provider=MailboxAccount.Provider.IMAP, mode=MailboxAccount.Mode.LIVE,
        credential_reference="env:TEST_MAILBOX_PASSWORD", imap_host="imaps.aruba.it", imap_port=993,
        smtp_host="smtps.aruba.it", smtp_port=465, active=True, default_outbound=True,
    )


class MailboxConnectorTests(TestCase):
    @override_settings(ERP_OFFLINE_MODE=True)
    @patch("integrations.mailbox_connector._connect_imap")
    def test_offline_runtime_blocks_mailbox_sync_before_connection(self, connect_imap):
        account = mailbox()
        with self.assertRaisesRegex(MailboxConnectorError, "单机离线版已关闭外部网络连接"):
            sync_mailbox(account)
        connect_imap.assert_not_called()

    @override_settings(ERP_OFFLINE_MODE=True)
    @patch("integrations.mailbox_connector._connect_smtp")
    def test_offline_runtime_blocks_smtp_before_connection(self, connect_smtp):
        account = mailbox()
        outbound = OutboundEmail.objects.create(
            mailbox=account, entity_type="quotation", entity_id="1", recipient_email="buyer@example.com",
            subject="Quotation Q-1", body="Attached quotation.", status=OutboundEmail.Status.READY,
        )
        with self.assertRaisesRegex(MailboxConnectorError, "单机离线版已关闭外部网络连接"):
            send_outbound_email(outbound)
        connect_smtp.assert_not_called()

    @patch("integrations.mailbox_connector.socket.socket")
    @patch("integrations.mailbox_connector.socket.getaddrinfo")
    def test_imap_ssl_falls_back_to_next_resolved_address(self, getaddrinfo, socket_factory):
        getaddrinfo.return_value = [
            (2, 1, 6, "", ("62.149.128.42", 993)),
            (2, 1, 6, "", ("62.149.128.72", 993)),
        ]
        failed_socket, working_socket = MagicMock(), MagicMock()
        failed_socket.connect.side_effect = TimeoutError("TLS endpoint timed out")
        socket_factory.side_effect = [failed_socket, working_socket]
        wrapped_socket = MagicMock()
        context = MagicMock()
        context.wrap_socket.return_value = wrapped_socket
        client = FailoverIMAP4SSL.__new__(FailoverIMAP4SSL)
        client.host = "imaps.aruba.it"
        client.port = 993
        client.ssl_context = context

        result = client._create_socket(5)

        self.assertIs(result, wrapped_socket)
        failed_socket.close.assert_called_once_with()
        working_socket.connect.assert_called_once_with(("62.149.128.72", 993))
        context.wrap_socket.assert_called_once_with(working_socket, server_hostname="imaps.aruba.it")

    @patch.dict("os.environ", {"TEST_MAILBOX_PASSWORD": "secret"})
    def test_incremental_sync_imports_message_once(self):
        account = mailbox()
        message = EmailMessage()
        message["Message-ID"] = "<message-1@example.com>"
        message["From"] = "Buyer <buyer@example.com>"
        message["To"] = account.email_address
        message["Subject"] = "RFQ 2026"
        message["Date"] = "Tue, 17 Nov 2026 10:00:00 +0100"
        message.set_content("Please quote 100 pieces.")
        fake = FakeIMAP(message.as_bytes())
        with patch("integrations.mailbox_connector._connect_imap", return_value=fake):
            first = sync_mailbox(account)
            second = sync_mailbox(account)
        self.assertEqual(first["created"], 1)
        self.assertEqual(second["created"], 0)
        self.assertEqual(InboundEmail.objects.count(), 1)
        self.assertEqual(InboundEmail.objects.get().external_message_id, "message-1@example.com")
        account.refresh_from_db()
        self.assertEqual(account.last_uid, 41)

    @patch.dict("os.environ", {"TEST_MAILBOX_PASSWORD": "secret"})
    def test_smtp_send_uses_configured_mailbox(self):
        account = mailbox()
        outbound = OutboundEmail.objects.create(
            mailbox=account, entity_type="quotation", entity_id="1", recipient_email="buyer@example.com",
            subject="Quotation Q-1", body="Attached quotation.", status=OutboundEmail.Status.READY,
        )
        fake = FakeSMTP()
        with patch("integrations.mailbox_connector._connect_smtp", return_value=fake):
            result = send_outbound_email(outbound)
        outbound.refresh_from_db()
        self.assertEqual(result["status"], "sent")
        self.assertEqual(outbound.status, OutboundEmail.Status.SUCCEEDED)
        self.assertIsNotNone(outbound.sent_at)
        self.assertEqual(fake.messages[0][1], ["buyer@example.com"])


class MailboxConnectionAPITests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("mail-admin", "admin@example.com", "pass")
        self.client.force_authenticate(self.user)

    @override_settings(ERP_OFFLINE_MODE=True)
    @patch("integrations.views.check_mailbox_connection")
    def test_offline_runtime_rejects_mailbox_connection_api(self, check_connection):
        account = mailbox()
        response = self.client.post(f"/api/v1/mailbox-accounts/{account.pk}/check/", {}, format="json")
        self.assertEqual(response.status_code, 409, response.data)
        self.assertIn("单机离线版已关闭外部网络连接", response.data["detail"])
        check_connection.assert_not_called()

    @patch.dict("os.environ", {"TEST_MAILBOX_PASSWORD": "secret"})
    def test_connection_check_authenticates_without_reading_or_sending(self):
        account = mailbox()
        with patch("integrations.mailbox_connector._connect_imap", return_value=FakeIMAP()), patch(
            "integrations.mailbox_connector._connect_smtp", return_value=FakeSMTP()
        ):
            response = self.client.post(f"/api/v1/mailbox-accounts/{account.pk}/check/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["connection"], {"imap": "ok", "smtp": "ok"})
        self.assertEqual(InboundEmail.objects.count(), 0)

    def test_direct_password_is_encrypted_and_never_returned(self):
        payload = {
            "name": "Shop Online",
            "email_address": "shoponline@siglowitalia.com",
            "password": "mail-secret-123",
            "provider": "imap",
            "mode": "live",
            "imap_host": "imaps.aruba.it",
            "imap_port": 993,
            "smtp_host": "smtps.aruba.it",
            "smtp_port": 465,
            "sync_interval_minutes": 60,
            "active": True,
        }
        response = self.client.post("/api/v1/mailbox-accounts/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertTrue(response.data["has_password"])
        self.assertNotIn("password", response.data)
        self.assertNotIn("credential_ciphertext", response.data)
        account = MailboxAccount.objects.get(pk=response.data["id"])
        self.assertNotIn("mail-secret-123", account.credential_ciphertext)
        self.assertEqual(decrypt_secret(account.credential_ciphertext), "mail-secret-123")
        self.assertEqual(resolve_mailbox_credential(account), "mail-secret-123")
        self.assertEqual(account.imap_host, "imaps.aruba.it")
        self.assertEqual(account.imap_port, 993)
        self.assertTrue(account.imap_use_ssl)
        self.assertEqual(account.smtp_host, "smtps.aruba.it")
        self.assertEqual(account.smtp_port, 465)
        self.assertTrue(account.smtp_use_ssl)
        self.assertFalse(account.smtp_starttls)
        self.assertEqual(account.sync_interval_minutes, 60)
        self.assertEqual(account.mode, MailboxAccount.Mode.LIVE)

    def test_local_account_expands_domain_and_checks_without_legacy_reference(self):
        response = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "shoponline", "password": "direct-secret"},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        account = MailboxAccount.objects.get(pk=response.data["id"])
        self.assertEqual(account.email_address, "shoponline@siglowitalia.com")
        self.assertEqual(account.credential_reference, "")
        with patch("integrations.mailbox_connector._connect_imap", return_value=FakeIMAP()), patch(
            "integrations.mailbox_connector._connect_smtp", return_value=FakeSMTP()
        ):
            checked = self.client.post(f"/api/v1/mailbox-accounts/{account.pk}/check/", {}, format="json")
        self.assertEqual(checked.status_code, 200, checked.data)
        self.assertEqual(checked.data["connection"], {"imap": "ok", "smtp": "ok"})

    def test_tencent_enterprise_domain_uses_exmail_defaults(self):
        existing_default = mailbox()
        response = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "sales29@new-lights.com", "password": "client-auth-code"},
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        account = MailboxAccount.objects.get(pk=response.data["id"])
        self.assertEqual(account.email_address, "sales29@new-lights.com")
        self.assertEqual(account.display_name, "New Lights")
        self.assertEqual(account.imap_host, "imap.exmail.qq.com")
        self.assertEqual(account.imap_port, 993)
        self.assertTrue(account.imap_use_ssl)
        self.assertEqual(account.smtp_host, "smtp.exmail.qq.com")
        self.assertEqual(account.smtp_port, 465)
        self.assertTrue(account.smtp_use_ssl)
        self.assertFalse(account.smtp_starttls)
        self.assertEqual(account.sync_interval_minutes, 3)
        self.assertFalse(account.default_outbound)
        existing_default.refresh_from_db()
        self.assertTrue(existing_default.default_outbound)
        self.assertEqual(resolve_mailbox_credential(account), "client-auth-code")

    def test_unknown_mail_domain_requires_provider_preset(self):
        response = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "sales@example.com", "password": "secret"},
            format="json",
        )
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("请展开“高级设置”", str(response.data["email_address"][0]))
        self.assertEqual(MailboxAccount.objects.count(), 0)

    def test_unknown_domain_accepts_advanced_manual_config(self):
        response = self.client.post(
            "/api/v1/mailbox-accounts/",
            {
                "email_address": "sales@custom-domain.com",
                "password": "manual-secret",
                "provider_preset": "manual",
                "manual_config": True,
                "imap_host": "mail.custom-domain.com",
                "imap_port": 993,
                "imap_use_ssl": True,
                "smtp_host": "smtp.custom-domain.com",
                "smtp_port": 587,
                "smtp_use_ssl": False,
                "smtp_starttls": True,
            },
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        account = MailboxAccount.objects.get(pk=response.data["id"])
        self.assertEqual(account.imap_host, "mail.custom-domain.com")
        self.assertEqual(account.smtp_host, "smtp.custom-domain.com")
        self.assertEqual(account.smtp_port, 587)
        self.assertFalse(account.smtp_use_ssl)
        self.assertTrue(account.smtp_starttls)
        self.assertEqual(response.data["service_label"], "自定义 IMAP / SMTP")

    def test_saved_custom_domain_configuration_is_reused(self):
        first = self.client.post(
            "/api/v1/mailbox-accounts/",
            {
                "email_address": "sales@custom-domain.com",
                "password": "first-secret",
                "provider_preset": "manual",
                "manual_config": True,
                "imap_host": "mail.custom-domain.com",
                "imap_port": 993,
                "imap_use_ssl": True,
                "smtp_host": "smtp.custom-domain.com",
                "smtp_port": 465,
                "smtp_use_ssl": True,
                "smtp_starttls": False,
            },
            format="json",
        )
        second = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "support@custom-domain.com", "password": "second-secret"},
            format="json",
        )
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(second.status_code, 201, second.data)
        account = MailboxAccount.objects.get(pk=second.data["id"])
        self.assertEqual(account.imap_host, "mail.custom-domain.com")
        self.assertEqual(account.smtp_host, "smtp.custom-domain.com")
        self.assertFalse(account.default_outbound)

    def test_same_email_post_updates_existing_account_instead_of_duplicating(self):
        first = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "shoponline", "password": "first-secret"},
            format="json",
        )
        second = self.client.post(
            "/api/v1/mailbox-accounts/",
            {"email_address": "SHOPONLINE@SIGLOWITALIA.COM", "password": "newest-secret"},
            format="json",
        )
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(MailboxAccount.objects.count(), 1)
        account = MailboxAccount.objects.get()
        self.assertEqual(account.pk, first.data["id"])
        self.assertEqual(second.data["id"], account.pk)
        self.assertEqual(resolve_mailbox_credential(account), "newest-secret")

    def test_blank_password_keeps_existing_encrypted_password(self):
        account = mailbox()
        create = self.client.patch(
            f"/api/v1/mailbox-accounts/{account.pk}/", {"password": "first-secret"}, format="json"
        )
        self.assertEqual(create.status_code, 200, create.data)
        account.refresh_from_db()
        ciphertext = account.credential_ciphertext
        update = self.client.patch(
            f"/api/v1/mailbox-accounts/{account.pk}/", {"name": "Updated", "password": ""}, format="json"
        )
        self.assertEqual(update.status_code, 200, update.data)
        account.refresh_from_db()
        self.assertEqual(account.credential_ciphertext, ciphertext)
        self.assertEqual(resolve_mailbox_credential(account), "first-secret")
