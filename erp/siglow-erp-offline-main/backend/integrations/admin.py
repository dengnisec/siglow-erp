from django.contrib import admin
from .models import EmailTemplate, EmailThread, ImportBatch, ImportRow, InboundEmail, MailboxAccount, OutboundEmail, WmsOfflineUpload

admin.site.register([ImportBatch, ImportRow, EmailTemplate, MailboxAccount, EmailThread, InboundEmail, OutboundEmail, WmsOfflineUpload])
