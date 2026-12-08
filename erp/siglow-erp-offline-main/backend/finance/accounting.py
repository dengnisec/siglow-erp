from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.utils import timezone

from core.models import AccountingPeriod, AuditEvent

from .models import ChartOfAccount, ExchangeRate, JournalEntry, JournalLine


CENT = Decimal("0.01")
DEFAULT_ACCOUNTS = {
    "1000": ("银行存款", ChartOfAccount.AccountType.ASSET),
    "1100": ("应收账款", ChartOfAccount.AccountType.ASSET),
    "1200": ("进项 VAT", ChartOfAccount.AccountType.ASSET),
    "2000": ("应付账款", ChartOfAccount.AccountType.LIABILITY),
    "2100": ("销项 VAT", ChartOfAccount.AccountType.LIABILITY),
    "4000": ("销售收入", ChartOfAccount.AccountType.REVENUE),
    "4010": ("销售退回", ChartOfAccount.AccountType.REVENUE),
    "5000": ("采购成本", ChartOfAccount.AccountType.EXPENSE),
    "6000": ("销售佣金", ChartOfAccount.AccountType.EXPENSE),
    "6100": ("银行手续费", ChartOfAccount.AccountType.EXPENSE),
    "6200": ("收款差额", ChartOfAccount.AccountType.EXPENSE),
    "7100": ("汇兑损益", ChartOfAccount.AccountType.REVENUE),
    "1300": ("固定资产", ChartOfAccount.AccountType.ASSET),
    "1400": ("库存商品", ChartOfAccount.AccountType.ASSET),
    "1310": ("累计折旧及减值", ChartOfAccount.AccountType.ASSET),
    "6300": ("折旧费用", ChartOfAccount.AccountType.EXPENSE),
    "6400": ("资产减值及处置损失", ChartOfAccount.AccountType.EXPENSE),
    "6500": ("库存报废损失", ChartOfAccount.AccountType.EXPENSE),
    "7200": ("资产处置收益", ChartOfAccount.AccountType.REVENUE),
    "3100": ("资产重估储备", ChartOfAccount.AccountType.EQUITY),
}


def resolve_rate(currency, entry_date, supplied=None):
    currency = str(currency or "EUR").upper()
    supplied = Decimal(str(supplied or 0))
    if currency == "EUR":
        return Decimal("1")
    if supplied > 0 and supplied != Decimal("1"):
        return supplied
    row = ExchangeRate.objects.filter(
        source_currency=currency,
        target_currency="EUR",
        status=ExchangeRate.Status.APPROVED,
        rate_date__lte=entry_date,
    ).order_by("-rate_date", "-id").first()
    if not row:
        raise ValueError(f"{currency} 缺少 {entry_date} 当日或之前已审批的兑 EUR 汇率。")
    return row.rate


def _account(code):
    name, account_type = DEFAULT_ACCOUNTS[code]
    account, _ = ChartOfAccount.objects.get_or_create(
        code=code, defaults={"name": name, "account_type": account_type, "active": True}
    )
    return account


@transaction.atomic
def post_journal(*, number, entry_date, description, source_type, source_id, currency, rate, lines, actor):
    existing = JournalEntry.objects.filter(source_type=source_type, source_id=str(source_id)).first()
    if existing:
        return existing
    if AccountingPeriod.objects.filter(
        start_date__lte=entry_date, end_date__gte=entry_date, is_locked=True
    ).exists():
        raise ValueError("单据日期所属会计期间已锁定。")
    rate = resolve_rate(currency, entry_date, rate)
    normalized = []
    total_debit = Decimal("0")
    total_credit = Decimal("0")
    for line in lines:
        debit = (Decimal(str(line.get("debit", 0))) * rate).quantize(CENT, rounding=ROUND_HALF_UP)
        credit = (Decimal(str(line.get("credit", 0))) * rate).quantize(CENT, rounding=ROUND_HALF_UP)
        if debit == 0 and credit == 0:
            continue
        if (debit > 0) == (credit > 0):
            raise ValueError("每条会计分录必须且只能填写借方或贷方。")
        total_debit += debit
        total_credit += credit
        normalized.append({**line, "debit": debit, "credit": credit})
    if total_debit <= 0 or total_debit != total_credit:
        raise ValueError("会计凭证借贷不平衡。")
    entry = JournalEntry.objects.create(
        number=number, entry_date=entry_date, description=description,
        currency=str(currency).upper(), exchange_rate_to_eur=rate,
        status=JournalEntry.Status.POSTED, source_type=source_type, source_id=str(source_id),
        created_by=actor, posted_by=actor, posted_at=timezone.now(),
    )
    JournalLine.objects.bulk_create([
        JournalLine(
            entry=entry, account=_account(line["account"]), description=line.get("description", ""),
            debit=line["debit"], credit=line["credit"], customer=line.get("customer"),
            supplier=line.get("supplier"),
        ) for line in normalized
    ])
    AuditEvent.objects.create(
        actor=actor, action="journal.auto_post", entity_type="JournalEntry", entity_id=str(entry.pk),
        after={"number": entry.number, "source_type": source_type, "source_id": str(source_id),
               "debit_eur": str(total_debit), "credit_eur": str(total_credit)}, source="system",
    )
    return entry


def post_sales_invoice(invoice, actor):
    rate = resolve_rate(invoice.currency, invoice.invoice_date, invoice.exchange_rate_to_eur)
    invoice.exchange_rate_to_eur = rate
    invoice.save(update_fields=["exchange_rate_to_eur", "updated_at"])
    return post_journal(
        number=f"JE-INV-{invoice.number}", entry_date=invoice.invoice_date,
        description=f"销售发票 {invoice.number}", source_type="SalesInvoice", source_id=invoice.pk,
        currency=invoice.currency, rate=rate, actor=actor,
        lines=[
            {"account": "1100", "debit": invoice.total, "customer": invoice.customer},
            {"account": "4000", "credit": invoice.subtotal, "customer": invoice.customer},
            {"account": "2100", "credit": invoice.vat_total, "customer": invoice.customer},
        ],
    )


def post_payment_receipt(receipt, actor):
    rate = resolve_rate(receipt.currency, receipt.payment_date, receipt.exchange_rate_to_eur)
    receipt.exchange_rate_to_eur = rate
    receipt.save(update_fields=["exchange_rate_to_eur", "updated_at"])
    return post_journal(
        number=f"JE-RCPT-{receipt.number}", entry_date=receipt.payment_date,
        description=f"客户回款 {receipt.number}", source_type="PaymentReceipt", source_id=receipt.pk,
        currency=receipt.currency, rate=rate, actor=actor,
        lines=[
            {"account": "1000", "debit": receipt.amount, "customer": receipt.customer},
            {"account": "1100", "credit": receipt.amount, "customer": receipt.customer},
        ],
    )


def post_reconciled_receipt(receipt, match, actor):
    bank_currency = match.statement_line.statement.currency
    bank_rate = resolve_rate(bank_currency, receipt.payment_date)
    invoice_rate = resolve_rate(receipt.currency, receipt.payment_date, receipt.exchange_rate_to_eur)
    receipt.exchange_rate_to_eur = invoice_rate
    receipt.save(update_fields=["exchange_rate_to_eur", "updated_at"])
    bank_eur = (match.amount * bank_rate).quantize(CENT, rounding=ROUND_HALF_UP)
    fee_eur = (match.fee_amount * bank_rate).quantize(CENT, rounding=ROUND_HALF_UP)
    tolerance_eur = (abs(match.tolerance_amount) * invoice_rate).quantize(CENT, rounding=ROUND_HALF_UP)
    receivable_eur = (match.invoice_amount * invoice_rate).quantize(CENT, rounding=ROUND_HALF_UP)
    difference = receivable_eur - bank_eur - fee_eur - tolerance_eur
    lines = [
        {"account": "1000", "debit": bank_eur, "customer": receipt.customer},
        {"account": "1100", "credit": receivable_eur, "customer": receipt.customer},
    ]
    if fee_eur:
        lines.append({"account": "6100", "debit": fee_eur, "customer": receipt.customer})
    if tolerance_eur:
        lines.append({"account": "6200", "debit": tolerance_eur, "customer": receipt.customer})
    if difference > 0:
        lines.append({"account": "7100", "debit": difference, "customer": receipt.customer})
    elif difference < 0:
        lines.append({"account": "7100", "credit": -difference, "customer": receipt.customer})
    return post_journal(
        number=f"JE-RCPT-{receipt.number}", entry_date=receipt.payment_date,
        description=f"银行对账回款 {receipt.number}", source_type="PaymentReceipt", source_id=receipt.pk,
        currency="EUR", rate=1, actor=actor, lines=lines,
    )


def post_payment_refund(refund, actor):
    rate = resolve_rate(refund.currency, refund.refund_date, refund.exchange_rate_to_eur)
    refund.exchange_rate_to_eur = rate
    refund.save(update_fields=["exchange_rate_to_eur", "updated_at"])
    return post_journal(
        number=f"JE-RFND-{refund.number}", entry_date=refund.refund_date,
        description=f"客户退款 {refund.number}", source_type="PaymentRefund", source_id=refund.pk,
        currency=refund.currency, rate=rate, actor=actor,
        lines=[
            {"account": "1100", "debit": refund.amount, "customer": refund.customer},
            {"account": "1000", "credit": refund.amount, "customer": refund.customer},
        ],
    )


@transaction.atomic
def reverse_payment_refund(refund, actor, reason):
    original = JournalEntry.objects.filter(
        source_type="PaymentRefund", source_id=str(refund.pk), status=JournalEntry.Status.POSTED
    ).first()
    if not original:
        raise ValueError("退款尚未生成已过账会计凭证。")
    reversal = post_journal(
        number=f"REV-{original.number}", entry_date=timezone.localdate(),
        description=f"冲销客户退款 {refund.number}: {reason}",
        source_type="PaymentRefundReversal", source_id=refund.pk,
        currency=refund.currency, rate=original.exchange_rate_to_eur, actor=actor,
        lines=[
            {"account": "1000", "debit": refund.amount, "customer": refund.customer},
            {"account": "1100", "credit": refund.amount, "customer": refund.customer},
        ],
    )
    original.status = JournalEntry.Status.REVERSED
    original.reversal_reason = reason
    original.save(update_fields=["status", "reversal_reason", "updated_at"])
    reversal.reversal_of = original
    reversal.save(update_fields=["reversal_of", "updated_at"])
    return reversal


def post_credit_note(credit_note, actor):
    rate = resolve_rate(credit_note.currency, credit_note.issue_date, credit_note.exchange_rate_to_eur)
    credit_note.exchange_rate_to_eur = rate
    credit_note.save(update_fields=["exchange_rate_to_eur", "updated_at"])
    return post_journal(
        number=f"JE-CN-{credit_note.number}", entry_date=credit_note.issue_date,
        description=f"贷项通知单 {credit_note.number}", source_type="CreditNote", source_id=credit_note.pk,
        currency=credit_note.currency, rate=rate, actor=actor,
        lines=[
            {"account": "4010", "debit": credit_note.subtotal, "customer": credit_note.customer},
            {"account": "2100", "debit": credit_note.vat_total, "customer": credit_note.customer},
            {"account": "1100", "credit": credit_note.total, "customer": credit_note.customer},
        ],
    )


def post_inventory_scrap(disposition, actor):
    product = disposition.return_line.product
    unit_cost = product.average_purchase_price or product.purchase_price
    amount = (Decimal(str(unit_cost or 0)) * disposition.quantity).quantize(CENT, rounding=ROUND_HALF_UP)
    if amount <= 0:
        raise ValueError(f"商品 {product.sku} 缺少有效库存单位成本，不能过账报废损失。")
    return post_journal(
        number=f"JE-SCRAP-{disposition.sales_return.number}-{disposition.pk}",
        entry_date=timezone.localdate(),
        description=f"销售退货报废 {disposition.sales_return.number} {product.sku}",
        source_type="SalesReturnDisposition", source_id=disposition.pk,
        currency="EUR", rate=1, actor=actor,
        lines=[
            {"account": "6500", "debit": amount},
            {"account": "1400", "credit": amount},
        ],
    )


def post_supplier_invoice(invoice, actor):
    return post_journal(
        number=f"JE-AP-{invoice.number}", entry_date=invoice.invoice_date,
        description=f"供应商发票 {invoice.number}", source_type="SupplierInvoice", source_id=invoice.pk,
        currency=invoice.currency, rate=invoice.exchange_rate_to_eur, actor=actor,
        lines=[
            {"account": "5000", "debit": invoice.net_amount, "supplier": invoice.supplier},
            {"account": "1200", "debit": invoice.vat_amount, "supplier": invoice.supplier},
            {"account": "2000", "credit": invoice.total_amount, "supplier": invoice.supplier},
        ],
    )


def post_supplier_payment(payment, actor):
    rate = resolve_rate(payment.currency, payment.payment_date, 1)
    return post_journal(
        number=f"JE-PAY-{payment.number}", entry_date=payment.payment_date,
        description=f"供应商付款 {payment.number}", source_type="SupplierPayment", source_id=payment.pk,
        currency=payment.currency, rate=rate, actor=actor,
        lines=[
            {"account": "2000", "debit": payment.amount, "supplier": payment.supplier},
            {"account": "1000", "credit": payment.amount, "supplier": payment.supplier},
        ],
    )


def post_asset_acquisition(asset, actor):
    credit_account = "2000" if asset.supplier_invoice_id else "1000"
    return post_journal(
        number=f"JE-FA-ACQ-{asset.code}", entry_date=asset.acquisition_date,
        description=f"固定资产购置 {asset.code} {asset.name}", source_type="FixedAssetAcquisition",
        source_id=asset.pk, currency="EUR", rate=1, actor=actor,
        lines=[
            {"account": "1300", "debit": asset.original_value, "supplier": asset.supplier},
            {"account": credit_account, "credit": asset.original_value, "supplier": asset.supplier},
        ],
    )


def post_asset_depreciation(row, actor):
    return post_journal(
        number=f"JE-FA-DEP-{row.asset.code}-{row.period_date:%Y%m%d}", entry_date=row.period_date,
        description=f"固定资产折旧 {row.asset.code}", source_type="FixedAssetDepreciation",
        source_id=row.pk, currency="EUR", rate=1, actor=actor,
        lines=[
            {"account": "6300", "debit": row.amount},
            {"account": "1310", "credit": row.amount},
        ],
    )


def post_asset_impairment(event, actor):
    return post_journal(
        number=f"JE-FA-IMP-{event.asset.code}-{event.pk}", entry_date=event.event_date,
        description=f"固定资产减值 {event.asset.code}", source_type="FixedAssetImpairment",
        source_id=event.pk, currency="EUR", rate=1, actor=actor,
        lines=[
            {"account": "6400", "debit": event.amount},
            {"account": "1310", "credit": event.amount},
        ],
    )


def post_asset_disposal(asset, actor):
    lines = [
        {"account": "1000", "debit": asset.disposal_proceeds},
        {"account": "1310", "debit": asset.accumulated_depreciation + asset.accumulated_impairment},
        {"account": "1300", "credit": asset.original_value},
        {"account": "1000", "credit": asset.disposal_cost},
    ]
    gain_loss = asset.disposal_gain_loss
    if gain_loss > 0:
        lines.append({"account": "7200", "credit": gain_loss})
    elif gain_loss < 0:
        lines.append({"account": "6400", "debit": -gain_loss})
    return post_journal(
        number=f"JE-FA-DISP-{asset.code}", entry_date=asset.disposal_date,
        description=f"固定资产处置 {asset.code}", source_type="FixedAssetDisposal",
        source_id=asset.pk, currency="EUR", rate=1, actor=actor, lines=lines,
    )


def post_asset_value_adjustment(event, actor):
    amount = event.amount
    if amount == 0:
        raise ValueError("价值调整金额不能为零。")
    lines = (
        [{"account": "1300", "debit": amount}, {"account": "3100", "credit": amount}]
        if amount > 0
        else [{"account": "3100", "debit": -amount}, {"account": "1300", "credit": -amount}]
    )
    return post_journal(
        number=f"JE-FA-ADJ-{event.asset.code}-{event.pk}", entry_date=event.event_date,
        description=f"固定资产价值调整 {event.asset.code}", source_type="FixedAssetValueAdjustment",
        source_id=event.pk, currency="EUR", rate=1, actor=actor, lines=lines,
    )


def post_asset_partial_disposal(event, actor):
    data = event.metadata
    original = Decimal(str(data["original_value_portion"]))
    accumulated = Decimal(str(data["accumulated_depreciation_portion"]))
    impairment = Decimal(str(data["accumulated_impairment_portion"]))
    proceeds = Decimal(str(data.get("proceeds", 0)))
    cost = Decimal(str(data.get("cost", 0)))
    carrying = original - accumulated - impairment
    gain_loss = proceeds - cost - carrying
    lines = [
        {"account": "1000", "debit": proceeds},
        {"account": "1310", "debit": accumulated + impairment},
        {"account": "1300", "credit": original},
        {"account": "1000", "credit": cost},
    ]
    if gain_loss > 0:
        lines.append({"account": "7200", "credit": gain_loss})
    elif gain_loss < 0:
        lines.append({"account": "6400", "debit": -gain_loss})
    return post_journal(
        number=f"JE-FA-PDISP-{event.asset.code}-{event.pk}", entry_date=event.event_date,
        description=f"固定资产部分报废 {event.asset.code}", source_type="FixedAssetPartialDisposal",
        source_id=event.pk, currency="EUR", rate=1, actor=actor, lines=lines,
    )


@transaction.atomic
def reverse_source_journal(source_type, source_id, actor, reason):
    original = JournalEntry.objects.filter(
        source_type=source_type, source_id=str(source_id), status=JournalEntry.Status.POSTED
    ).prefetch_related("lines__account").first()
    if not original:
        raise ValueError("未找到可冲销的已过账凭证。")
    if not reason.strip():
        raise ValueError("冲销原因不能为空。")
    reversal = JournalEntry.objects.create(
        number=f"REV-{original.number}", entry_date=timezone.localdate(),
        description=f"冲销 {original.description}", currency=original.currency,
        exchange_rate_to_eur=original.exchange_rate_to_eur, status=JournalEntry.Status.POSTED,
        source_type=f"{source_type}Reversal", source_id=str(source_id), created_by=actor,
        posted_by=actor, posted_at=timezone.now(), reversal_of=original, reversal_reason=reason.strip(),
    )
    JournalLine.objects.bulk_create([
        JournalLine(
            entry=reversal, account=line.account, description=line.description,
            debit=line.credit, credit=line.debit, customer=line.customer, supplier=line.supplier,
        ) for line in original.lines.all()
    ])
    original.status = JournalEntry.Status.REVERSED
    original.reversal_reason = reason.strip()
    original.save(update_fields=["status", "reversal_reason", "updated_at"])
    return reversal
