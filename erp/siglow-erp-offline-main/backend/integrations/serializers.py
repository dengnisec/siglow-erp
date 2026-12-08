from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db.models import Count
from rest_framework import serializers
from django.utils.text import slugify

from .credential_store import CredentialStoreError, encrypt_secret
from .models import (
    ConnectorConfig, EmailCampaign, EmailSuppression, EmailTemplate, EmailThread, ImportBatch, ImportRow, InboundEmail,
    FieldMappingProfile, ImportedTradeDocument, ImportedTradeDocumentLine,
    IntegrationJob, IntegrationReceipt, MailboxAccount, OutboundEmail, SourceRecord, SourceSnapshot,
)


class ImportRowSerializer(serializers.ModelSerializer):
    class Meta:
        model = ImportRow
        fields = "__all__"


class ImportBatchSerializer(serializers.ModelSerializer):
    rows = ImportRowSerializer(many=True, read_only=True)
    file = serializers.FileField(write_only=True)

    class Meta:
        model = ImportBatch
        fields = "__all__"
        read_only_fields = [
            "status", "total_rows", "valid_rows", "error_rows", "uploaded_by"
        ]


class ImportBatchListSerializer(serializers.ModelSerializer):
    """Import queue row without serialising every workbook row."""

    class Meta:
        model = ImportBatch
        fields = [
            "id", "source", "original_filename", "status", "total_rows",
            "valid_rows", "error_rows", "created_at", "updated_at", "uploaded_by",
        ]
        read_only_fields = fields


class SourceRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = SourceRecord
        fields = "__all__"


class SourceSnapshotSerializer(serializers.ModelSerializer):
    class Meta:
        model = SourceSnapshot
        fields = "__all__"
        read_only_fields = [field.name for field in SourceSnapshot._meta.fields]


class FieldMappingProfileSerializer(serializers.ModelSerializer):
    document_type_label = serializers.CharField(source="get_document_type_display", read_only=True)

    class Meta:
        model = FieldMappingProfile
        fields = "__all__"
        read_only_fields = ["created_by"]

    def validate(self, attrs):
        mappings = attrs.get("mappings", getattr(self.instance, "mappings", {}))
        required = attrs.get("required_fields", getattr(self.instance, "required_fields", []))
        if not isinstance(mappings, dict) or not mappings:
            raise serializers.ValidationError({"mappings": "至少配置一个字段映射。"})
        missing = [field for field in required if field not in mappings]
        if missing:
            raise serializers.ValidationError({"required_fields": f"必填字段未映射：{', '.join(missing)}"})
        return attrs


class ImportedTradeDocumentLineSerializer(serializers.ModelSerializer):
    product_sku = serializers.CharField(source="product.sku", read_only=True, default="")

    class Meta:
        model = ImportedTradeDocumentLine
        fields = "__all__"


class ImportedTradeDocumentSerializer(serializers.ModelSerializer):
    lines = ImportedTradeDocumentLineSerializer(many=True, read_only=True)
    document_type_label = serializers.CharField(source="get_document_type_display", read_only=True)

    class Meta:
        model = ImportedTradeDocument
        fields = "__all__"
        read_only_fields = ["snapshot", "document_type", "reference", "source_workbook", "status", "error_count", "created_by"]


class ConnectorConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = ConnectorConfig
        fields = "__all__"
        extra_kwargs = {"credential_reference": {"write_only": True}}


class IntegrationReceiptSerializer(serializers.ModelSerializer):
    class Meta:
        model = IntegrationReceipt
        fields = "__all__"
        read_only_fields = ["recorded_by"]


class IntegrationJobSerializer(serializers.ModelSerializer):
    receipts = IntegrationReceiptSerializer(many=True, read_only=True)
    connector_mode = serializers.SerializerMethodField()

    class Meta:
        model = IntegrationJob
        fields = "__all__"
        read_only_fields = ["created_by", "attempt_count", "last_attempt_at", "last_error"]

    def get_connector_mode(self, obj):
        config = ConnectorConfig.objects.filter(connector=obj.connector).first()
        return config.mode if config else ConnectorConfig.Mode.OFFLINE


class EmailTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = EmailTemplate
        fields = "__all__"


class MailboxAccountSerializer(serializers.ModelSerializer):
    DEFAULT_DOMAIN = "siglowitalia.com"
    SERVICE_PRESETS = {
        "aruba": {
            "label": "Aruba 企业邮箱",
            "display_name": "Siglow S.r.l.",
            "imap_host": "imaps.aruba.it",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtps.aruba.it",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
        "tencent": {
            "label": "腾讯企业邮箱",
            "display_name": "New Lights",
            "imap_host": "imap.exmail.qq.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.exmail.qq.com",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
        "gmail": {
            "label": "Google / Gmail",
            "display_name": "",
            "imap_host": "imap.gmail.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.gmail.com",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
        "microsoft": {
            "label": "Microsoft 365 / Outlook",
            "display_name": "",
            "imap_host": "outlook.office365.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.office365.com",
            "smtp_port": 587,
            "smtp_use_ssl": False,
            "smtp_starttls": True,
        },
        "qq": {
            "label": "QQ 邮箱",
            "display_name": "",
            "imap_host": "imap.qq.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.qq.com",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
        "netease": {
            "label": "网易邮箱",
            "display_name": "",
            "imap_host": "imap.163.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.163.com",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
        "zoho": {
            "label": "Zoho Mail",
            "display_name": "",
            "imap_host": "imap.zoho.com",
            "imap_port": 993,
            "imap_use_ssl": True,
            "smtp_host": "smtp.zoho.com",
            "smtp_port": 465,
            "smtp_use_ssl": True,
            "smtp_starttls": False,
        },
    }
    DOMAIN_PRESETS = {
        "siglowitalia.com": "aruba",
        "new-lights.com": "tencent",
        "gmail.com": "gmail",
        "googlemail.com": "gmail",
        "outlook.com": "microsoft",
        "hotmail.com": "microsoft",
        "live.com": "microsoft",
        "qq.com": "qq",
        "163.com": "netease",
        "126.com": "netease",
        "zoho.com": "zoho",
    }
    provider_label = serializers.CharField(source="get_provider_display", read_only=True)
    mode_label = serializers.CharField(source="get_mode_display", read_only=True)
    sync_status_label = serializers.CharField(source="get_sync_status_display", read_only=True)
    password = serializers.CharField(
        write_only=True, required=False, allow_blank=True, trim_whitespace=False,
        style={"input_type": "password"},
    )
    has_password = serializers.SerializerMethodField()
    service_label = serializers.SerializerMethodField()
    provider_preset = serializers.CharField(write_only=True, required=False, allow_blank=True, default="auto")
    manual_config = serializers.BooleanField(write_only=True, required=False, default=False)
    code = serializers.CharField(required=False, allow_blank=True)
    name = serializers.CharField(required=False, allow_blank=True)
    email_address = serializers.CharField(required=False)

    class Meta:
        model = MailboxAccount
        exclude = ["credential_ciphertext"]
        extra_kwargs = {"credential_reference": {"write_only": True}}

    def get_has_password(self, obj):
        return bool(obj.credential_ciphertext)

    def get_service_label(self, obj):
        for preset in self.SERVICE_PRESETS.values():
            if obj.imap_host == preset["imap_host"] and obj.smtp_host == preset["smtp_host"]:
                return preset["label"]
        return "自定义 IMAP / SMTP"

    @staticmethod
    def _unique_code(email_address, name):
        local_part = str(email_address or "").split("@", 1)[0]
        base = slugify(local_part or name or "mailbox")[:64] or "mailbox"
        candidate = base
        counter = 2
        while MailboxAccount.objects.filter(code=candidate).exists():
            candidate = f"{base[:58]}-{counter}"
            counter += 1
        return candidate

    @staticmethod
    def _encrypt_password(validated_data):
        password = validated_data.pop("password", "")
        if password:
            try:
                validated_data["credential_ciphertext"] = encrypt_secret(password)
            except CredentialStoreError as exc:
                raise serializers.ValidationError({"password": str(exc)}) from exc
            validated_data["sync_status"] = MailboxAccount.SyncStatus.READY
            validated_data["last_sync_message"] = "邮箱凭据已更新，等待连接检测。"
        return validated_data

    def validate(self, attrs):
        requested_preset = str(attrs.pop("provider_preset", "auto") or "auto").strip().lower()
        manual_config = bool(attrs.pop("manual_config", False)) or requested_preset == "manual"
        if requested_preset not in {"auto", "manual", *self.SERVICE_PRESETS.keys()}:
            raise serializers.ValidationError({"provider_preset": "请选择有效的邮箱服务商。"})
        raw_account = str(attrs.get("email_address", getattr(self.instance, "email_address", ""))).strip().lower()
        if not raw_account:
            raise serializers.ValidationError({"email_address": "请输入邮箱账号。"})
        email_address = raw_account if "@" in raw_account else f"{raw_account}@{self.DEFAULT_DOMAIN}"
        try:
            validate_email(email_address)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"email_address": "邮箱账号格式不正确。"}) from exc
        local_part, domain = email_address.rsplit("@", 1)
        effective_instance = self.instance or MailboxAccount.objects.filter(
            email_address__iexact=email_address
        ).first()
        preset = None
        if not manual_config and requested_preset not in {"auto", "manual"}:
            preset = self.SERVICE_PRESETS[requested_preset]
        elif not manual_config and domain in self.DOMAIN_PRESETS:
            preset = self.SERVICE_PRESETS[self.DOMAIN_PRESETS[domain]]
        elif not manual_config:
            saved_domain_account = None
            if effective_instance and effective_instance.imap_host and effective_instance.smtp_host:
                saved_domain_account = effective_instance
            if saved_domain_account is None:
                saved_domain_account = MailboxAccount.objects.exclude(
                    pk=getattr(effective_instance, "pk", None)
                ).filter(email_address__iendswith=f"@{domain}", active=True).exclude(
                    imap_host=""
                ).exclude(smtp_host="").first()
            if saved_domain_account:
                preset = {
                    "label": "已保存的域名配置",
                    "display_name": saved_domain_account.display_name,
                    "imap_host": saved_domain_account.imap_host,
                    "imap_port": saved_domain_account.imap_port,
                    "imap_use_ssl": saved_domain_account.imap_use_ssl,
                    "smtp_host": saved_domain_account.smtp_host,
                    "smtp_port": saved_domain_account.smtp_port,
                    "smtp_use_ssl": saved_domain_account.smtp_use_ssl,
                    "smtp_starttls": saved_domain_account.smtp_starttls,
                }
        if preset is None and not manual_config:
            raise serializers.ValidationError({
                "email_address": "未能自动识别该域名的邮箱服务商，请展开“高级设置”选择服务商或填写 IMAP / SMTP 参数。"
            })
        if manual_config:
            imap_host = str(attrs.get("imap_host", getattr(effective_instance, "imap_host", ""))).strip()
            smtp_host = str(attrs.get("smtp_host", getattr(effective_instance, "smtp_host", ""))).strip()
            if not imap_host or not smtp_host:
                raise serializers.ValidationError({
                    "imap_host": "手动配置时必须填写 IMAP 主机。",
                    "smtp_host": "手动配置时必须填写 SMTP 主机。",
                })
            preset = {
                "label": "自定义 IMAP / SMTP",
                "display_name": str(attrs.get("display_name", getattr(effective_instance, "display_name", ""))).strip(),
                "imap_host": imap_host,
                "imap_port": attrs.get("imap_port", getattr(effective_instance, "imap_port", 993)),
                "imap_use_ssl": attrs.get("imap_use_ssl", getattr(effective_instance, "imap_use_ssl", True)),
                "smtp_host": smtp_host,
                "smtp_port": attrs.get("smtp_port", getattr(effective_instance, "smtp_port", 465)),
                "smtp_use_ssl": attrs.get("smtp_use_ssl", getattr(effective_instance, "smtp_use_ssl", True)),
                "smtp_starttls": attrs.get("smtp_starttls", getattr(effective_instance, "smtp_starttls", False)),
            }
        current_default = bool(getattr(effective_instance, "default_outbound", False))
        has_other_default = MailboxAccount.objects.filter(active=True, default_outbound=True).exclude(
            pk=getattr(effective_instance, "pk", None)
        ).exists()
        attrs.update({
            "email_address": email_address,
            "name": local_part,
            "display_name": str(attrs.get("display_name", "")).strip() or preset["display_name"] or local_part,
            "reply_to": str(attrs.get("reply_to", "")).strip() or email_address,
            "provider": MailboxAccount.Provider.IMAP,
            "mode": MailboxAccount.Mode.LIVE,
            "imap_host": preset["imap_host"],
            "imap_port": preset["imap_port"],
            "imap_use_ssl": preset["imap_use_ssl"],
            "smtp_host": preset["smtp_host"],
            "smtp_port": preset["smtp_port"],
            "smtp_use_ssl": preset["smtp_use_ssl"],
            "smtp_starttls": preset["smtp_starttls"],
            "sync_interval_minutes": attrs.get("sync_interval_minutes", getattr(effective_instance, "sync_interval_minutes", 3)),
            "default_outbound": current_default or not has_other_default,
            "active": True,
        })
        credential_reference = attrs.get("credential_reference", getattr(self.instance, "credential_reference", ""))
        credential_ciphertext = getattr(effective_instance, "credential_ciphertext", "")
        if not attrs.get("password") and not credential_ciphertext and not credential_reference:
            raise serializers.ValidationError({"password": "请输入邮箱密码或客户端授权码。"})
        return attrs

    def create(self, validated_data):
        existing = MailboxAccount.objects.filter(email_address__iexact=validated_data.get("email_address", "")).first()
        if existing:
            return super().update(existing, self._encrypt_password(validated_data))
        if not str(validated_data.get("code", "")).strip():
            validated_data["code"] = self._unique_code(
                validated_data.get("email_address"), validated_data.get("name")
            )
        return super().create(self._encrypt_password(validated_data))

    def update(self, instance, validated_data):
        return super().update(instance, self._encrypt_password(validated_data))


class EmailThreadSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    assigned_to_name = serializers.CharField(source="assigned_to.username", read_only=True)
    inbound_count = serializers.IntegerField(source="inbound_emails.count", read_only=True)
    outbound_count = serializers.IntegerField(source="outbound_emails.count", read_only=True)

    class Meta:
        model = EmailThread
        fields = "__all__"
        read_only_fields = ["unread_count", "last_message_at"]


class InboundEmailSerializer(serializers.ModelSerializer):
    source_label = serializers.CharField(source="get_source_display", read_only=True)
    mailbox_name = serializers.CharField(source="mailbox.name", read_only=True)
    mailbox_email = serializers.CharField(source="mailbox.email_address", read_only=True)
    thread_subject = serializers.CharField(source="thread.subject", read_only=True)
    thread_status = serializers.CharField(source="thread.status", read_only=True)
    thread_entity_type = serializers.CharField(source="thread.entity_type", read_only=True)
    thread_entity_id = serializers.CharField(source="thread.entity_id", read_only=True)
    thread_document_number = serializers.CharField(source="thread.document_number", read_only=True)
    assigned_to = serializers.IntegerField(source="thread.assigned_to_id", read_only=True)
    assigned_to_name = serializers.CharField(source="thread.assigned_to.username", read_only=True)
    is_read = serializers.SerializerMethodField()

    class Meta:
        model = InboundEmail
        fields = "__all__"
        read_only_fields = ["number", "thread", "source", "read_at", "created_by"]

    def get_is_read(self, obj):
        return obj.read_at is not None

    def validate(self, attrs):
        for field in ("to", "cc", "attachments"):
            value = attrs.get(field, getattr(self.instance, field, []))
            if not isinstance(value, list):
                raise serializers.ValidationError({field: "必须是数组。"})
        return attrs


class OutboundEmailSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True)
    connector_mode = serializers.SerializerMethodField()

    class Meta:
        model = OutboundEmail
        fields = "__all__"
        read_only_fields = ["number", "status", "integration_job", "sent_at", "created_by"]

    def get_connector_mode(self, obj):
        config = ConnectorConfig.objects.filter(connector="email").first()
        return config.mode if config else ConnectorConfig.Mode.OFFLINE

    def validate(self, attrs):
        for field in ("cc", "bcc", "attachments"):
            value = attrs.get(field, getattr(self.instance, field, []))
            if not isinstance(value, list):
                raise serializers.ValidationError({field: "必须是数组。"})
        recipient = str(attrs.get("recipient_email", getattr(self.instance, "recipient_email", ""))).strip().lower()
        if recipient and EmailSuppression.objects.filter(email__iexact=recipient, active=True).exists():
            raise serializers.ValidationError({"recipient_email": "该邮箱位于停发名单，不能创建发送任务。"})
        return attrs


class EmailSuppressionSerializer(serializers.ModelSerializer):
    reason_label = serializers.CharField(source="get_reason_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, allow_null=True)

    class Meta:
        model = EmailSuppression
        fields = "__all__"
        read_only_fields = ["created_by"]


class EmailCampaignSerializer(serializers.ModelSerializer):
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    mailbox_email = serializers.CharField(source="mailbox.email_address", read_only=True, allow_null=True)
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, allow_null=True)
    counts = serializers.SerializerMethodField()

    class Meta:
        model = EmailCampaign
        fields = "__all__"
        read_only_fields = [
            "batch_key", "recipient_count", "duplicate_count", "suppressed_count", "created_by",
        ]

    def get_counts(self, obj):
        counts = {value: 0 for value, _label in OutboundEmail.Status.choices}
        for row in obj.emails.values("status").annotate(total=Count("id")):
            counts[row["status"]] = row["total"]
        return counts
