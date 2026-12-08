from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.utils import timezone

from core.models import AuditEvent
from sales.models import CreditNote, CreditNoteLine, PaymentAllocation

from .models import (
    CashbookEntry, CommissionRecalculationTask, CommissionSettlement,
    CommissionSettlementLine, PaymentRequest,
)


CENT = Decimal("0.01")


@transaction.atomic
def calculate_commission_settlement(settlement, actor):
    if settlement.status != CommissionSettlement.Status.DRAFT:
        raise ValueError("Only draft settlements can be recalculated.")
    settlement.lines.all().delete()
    settlement.carry_forward_from = None
    settlement.save(update_fields=["carry_forward_from"])
    used_pairs = set(
        CommissionSettlementLine.objects.exclude(settlement=settlement)
        .exclude(settlement__status=CommissionSettlement.Status.REVERSED)
        .values_list("payment_allocation_id", "invoice_line_id")
    )
    used_credit_lines = set(
        CommissionSettlementLine.objects.exclude(settlement=settlement)
        .exclude(settlement__status=CommissionSettlement.Status.REVERSED)
        .exclude(credit_note_line__isnull=True)
        .values_list("credit_note_line_id", flat=True)
    )
    allocations = PaymentAllocation.objects.select_related(
        "receipt", "invoice", "invoice__order", "invoice__customer"
    ).prefetch_related(
        "invoice__lines__product", "invoice__lines__order_line__applied_promotion",
        "invoice__order__commission_assignments",
    ).filter(
        receipt__payment_date__gte=settlement.period_start,
        receipt__payment_date__lte=settlement.period_end,
        receipt__status="posted",
        invoice__currency=settlement.currency,
    ).exclude(invoice__status="cancelled")
    lines = []
    for allocation in allocations:
        assignments = {x.salesperson_id: Decimal(x.share_percent) for x in allocation.invoice.order.commission_assignments.all()}
        if assignments:
            share = assignments.get(settlement.salesperson_id)
            if not share:
                continue
        elif allocation.invoice.order.sales_owner_id == settlement.salesperson_id:
            share = Decimal("100")
        else:
            continue
        invoice_total = Decimal(allocation.invoice.total or 0)
        if invoice_total <= 0:
            continue
        paid_ratio = min(Decimal(allocation.amount) / invoice_total, Decimal("1"))
        for invoice_line in allocation.invoice.lines.all():
            if (allocation.id, invoice_line.id) in used_pairs:
                continue
            basis = (
                Decimal(invoice_line.net_total) * paid_ratio * share / Decimal("100")
            ).quantize(CENT, rounding=ROUND_HALF_UP)
            if basis <= 0:
                continue
            order_line = invoice_line.order_line
            rate = Decimal(
                order_line.commission_rate
                if order_line
                else invoice_line.product.commission_rate
                if invoice_line.product
                else 0
            )
            amount = (basis * rate / Decimal("100")).quantize(CENT, rounding=ROUND_HALF_UP)
            promotion = order_line.applied_promotion if order_line else None
            lines.append(
                CommissionSettlementLine(
                    settlement=settlement,
                    payment_allocation=allocation,
                    invoice_line=invoice_line,
                    sales_amount=basis,
                    commission_rate=rate,
                    commission_amount=amount,
                    commission_source="promotion" if promotion else "order_snapshot" if order_line else "product",
                    promotion_code=promotion.code if promotion else "",
                    line_kind="receipt",
                    policy_snapshot={
                        "rate": str(rate), "share_percent": str(share),
                        "source": "promotion" if promotion else "order_snapshot" if order_line else "product",
                        "promotion_code": promotion.code if promotion else "",
                        "commission_policy": (
                            order_line.pricing_trace.get("commission_policy") if order_line else None
                        ),
                        "commission_policy_id": (
                            order_line.pricing_trace.get("commission_policy_id") if order_line else None
                        ),
                    },
                )
            )
    credit_lines = CreditNoteLine.objects.select_related(
        "credit_note__order", "invoice_line__order_line__applied_promotion", "invoice_line__product"
    ).prefetch_related("credit_note__order__commission_assignments").filter(
        credit_note__issue_date__gte=settlement.period_start,
        credit_note__issue_date__lte=settlement.period_end,
        credit_note__currency=settlement.currency,
        credit_note__status__in=[
            CreditNote.Status.ISSUED, CreditNote.Status.PARTIALLY_SETTLED, CreditNote.Status.SETTLED,
        ],
    )
    for credit_line in credit_lines:
        if credit_line.id in used_credit_lines:
            continue
        order = credit_line.credit_note.order
        assignments = {x.salesperson_id: Decimal(x.share_percent) for x in order.commission_assignments.all()}
        if assignments:
            share = assignments.get(settlement.salesperson_id)
            if not share:
                continue
        elif order.sales_owner_id == settlement.salesperson_id:
            share = Decimal("100")
        else:
            continue
        order_line = credit_line.invoice_line.order_line
        rate = Decimal(
            order_line.commission_rate if order_line else credit_line.invoice_line.product.commission_rate or 0
        )
        basis = -(
            Decimal(credit_line.net_total) * share / Decimal("100")
        ).quantize(CENT, rounding=ROUND_HALF_UP)
        amount = (basis * rate / Decimal("100")).quantize(CENT, rounding=ROUND_HALF_UP)
        promotion = order_line.applied_promotion if order_line else None
        lines.append(CommissionSettlementLine(
            settlement=settlement, payment_allocation=None, credit_note_line=credit_line,
            invoice_line=credit_line.invoice_line, sales_amount=basis, commission_rate=rate,
            commission_amount=amount, line_kind="credit_clawback",
            commission_source="credit_clawback", promotion_code=promotion.code if promotion else "",
            policy_snapshot={
                "rate": str(rate), "share_percent": str(share), "source": "credit_clawback",
                "credit_note": credit_line.credit_note.number,
                "commission_policy": order_line.pricing_trace.get("commission_policy") if order_line else None,
                "commission_policy_id": order_line.pricing_trace.get("commission_policy_id") if order_line else None,
            },
        ))
    prior_negative = (
        CommissionSettlement.objects.filter(
            salesperson=settlement.salesperson,
            currency=settlement.currency,
            period_end__lt=settlement.period_start,
            status__in=[CommissionSettlement.Status.APPROVED, CommissionSettlement.Status.PAID],
            commission_amount__lt=0,
            carried_into__isnull=True,
        )
        .order_by("-period_end", "-id")
        .first()
    )
    if prior_negative:
        lines.append(CommissionSettlementLine(
            settlement=settlement,
            payment_allocation=None,
            credit_note_line=None,
            invoice_line=None,
            sales_amount=Decimal("0"),
            commission_rate=Decimal("0"),
            commission_amount=prior_negative.commission_amount,
            commission_source="recovery_carryforward",
            line_kind="recovery_carryforward",
            policy_snapshot={
                "source": "recovery_carryforward",
                "prior_settlement_id": prior_negative.pk,
                "prior_settlement_number": prior_negative.number,
                "amount": str(prior_negative.commission_amount),
            },
        ))
        settlement.carry_forward_from = prior_negative
    CommissionSettlementLine.objects.bulk_create(lines)
    sales_amount = sum((line.sales_amount for line in lines), Decimal("0"))
    commission_amount = sum((line.commission_amount for line in lines), Decimal("0"))
    weighted_rate = commission_amount * Decimal("100") / sales_amount if sales_amount else Decimal("0")
    settlement.sales_amount = sales_amount.quantize(CENT)
    settlement.commission_amount = commission_amount.quantize(CENT)
    settlement.commission_rate = weighted_rate.quantize(CENT, rounding=ROUND_HALF_UP)
    settlement.save(update_fields=[
        "sales_amount", "commission_amount", "commission_rate", "carry_forward_from", "updated_at",
    ])
    AuditEvent.objects.create(
        entity_type="CommissionSettlement",
        entity_id=str(settlement.id),
        action="calculated",
        actor=actor,
        after={
            "line_count": len(lines),
            "sales_amount": str(settlement.sales_amount),
            "commission_amount": str(settlement.commission_amount),
            "carry_forward_from": prior_negative.number if prior_negative else "",
        },
    )
    return settlement


@transaction.atomic
def approve_commission_settlement(settlement, actor):
    if settlement.status != CommissionSettlement.Status.DRAFT:
        raise ValueError("Only draft settlements can be approved.")
    if not settlement.lines.exists():
        raise ValueError("Calculate settlement details before approval.")
    settlement.status = CommissionSettlement.Status.APPROVED
    settlement.approved_by = actor
    settlement.approved_at = timezone.now()
    settlement.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
    AuditEvent.objects.create(
        entity_type="CommissionSettlement", entity_id=str(settlement.id), action="approved", actor=actor,
        after={"status": settlement.status, "commission_amount": str(settlement.commission_amount)},
    )
    return settlement


@transaction.atomic
def pay_commission_settlement(
    settlement, actor, reference="", payment_account="", actual_amount=None, payment_rate=None,
):
    if settlement.status != CommissionSettlement.Status.APPROVED:
        raise ValueError("Only approved settlements can be paid.")
    if settlement.commission_amount <= 0:
        raise ValueError("A zero or negative commission balance is a recovery balance and cannot be paid.")
    try:
        payment_request = settlement.payment_request
    except PaymentRequest.DoesNotExist:
        payment_request = None
    if not payment_request or payment_request.status != PaymentRequest.Status.APPROVED:
        raise ValueError("Commission payment requires an approved payment request.")
    reference = reference.strip()
    if not reference:
        raise ValueError("A payment reference is required.")
    payment_account = payment_account.strip()
    if not payment_account:
        raise ValueError("A payment account is required.")
    if actual_amount in (None, ""):
        raise ValueError("The actual payment amount is required.")
    if payment_rate in (None, ""):
        raise ValueError("The payment exchange rate is required.")
    try:
        actual_amount = Decimal(str(actual_amount)).quantize(CENT)
        payment_rate = Decimal(str(payment_rate))
    except Exception as exc:
        raise ValueError("Payment amount and exchange rate must be valid numbers.") from exc
    if actual_amount <= 0 or payment_rate <= 0:
        raise ValueError("Payment amount and exchange rate must be greater than zero.")
    if actual_amount != settlement.commission_amount:
        raise ValueError("The actual payment amount must equal the approved commission amount.")
    settlement.status = CommissionSettlement.Status.PAID
    settlement.paid_by = actor
    settlement.paid_at = timezone.now()
    settlement.payment_reference = reference
    settlement.payment_account = payment_account
    settlement.actual_payment_amount = actual_amount
    settlement.payment_exchange_rate_to_eur = payment_rate
    settlement.save(update_fields=[
        "status", "paid_by", "paid_at", "payment_reference", "payment_account",
        "actual_payment_amount", "payment_exchange_rate_to_eur", "updated_at",
    ])
    CashbookEntry.objects.create(
        number=f"CB-COMM-{settlement.number}", entry_date=timezone.localdate(),
        entry_type=CashbookEntry.EntryType.PAYMENT, account_name=payment_account,
        counterparty=settlement.salesperson.get_username(), amount=actual_amount,
        currency=settlement.currency, exchange_rate_to_eur=payment_rate,
        reference_type="CommissionSettlement", reference_id=str(settlement.pk),
        description=reference, posted=True, created_by=actor,
    )
    payment_request.status = PaymentRequest.Status.PAID
    payment_request.save(update_fields=["status", "updated_at"])
    AuditEvent.objects.create(
        entity_type="CommissionSettlement", entity_id=str(settlement.id), action="paid", actor=actor,
        after={
            "status": settlement.status, "payment_reference": reference,
            "payment_account": payment_account, "actual_payment_amount": str(actual_amount),
            "payment_exchange_rate_to_eur": str(payment_rate),
            "payment_request": payment_request.number,
        },
    )
    return settlement


@transaction.atomic
def reverse_commission_settlement(settlement, actor, reason):
    if settlement.status not in (CommissionSettlement.Status.APPROVED, CommissionSettlement.Status.PAID):
        raise ValueError("Only approved or paid settlements can be reversed.")
    if not reason.strip():
        raise ValueError("A reversal reason is required.")
    was_paid = settlement.status == CommissionSettlement.Status.PAID
    released_carry_forward = settlement.carry_forward_from
    settlement.status = CommissionSettlement.Status.REVERSED
    settlement.reversed_by = actor
    settlement.reversed_at = timezone.now()
    settlement.reversal_reason = reason.strip()
    settlement.carry_forward_from = None
    settlement.save(update_fields=[
        "status", "reversed_by", "reversed_at", "reversal_reason", "carry_forward_from", "updated_at",
    ])
    if was_paid:
        original = CashbookEntry.objects.filter(
            reference_type="CommissionSettlement", reference_id=str(settlement.pk), posted=True,
            reversal_entry__isnull=True,
        ).first()
        if original:
            CashbookEntry.objects.create(
                number=f"REV-{original.number}", entry_date=timezone.localdate(),
                entry_type=CashbookEntry.EntryType.ADJUSTMENT, account_name=original.account_name,
                counterparty=original.counterparty, amount=original.amount, currency=original.currency,
                exchange_rate_to_eur=original.exchange_rate_to_eur,
                reference_type="CommissionSettlementReversal", reference_id=str(settlement.pk),
                description=reason.strip(), posted=True, created_by=actor, reversal_of=original,
            )
        try:
            payment_request = settlement.payment_request
        except PaymentRequest.DoesNotExist:
            payment_request = None
        if payment_request and payment_request.status == PaymentRequest.Status.PAID:
            payment_request.status = PaymentRequest.Status.CANCELLED
            payment_request.save(update_fields=["status", "updated_at"])
    task, _ = CommissionRecalculationTask.objects.get_or_create(
        source_settlement=settlement,
        status=CommissionRecalculationTask.Status.PENDING,
        defaults={
            "number": f"CRT-{settlement.pk}-{timezone.now():%Y%m%d%H%M%S%f}",
            "salesperson": settlement.salesperson,
            "currency": settlement.currency,
            "period_start": settlement.period_start,
            "period_end": settlement.period_end,
            "reason": reason.strip(),
            "created_by": actor,
        },
    )
    AuditEvent.objects.create(
        entity_type="CommissionSettlement", entity_id=str(settlement.id), action="reversed", actor=actor,
        after={
            "status": settlement.status,
            "reason": reason.strip(),
            "released_carry_forward": released_carry_forward.number if released_carry_forward else "",
            "recalculation_task": task.number,
        },
    )
    return settlement
