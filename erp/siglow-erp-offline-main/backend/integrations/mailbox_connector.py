import hashlib
import imaplib
import mimetypes
import os
import re
import socket
import smtplib
import ssl
from email import policy
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import getaddresses, parseaddr, parsedate_to_datetime
from pathlib import Path
from uuid import uuid4

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from config.offline_policy import OfflineNetworkBlocked, require_external_network
from core.models import AuditEvent
from .credential_store import CredentialStoreError, decrypt_secret
from .models import EmailThread, InboundEmail, IntegrationJob, MailboxAccount, OutboundEmail


class MailboxConnectorError(RuntimeError):
    pass


def _require_mail_network() -> None:
    try:
        require_external_network()
    except OfflineNetworkBlocked as exc:
        raise MailboxConnectorError(str(exc)) from exc


class FailoverIMAP4SSL(imaplib.IMAP4_SSL):
    """Try every resolved address while preserving TLS hostname validation."""

    def _create_socket(self, timeout):
        timeout = timeout if timeout is not None else 10
        addresses = socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)
        attempted = set()
        last_error = None
        for family, socktype, proto, _, address in addresses:
            key = (family, socktype, proto, address)
            if key in attempted:
                continue
            attempted.add(key)
            raw_socket = socket.socket(family, socktype, proto)
            raw_socket.settimeout(timeout)
            try:
                raw_socket.connect(address)
                return self.ssl_context.wrap_socket(raw_socket, server_hostname=self.host)
            except OSError as exc:
                last_error = exc
                raw_socket.close()
        if last_error:
            raise last_error
        raise OSError(f"无法解析 IMAP 服务器 {self.host}:{self.port}。")


def resolve_credential(reference: str) -> str:
    reference = (reference or "").strip()
    if not reference.startswith("env:"):
        raise MailboxConnectorError("凭据引用必须使用 env:环境变量名，系统不会读取明文密码。")
    name = reference[4:].strip()
    if not name:
        raise MailboxConnectorError("凭据环境变量名不能为空。")
    value = os.getenv(name, "")
    if not value:
        raise MailboxConnectorError(f"未找到环境变量 {name}。")
    return value


def resolve_mailbox_credential(mailbox: MailboxAccount) -> str:
    if mailbox.credential_ciphertext:
        try:
            return decrypt_secret(mailbox.credential_ciphertext)
        except CredentialStoreError as exc:
            raise MailboxConnectorError(str(exc)) from exc
    return resolve_credential(mailbox.credential_reference)


def _decode(value) -> str:
    if not value:
        return ""
    try:
        return str(make_header(decode_header(str(value))))
    except (LookupError, UnicodeDecodeError):
        return str(value)


def _addresses(message, header: str) -> list[str]:
    return [address for _, address in getaddresses(message.get_all(header, [])) if address]


def _connect_imap(mailbox: MailboxAccount, secret: str):
    if mailbox.imap_use_ssl:
        client = FailoverIMAP4SSL(
            mailbox.imap_host,
            mailbox.imap_port,
            ssl_context=ssl.create_default_context(),
            timeout=10,
        )
    else:
        client = imaplib.IMAP4(mailbox.imap_host, mailbox.imap_port, timeout=10)
    client.login(mailbox.email_address, secret)
    return client


def _connect_smtp(mailbox: MailboxAccount, secret: str):
    if mailbox.smtp_use_ssl:
        client = smtplib.SMTP_SSL(mailbox.smtp_host, mailbox.smtp_port, context=ssl.create_default_context(), timeout=30)
    else:
        client = smtplib.SMTP(mailbox.smtp_host, mailbox.smtp_port, timeout=30)
        client.ehlo()
        if mailbox.smtp_starttls:
            client.starttls(context=ssl.create_default_context())
            client.ehlo()
    client.login(mailbox.email_address, secret)
    return client


def validate_mailbox_configuration(mailbox: MailboxAccount) -> None:
    if mailbox.provider != MailboxAccount.Provider.IMAP:
        raise MailboxConnectorError("当前真实连接器仅支持 IMAP / SMTP 邮箱。")
    if not mailbox.imap_host or not mailbox.smtp_host:
        raise MailboxConnectorError("IMAP 或 SMTP 服务器未配置。")
    if not mailbox.credential_ciphertext and not mailbox.credential_reference:
        raise MailboxConnectorError("邮箱密码或客户端授权码未配置。")


def check_mailbox_connection(mailbox: MailboxAccount) -> dict:
    _require_mail_network()
    validate_mailbox_configuration(mailbox)
    secret = resolve_mailbox_credential(mailbox)
    imap = smtp = None
    try:
        imap = _connect_imap(mailbox, secret)
        smtp = _connect_smtp(mailbox, secret)
        return {"imap": "ok", "smtp": "ok"}
    except (imaplib.IMAP4.error, smtplib.SMTPException, OSError, ssl.SSLError) as exc:
        raise MailboxConnectorError(f"邮箱认证或网络连接失败：{exc}") from exc
    finally:
        if imap:
            try:
                imap.logout()
            except Exception:
                pass
        if smtp:
            try:
                smtp.quit()
            except Exception:
                pass


def _extract_bodies(message) -> tuple[str, str]:
    text_parts, html_parts = [], []
    parts = message.walk() if message.is_multipart() else [message]
    for part in parts:
        if part.get_content_disposition() == "attachment":
            continue
        content_type = part.get_content_type()
        if content_type not in {"text/plain", "text/html"}:
            continue
        try:
            content = part.get_content()
        except (LookupError, UnicodeDecodeError):
            payload = part.get_payload(decode=True) or b""
            content = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
        (html_parts if content_type == "text/html" else text_parts).append(str(content))
    return "\n".join(text_parts).strip(), "\n".join(html_parts).strip()


def _safe_attachment_path(mailbox: MailboxAccount, message_key: str, filename: str) -> tuple[Path, str]:
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(filename).name) or "attachment.bin"
    folder = Path(settings.MEDIA_ROOT) / "mailboxes" / mailbox.code / hashlib.sha256(message_key.encode()).hexdigest()[:16]
    folder.mkdir(parents=True, exist_ok=True)
    destination = folder / f"{uuid4().hex[:8]}-{safe_name}"
    relative = destination.relative_to(Path(settings.MEDIA_ROOT)).as_posix()
    return destination, f"{settings.MEDIA_URL.rstrip('/')}/{relative}"


def _save_attachments(mailbox: MailboxAccount, message, message_key: str) -> list[dict]:
    result = []
    max_bytes = int(getattr(settings, "MAILBOX_ATTACHMENT_MAX_BYTES", 10 * 1024 * 1024))
    for part in message.walk():
        filename = _decode(part.get_filename())
        if not filename:
            continue
        payload = part.get_payload(decode=True) or b""
        if len(payload) > max_bytes:
            result.append({"label": filename, "kind": "mail_attachment", "status": "oversize", "size": len(payload)})
            continue
        destination, url = _safe_attachment_path(mailbox, message_key, filename)
        destination.write_bytes(payload)
        result.append({"label": filename, "kind": "mail_attachment", "url": url, "size": len(payload), "content_type": part.get_content_type()})
    return result


def _message_time(message):
    try:
        value = parsedate_to_datetime(message.get("Date"))
        if value and timezone.is_naive(value):
            value = timezone.make_aware(value)
        return value or timezone.now()
    except (TypeError, ValueError, OverflowError):
        return timezone.now()


def _normalized_subject(subject: str) -> str:
    return re.sub(r"^(re|fw|fwd)\s*:\s*", "", subject.strip(), flags=re.I)[:255]


def _find_thread(message, subject: str, participants: list[str]) -> EmailThread:
    references = [value.strip("<>") for value in str(message.get("References", "")).split() if value]
    in_reply_to = str(message.get("In-Reply-To", "")).strip().strip("<>")
    candidates = [item for item in [in_reply_to, *references] if item]
    linked = InboundEmail.objects.filter(external_message_id__in=candidates).select_related("thread").first()
    if linked:
        return linked.thread
    normalized = _normalized_subject(subject)
    thread = EmailThread.objects.filter(subject=normalized, status=EmailThread.Status.OPEN).order_by("-last_message_at").first()
    return thread or EmailThread.objects.create(subject=normalized or "（无主题）", participants=participants)


@transaction.atomic
def _persist_message(mailbox: MailboxAccount, uid: int, raw_message: bytes, flags: str) -> bool:
    message = BytesParser(policy=policy.default).parsebytes(raw_message)
    message_id = str(message.get("Message-ID", "")).strip().strip("<>") or f"imap:{mailbox.pk}:{uid}"
    if InboundEmail.objects.filter(mailbox=mailbox, external_message_id=message_id).exists():
        return False
    from_name, from_email = parseaddr(_decode(message.get("From", "")))
    subject = _decode(message.get("Subject", "")) or "（无主题）"
    to, cc = _addresses(message, "To"), _addresses(message, "Cc")
    participants = list(dict.fromkeys([from_email, *to, *cc]))
    thread = _find_thread(message, subject, participants)
    body_text, body_html = _extract_bodies(message)
    attachments = _save_attachments(mailbox, message, message_id)
    read_at = timezone.now() if "\\Seen" in flags else None
    InboundEmail.objects.create(
        mailbox=mailbox, thread=thread, external_message_id=message_id,
        external_thread_id=str(message.get("In-Reply-To", "")).strip().strip("<>"), source=InboundEmail.Source.CONNECTOR,
        from_email=from_email or mailbox.email_address, from_name=_decode(from_name), to=to, cc=cc,
        subject=subject[:255], body_text=body_text, body_html=body_html, attachments=attachments,
        received_at=_message_time(message), read_at=read_at,
    )
    thread.participants = list(dict.fromkeys([*thread.participants, *participants]))
    thread.last_message_at = _message_time(message)
    if not read_at:
        thread.unread_count += 1
    thread.save(update_fields=["participants", "last_message_at", "unread_count", "updated_at"])
    return True


def sync_mailbox(mailbox: MailboxAccount, limit: int = 100) -> dict:
    _require_mail_network()
    validate_mailbox_configuration(mailbox)
    secret = resolve_mailbox_credential(mailbox)
    mailbox.last_sync_attempt_at = timezone.now()
    mailbox.sync_status = MailboxAccount.SyncStatus.SYNCING
    mailbox.last_sync_message = "正在连接 IMAP。"
    mailbox.save(update_fields=["last_sync_attempt_at", "sync_status", "last_sync_message", "updated_at"])
    client = None
    try:
        client = _connect_imap(mailbox, secret)
        status, _ = client.select("INBOX", readonly=True)
        if status != "OK":
            raise MailboxConnectorError("无法打开 INBOX。")
        start_uid = mailbox.last_uid + 1
        status, data = client.uid("search", None, f"UID {start_uid}:*")
        if status != "OK":
            raise MailboxConnectorError("IMAP UID 检索失败。")
        uids = [int(value) for value in (data[0] or b"").split()][-limit:]
        created = 0
        for uid in uids:
            status, payload = client.uid("fetch", str(uid), "(BODY.PEEK[] FLAGS)")
            if status != "OK" or not payload or not isinstance(payload[0], tuple):
                continue
            flags = payload[0][0].decode(errors="ignore") if isinstance(payload[0][0], bytes) else str(payload[0][0])
            if _persist_message(mailbox, uid, payload[0][1], flags):
                created += 1
            mailbox.last_uid = max(mailbox.last_uid, uid)
        mailbox.sync_status = MailboxAccount.SyncStatus.SUCCEEDED
        mailbox.last_sync_at = timezone.now()
        mailbox.last_sync_message = f"同步完成：新增 {created} 封，检查 {len(uids)} 封。"
        mailbox.save(update_fields=["last_uid", "sync_status", "last_sync_at", "last_sync_message", "updated_at"])
        return {"created": created, "checked": len(uids), "last_uid": mailbox.last_uid}
    except (MailboxConnectorError, imaplib.IMAP4.error, OSError, ssl.SSLError) as exc:
        mailbox.sync_status = MailboxAccount.SyncStatus.FAILED
        mailbox.last_sync_message = str(exc)[:255]
        mailbox.save(update_fields=["sync_status", "last_sync_message", "updated_at"])
        raise MailboxConnectorError(str(exc)) from exc
    finally:
        if client:
            try:
                client.logout()
            except Exception:
                pass


def _attachment_path(attachment: dict) -> Path | None:
    value = attachment.get("local_path") or ""
    if not value and str(attachment.get("url", "")).startswith(settings.MEDIA_URL):
        value = str(Path(settings.MEDIA_ROOT) / str(attachment["url"])[len(settings.MEDIA_URL):].lstrip("/"))
    if not value:
        return None
    path = Path(value).resolve()
    media_root = Path(settings.MEDIA_ROOT).resolve()
    if media_root not in path.parents or not path.is_file():
        raise MailboxConnectorError(f"附件不可读取：{attachment.get('label', path.name)}")
    return path


def _attachment_content(attachment: dict) -> tuple[bytes, str, str]:
    archive_id = attachment.get("archive_id")
    kind = attachment.get("archive_type") or attachment.get("kind")
    if archive_id and kind == "sales_invoice_document":
        from sales.models import SalesInvoiceDocument
        archive = SalesInvoiceDocument.objects.filter(pk=archive_id).first()
        if not archive:
            raise MailboxConnectorError("发票归档附件不存在。")
        if attachment.get("sha256") and attachment["sha256"] != archive.sha256:
            raise MailboxConnectorError(f"发票归档附件校验失败：{archive.filename}")
        return bytes(archive.content), attachment.get("label") or archive.filename, archive.content_type
    if archive_id and kind == "customer_statement_document":
        from finance.models import CustomerStatementDocument
        archive = CustomerStatementDocument.objects.filter(pk=archive_id).first()
        if not archive:
            raise MailboxConnectorError("客户对账单归档附件不存在。")
        if attachment.get("sha256") and attachment["sha256"] != archive.sha256:
            raise MailboxConnectorError(f"客户对账单归档附件校验失败：{archive.filename}")
        return bytes(archive.content), attachment.get("label") or archive.filename, archive.content_type
    path = _attachment_path(attachment)
    if not path:
        raise MailboxConnectorError(f"附件缺少可发送文件：{attachment.get('label', '未命名附件')}")
    return path.read_bytes(), attachment.get("label") or path.name, mimetypes.guess_type(path.name)[0] or "application/octet-stream"


@transaction.atomic
def send_outbound_email(outbound: OutboundEmail, actor=None) -> dict:
    _require_mail_network()
    mailbox = outbound.mailbox or MailboxAccount.objects.filter(active=True, mode=MailboxAccount.Mode.LIVE, default_outbound=True).first()
    if not mailbox:
        raise MailboxConnectorError("没有可用的默认在线发件邮箱。")
    validate_mailbox_configuration(mailbox)
    secret = resolve_mailbox_credential(mailbox)
    message = EmailMessage()
    message["From"] = f"{mailbox.display_name} <{mailbox.email_address}>" if mailbox.display_name else mailbox.email_address
    message["To"] = outbound.recipient_email
    if outbound.cc:
        message["Cc"] = ", ".join(outbound.cc)
    if mailbox.reply_to:
        message["Reply-To"] = mailbox.reply_to
    message["Subject"] = outbound.subject
    message.set_content(outbound.body)
    if outbound.body_html:
        message.add_alternative(outbound.body_html, subtype="html")
    for attachment in outbound.attachments:
        content, filename, content_type = _attachment_content(attachment)
        maintype, subtype = content_type.split("/", 1)
        message.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename)
    smtp = None
    try:
        smtp = _connect_smtp(mailbox, secret)
        recipients = [outbound.recipient_email, *outbound.cc, *outbound.bcc]
        smtp.send_message(message, to_addrs=recipients)
    except (smtplib.SMTPException, OSError, ssl.SSLError) as exc:
        outbound.status = OutboundEmail.Status.FAILED
        outbound.save(update_fields=["status", "updated_at"])
        if outbound.integration_job:
            outbound.integration_job.status = IntegrationJob.Status.FAILED
            outbound.integration_job.last_error = str(exc)[:1000]
            outbound.integration_job.save(update_fields=["status", "last_error", "updated_at"])
        raise MailboxConnectorError(f"SMTP 发送失败：{exc}") from exc
    finally:
        if smtp:
            try:
                smtp.quit()
            except Exception:
                pass
    outbound.mailbox = mailbox
    outbound.status = OutboundEmail.Status.SUCCEEDED
    outbound.sent_at = timezone.now()
    outbound.save(update_fields=["mailbox", "status", "sent_at", "updated_at"])
    if outbound.integration_job:
        outbound.integration_job.status = IntegrationJob.Status.SUCCEEDED
        outbound.integration_job.last_error = ""
        outbound.integration_job.response_payload = {"transport": "smtp", "mailbox": mailbox.email_address}
        outbound.integration_job.save(update_fields=["status", "last_error", "response_payload", "updated_at"])
    AuditEvent.objects.create(
        actor=actor, action="email.smtp.sent", entity_type=outbound.entity_type,
        entity_id=outbound.entity_id, after={"email": outbound.number, "mailbox": mailbox.email_address},
    )
    return {"status": "sent", "mailbox": mailbox.email_address}
