from uuid import uuid4

from .models import IntegrationJob, OutboundEmail


def prepare_outbound_job(*, connector, operation, entity, user, payload=None):
    """Create an auditable outbound job without contacting an external system."""
    return IntegrationJob.objects.create(
        number=f"JOB-{connector.upper()}-{uuid4().hex[:12].upper()}",
        connector=connector,
        operation=operation,
        direction=IntegrationJob.Direction.OUTBOUND,
        entity_type=entity.__class__.__name__,
        entity_id=str(entity.pk),
        status=IntegrationJob.Status.DRAFT,
        request_payload=payload or {},
        created_by=user,
    )


def prepare_outbound_email(*, entity, user, recipient, subject, body, attachments, operation, document_number=""):
    """Create one sendable email and its auditable connector job without contacting SMTP."""
    job = prepare_outbound_job(
        connector="email", operation=operation, entity=entity, user=user,
        payload={
            "recipient": recipient, "subject": subject, "document_number": document_number,
            "attachments": attachments,
        },
    )
    job.status = IntegrationJob.Status.READY
    job.save(update_fields=["status", "updated_at"])
    return OutboundEmail.objects.create(
        entity_type=entity.__class__.__name__, entity_id=str(entity.pk),
        document_number=document_number, recipient_email=recipient,
        subject=subject, body=body, attachments=attachments,
        integration_job=job, status=OutboundEmail.Status.READY, created_by=user,
    )
