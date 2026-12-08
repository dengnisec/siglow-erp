from django.conf import settings
from django.db import models
from django.utils import timezone
from core.models import TimeStampedModel
from uuid import uuid4


def outbound_email_number():
    return f"MAIL-{uuid4().hex[:12].upper()}"


def inbound_email_number():
    return f"INBOX-{uuid4().hex[:12].upper()}"


class ImportBatch(TimeStampedModel):
    class Status(models.TextChoices):
        UPLOADED = "uploaded", "已上传"
        VALIDATED = "validated", "已校验"
        READY = "ready", "可转单"
        IMPORTED = "imported", "已转单"
        FAILED = "failed", "失败"

    source = models.CharField(max_length=30, default="excel")
    original_filename = models.CharField(max_length=255)
    file = models.FileField(upload_to="imports/%Y/%m/")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.UPLOADED)
    total_rows = models.PositiveIntegerField(default=0)
    valid_rows = models.PositiveIntegerField(default=0)
    error_rows = models.PositiveIntegerField(default=0)
    file_sha256 = models.CharField(max_length=64, blank=True, db_index=True)
    detected_template = models.CharField(max_length=40, blank=True)
    validation_error = models.TextField(blank=True)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)


class ImportRow(models.Model):
    batch = models.ForeignKey(ImportBatch, on_delete=models.CASCADE, related_name="rows")
    row_number = models.PositiveIntegerField()
    raw_data = models.JSONField(default=dict)
    normalized_data = models.JSONField(default=dict)
    errors = models.JSONField(default=list)
    is_valid = models.BooleanField(default=False)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["batch", "row_number"], name="uq_import_batch_row")]


class SourceSnapshot(TimeStampedModel):
    class SourceType(models.TextChoices):
        PANDA = "panda", "PANDA SQLite"
        ARCHIVE = "archive", "SIGLOW ARCHIVIO"

    class Status(models.TextChoices):
        STAGING = "staging", "暂存中"
        COMPLETE = "complete", "暂存完成"
        PARTIAL = "partial", "部分完成"
        FAILED = "failed", "失败"

    source_type = models.CharField(max_length=20, choices=SourceType.choices)
    source_path = models.TextField()
    source_modified_at = models.DateTimeField(null=True, blank=True)
    source_size = models.BigIntegerField(default=0)
    source_sha256 = models.CharField(max_length=64, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.STAGING)
    total_records = models.PositiveIntegerField(default=0)
    matched_records = models.PositiveIntegerField(default=0)
    warning_records = models.PositiveIntegerField(default=0)
    error_records = models.PositiveIntegerField(default=0)
    diagnostics = models.JSONField(default=dict)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-created_at"]


class SourceRecord(models.Model):
    class MatchStatus(models.TextChoices):
        MATCHED = "matched", "已匹配"
        UNMATCHED = "unmatched", "未匹配"
        AMBIGUOUS = "ambiguous", "匹配不唯一"
        NOT_APPLICABLE = "not_applicable", "无需匹配"
        ERROR = "error", "错误"

    snapshot = models.ForeignKey(SourceSnapshot, on_delete=models.CASCADE, related_name="records")
    record_type = models.CharField(max_length=40, db_index=True)
    external_key = models.CharField(max_length=255)
    source_sheet = models.CharField(max_length=120, blank=True)
    row_number = models.PositiveIntegerField(default=0)
    raw_data = models.JSONField(default=dict)
    normalized_data = models.JSONField(default=dict)
    match_status = models.CharField(max_length=20, choices=MatchStatus.choices)
    matched_model = models.CharField(max_length=80, blank=True)
    matched_object_id = models.CharField(max_length=80, blank=True)
    warnings = models.JSONField(default=list)
    errors = models.JSONField(default=list)

    class Meta:
        ordering = ["snapshot_id", "record_type", "source_sheet", "row_number", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["snapshot", "record_type", "external_key", "source_sheet", "row_number"],
                name="uq_source_snapshot_record",
            )
        ]


class FieldMappingProfile(TimeStampedModel):
    class DocumentType(models.TextChoices):
        COMMERCIAL_INVOICE = "CI", "Commercial Invoice"
        PACKING_LIST = "PL", "Packing List"

    name = models.CharField(max_length=120)
    document_type = models.CharField(max_length=10, choices=DocumentType.choices)
    mappings = models.JSONField(default=dict, help_text="Canonical field -> source column")
    required_fields = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)
    is_default = models.BooleanField(default=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="field_mapping_profiles"
    )

    class Meta:
        ordering = ["document_type", "name"]
        constraints = [
            models.UniqueConstraint(fields=["document_type", "name"], name="uq_mapping_profile_type_name")
        ]


class ImportedTradeDocument(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "待复核"
        READY = "ready", "可入账"
        POSTED = "posted", "已保存"
        EXCEPTION = "exception", "存在异常"

    snapshot = models.ForeignKey(SourceSnapshot, on_delete=models.PROTECT, related_name="trade_documents")
    document_type = models.CharField(max_length=10, choices=FieldMappingProfile.DocumentType.choices)
    reference = models.CharField(max_length=160)
    source_workbook = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    header_data = models.JSONField(default=dict, blank=True)
    error_count = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="imported_trade_documents"
    )

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["snapshot", "document_type", "reference"], name="uq_snapshot_trade_document"
            )
        ]


class ImportedTradeDocumentLine(models.Model):
    document = models.ForeignKey(ImportedTradeDocument, on_delete=models.CASCADE, related_name="lines")
    source_record = models.OneToOneField(SourceRecord, on_delete=models.PROTECT, related_name="trade_document_line")
    product = models.ForeignKey("catalog.Product", null=True, blank=True, on_delete=models.PROTECT)
    sku = models.CharField(max_length=80, blank=True)
    description = models.CharField(max_length=255, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    carton_count = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    mapped_data = models.JSONField(default=dict, blank=True)
    errors = models.JSONField(default=list, blank=True)


class ConnectorConfig(TimeStampedModel):
    class Mode(models.TextChoices):
        OFFLINE = "offline", "未配置"
        MANUAL = "manual", "人工替代"
        LIVE = "live", "在线接口"

    connector = models.CharField(max_length=40, unique=True)
    display_name = models.CharField(max_length=120)
    mode = models.CharField(max_length=20, choices=Mode.choices, default=Mode.OFFLINE)
    endpoint = models.URLField(blank=True)
    credential_reference = models.CharField(max_length=120, blank=True)
    settings = models.JSONField(default=dict, blank=True)
    active = models.BooleanField(default=False)
    last_checked_at = models.DateTimeField(null=True, blank=True)
    last_check_status = models.CharField(max_length=20, blank=True)
    last_check_message = models.CharField(max_length=255, blank=True)

    def __str__(self):
        return self.display_name


class IntegrationJob(TimeStampedModel):
    class Direction(models.TextChoices):
        OUTBOUND = "outbound", "发送"
        INBOUND = "inbound", "接收"

    class Status(models.TextChoices):
        DRAFT = "draft", "待准备"
        READY = "ready", "待发送"
        PROCESSING = "processing", "处理中"
        WAITING_RECEIPT = "waiting_receipt", "等待回执"
        SUCCEEDED = "succeeded", "已完成"
        FAILED = "failed", "失败"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=80, unique=True)
    connector = models.CharField(max_length=40, db_index=True)
    operation = models.CharField(max_length=80)
    direction = models.CharField(max_length=20, choices=Direction.choices)
    entity_type = models.CharField(max_length=80)
    entity_id = models.CharField(max_length=80)
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.DRAFT, db_index=True)
    request_payload = models.JSONField(default=dict, blank=True)
    response_payload = models.JSONField(default=dict, blank=True)
    manual_export = models.FileField(upload_to="integration-exports/%Y/%m/", blank=True)
    attempt_count = models.PositiveIntegerField(default=0)
    last_attempt_at = models.DateTimeField(null=True, blank=True)
    last_error = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-created_at"]


class IntegrationReceipt(TimeStampedModel):
    job = models.ForeignKey(IntegrationJob, on_delete=models.PROTECT, related_name="receipts")
    receipt_type = models.CharField(max_length=60)
    external_reference = models.CharField(max_length=120, blank=True)
    status = models.CharField(max_length=40)
    message = models.TextField(blank=True)
    payload = models.JSONField(default=dict, blank=True)
    file = models.FileField(upload_to="integration-receipts/%Y/%m/", blank=True)
    received_at = models.DateTimeField()
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-received_at", "-id"]


class WmsOfflineUpload(models.Model):
    """Immutable receipt for PDA count uploads synced from a warehouse edge PC."""

    source_upload_id = models.CharField(max_length=80, unique=True)
    warehouse_code = models.CharField(max_length=40, blank=True, db_index=True)
    session_code = models.CharField(max_length=120)
    device_id = models.CharField(max_length=128)
    operator_name = models.CharField(max_length=120, blank=True)
    uploaded_at = models.DateTimeField()
    payload = models.JSONField(default=dict)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    received_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-received_at", "source_upload_id"]


class PIWorkbenchRecord(TimeStampedModel):
    """PI workbench records staged against ERP master and document identities."""

    class Entity(models.TextChoices):
        PRODUCT = "product", "商品主数据快照"
        DEMAND = "demand", "需求"
        PI = "pi", "PI"
        PI_LINE = "pi_line", "PI 明细"
        SEA_SHIPMENT = "sea_shipment", "海运柜"
        SEA_LINE = "sea_line", "海运明细"

    source_id = models.CharField(max_length=120)
    entity = models.CharField(max_length=20, choices=Entity.choices)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="children"
    )
    source_payload = models.JSONField(default=dict)
    payload_hash = models.CharField(max_length=64)
    product = models.ForeignKey(
        "catalog.Product", null=True, blank=True, on_delete=models.PROTECT, related_name="pi_workbench_records"
    )
    supplier = models.ForeignKey(
        "catalog.Supplier", null=True, blank=True, on_delete=models.PROTECT, related_name="pi_workbench_records"
    )
    purchase_order_line = models.ForeignKey(
        "purchasing.PurchaseOrderLine", null=True, blank=True, on_delete=models.PROTECT,
        related_name="pi_workbench_records",
    )
    inbound_shipment = models.ForeignKey(
        "purchasing.InboundShipment", null=True, blank=True, on_delete=models.PROTECT,
        related_name="pi_workbench_records",
    )
    inbound_shipment_line = models.ForeignKey(
        "purchasing.InboundShipmentLine", null=True, blank=True, on_delete=models.PROTECT,
        related_name="pi_workbench_records",
    )
    matched_pi_lines = models.ManyToManyField(
        "self", symmetrical=False, blank=True, related_name="matched_sea_lines"
    )
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["entity", "source_id"], name="uq_pi_workbench_source_entity")
        ]
        ordering = ["entity", "source_id"]


class PIWorkbenchRecordRevision(models.Model):
    record = models.ForeignKey(PIWorkbenchRecord, on_delete=models.PROTECT, related_name="revisions")
    payload_hash = models.CharField(max_length=64)
    source_payload = models.JSONField(default=dict)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["record", "payload_hash"], name="uq_pi_workbench_revision_hash")
        ]
        ordering = ["recorded_at", "id"]


class EmailTemplate(TimeStampedModel):
    class Language(models.TextChoices):
        ZH = "zh", "中文"
        EN = "en", "English"
        IT = "it", "Italiano"

    code = models.CharField(max_length=80, unique=True)
    name = models.CharField(max_length=160)
    entity_type = models.CharField(max_length=80, blank=True, db_index=True)
    language = models.CharField(max_length=5, choices=Language.choices, default=Language.ZH)
    subject_template = models.CharField(max_length=255)
    body_template = models.TextField()
    default_attachments = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["entity_type", "code", "language"]

    def __str__(self):
        return f"{self.code} - {self.name}"


class MailboxAccount(TimeStampedModel):
    class Provider(models.TextChoices):
        MANUAL = "manual", "人工登记"
        IMAP = "imap", "IMAP / SMTP"
        MICROSOFT = "microsoft", "Microsoft 365"
        GOOGLE = "google", "Google Workspace"
        FUMAMX = "fumamx", "孚盟邮箱"

    class Mode(models.TextChoices):
        OFFLINE = "offline", "未配置"
        MANUAL = "manual", "人工替代"
        LIVE = "live", "在线同步"

    class SyncStatus(models.TextChoices):
        NOT_CONFIGURED = "not_configured", "未配置"
        READY = "ready", "待同步"
        SYNCING = "syncing", "同步中"
        SUCCEEDED = "succeeded", "同步成功"
        FAILED = "failed", "同步失败"

    code = models.CharField(max_length=80, unique=True)
    name = models.CharField(max_length=160)
    email_address = models.EmailField()
    display_name = models.CharField(max_length=160, blank=True)
    reply_to = models.EmailField(blank=True)
    provider = models.CharField(max_length=30, choices=Provider.choices, default=Provider.MANUAL)
    mode = models.CharField(max_length=20, choices=Mode.choices, default=Mode.OFFLINE)
    endpoint = models.URLField(blank=True)
    credential_reference = models.CharField(max_length=160, blank=True)
    credential_ciphertext = models.TextField(blank=True)
    imap_host = models.CharField(max_length=255, blank=True)
    imap_port = models.PositiveIntegerField(default=993)
    imap_use_ssl = models.BooleanField(default=True)
    smtp_host = models.CharField(max_length=255, blank=True)
    smtp_port = models.PositiveIntegerField(default=465)
    smtp_use_ssl = models.BooleanField(default=True)
    smtp_starttls = models.BooleanField(default=False)
    sync_interval_minutes = models.PositiveIntegerField(default=3)
    last_uid = models.PositiveBigIntegerField(default=0)
    default_outbound = models.BooleanField(default=False)
    active = models.BooleanField(default=False)
    sync_status = models.CharField(max_length=30, choices=SyncStatus.choices, default=SyncStatus.NOT_CONFIGURED)
    last_sync_at = models.DateTimeField(null=True, blank=True)
    last_sync_attempt_at = models.DateTimeField(null=True, blank=True)
    last_sync_message = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["name", "email_address"]

    def __str__(self):
        return f"{self.name} <{self.email_address}>"


class EmailThread(TimeStampedModel):
    class Status(models.TextChoices):
        OPEN = "open", "处理中"
        CLOSED = "closed", "已关闭"

    subject = models.CharField(max_length=255)
    participants = models.JSONField(default=list, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.OPEN, db_index=True)
    assigned_to = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="assigned_email_threads")
    entity_type = models.CharField(max_length=80, blank=True, db_index=True)
    entity_id = models.CharField(max_length=80, blank=True, db_index=True)
    document_number = models.CharField(max_length=120, blank=True)
    customer_name = models.CharField(max_length=200, blank=True)
    unread_count = models.PositiveIntegerField(default=0)
    last_message_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ["-last_message_at", "-id"]

    def __str__(self):
        return self.subject


class InboundEmail(TimeStampedModel):
    class Source(models.TextChoices):
        MANUAL = "manual", "人工登记"
        CONNECTOR = "connector", "邮箱同步"
        IMPORT = "import", "文件导入"

    number = models.CharField(max_length=80, unique=True, default=inbound_email_number)
    mailbox = models.ForeignKey(MailboxAccount, null=True, blank=True, on_delete=models.SET_NULL, related_name="inbound_emails")
    thread = models.ForeignKey(EmailThread, on_delete=models.CASCADE, related_name="inbound_emails")
    external_message_id = models.CharField(max_length=255, blank=True, db_index=True)
    external_thread_id = models.CharField(max_length=255, blank=True, db_index=True)
    source = models.CharField(max_length=20, choices=Source.choices, default=Source.MANUAL)
    from_email = models.EmailField()
    from_name = models.CharField(max_length=200, blank=True)
    to = models.JSONField(default=list, blank=True)
    cc = models.JSONField(default=list, blank=True)
    subject = models.CharField(max_length=255)
    body_text = models.TextField(blank=True)
    body_html = models.TextField(blank=True)
    attachments = models.JSONField(default=list, blank=True)
    received_at = models.DateTimeField(default=timezone.now, db_index=True)
    read_at = models.DateTimeField(null=True, blank=True)
    starred = models.BooleanField(default=False, db_index=True)
    archived = models.BooleanField(default=False, db_index=True)
    internal_note = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="captured_inbound_emails")

    class Meta:
        ordering = ["-received_at", "-id"]
        indexes = [models.Index(fields=["archived", "read_at", "received_at"])]

    def __str__(self):
        return f"{self.number} - {self.subject}"


class EmailSuppression(TimeStampedModel):
    class Reason(models.TextChoices):
        OPT_OUT = "opt_out", "主动退订"
        HARD_BOUNCE = "hard_bounce", "永久退信"
        COMPLAINT = "complaint", "投诉"
        INVALID = "invalid", "无效地址"
        MANUAL = "manual", "人工停发"

    email = models.EmailField(unique=True)
    reason = models.CharField(max_length=30, choices=Reason.choices, default=Reason.MANUAL)
    source = models.CharField(max_length=120, blank=True)
    note = models.TextField(blank=True)
    active = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="email_suppressions",
    )

    class Meta:
        ordering = ["email"]

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        return super().save(*args, **kwargs)


class EmailCampaign(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        READY = "ready", "待发送"
        PAUSED = "paused", "已暂停"
        IN_PROGRESS = "in_progress", "发送中"
        COMPLETED = "completed", "已完成"
        CANCELLED = "cancelled", "已取消"

    batch_key = models.CharField(max_length=80, unique=True, db_index=True)
    name = models.CharField(max_length=200)
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.DRAFT, db_index=True)
    mailbox = models.ForeignKey(
        MailboxAccount, null=True, blank=True, on_delete=models.SET_NULL, related_name="campaigns"
    )
    language = models.CharField(max_length=5, choices=EmailTemplate.Language.choices, default=EmailTemplate.Language.IT)
    subject_template = models.CharField(max_length=255)
    body_template = models.TextField()
    body_html_template = models.TextField(blank=True)
    recipient_count = models.PositiveIntegerField(default=0)
    duplicate_count = models.PositiveIntegerField(default=0)
    suppressed_count = models.PositiveIntegerField(default=0)
    scheduled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    send_rate_per_minute = models.PositiveIntegerField(default=20)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="email_campaigns"
    )

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.batch_key} - {self.name}"


class OutboundEmail(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        READY = "ready", "待发送"
        WAITING_RECEIPT = "waiting_receipt", "等待回执"
        SUCCEEDED = "succeeded", "已送达"
        FAILED = "failed", "失败"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=80, unique=True, default=outbound_email_number)
    entity_type = models.CharField(max_length=80, db_index=True)
    entity_id = models.CharField(max_length=80, db_index=True)
    document_number = models.CharField(max_length=120, blank=True)
    recipient_email = models.EmailField()
    cc = models.JSONField(default=list, blank=True)
    bcc = models.JSONField(default=list, blank=True)
    language = models.CharField(max_length=5, choices=EmailTemplate.Language.choices, default=EmailTemplate.Language.ZH)
    subject = models.CharField(max_length=255)
    body = models.TextField()
    body_html = models.TextField(blank=True)
    attachments = models.JSONField(default=list, blank=True)
    context_snapshot = models.JSONField(default=dict, blank=True)
    template = models.ForeignKey(EmailTemplate, null=True, blank=True, on_delete=models.SET_NULL, related_name="emails")
    mailbox = models.ForeignKey(MailboxAccount, null=True, blank=True, on_delete=models.SET_NULL, related_name="outbound_emails")
    thread = models.ForeignKey(EmailThread, null=True, blank=True, on_delete=models.SET_NULL, related_name="outbound_emails")
    in_reply_to = models.ForeignKey(InboundEmail, null=True, blank=True, on_delete=models.SET_NULL, related_name="reply_drafts")
    integration_job = models.OneToOneField(IntegrationJob, null=True, blank=True, on_delete=models.SET_NULL, related_name="email")
    campaign = models.ForeignKey(
        EmailCampaign, null=True, blank=True, on_delete=models.SET_NULL, related_name="emails"
    )
    priority = models.CharField(max_length=20, default="normal")
    scheduled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    status = models.CharField(max_length=30, choices=Status.choices, default=Status.DRAFT, db_index=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="outbound_emails")

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["entity_type", "entity_id", "status"])]
