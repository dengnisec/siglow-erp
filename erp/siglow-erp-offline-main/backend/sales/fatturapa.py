from __future__ import annotations

import hashlib
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from xml.etree import ElementTree as ET

from django.core.exceptions import ValidationError
from django.db import transaction

from catalog.models import CustomerAddress
from integrations.models import ConnectorConfig

from .models import FiscalXmlArchive


NS = "http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2"
ET.register_namespace("p", NS)


def _q(value, places="0.01"):
    return Decimal(value).quantize(Decimal(places), rounding=ROUND_HALF_UP)


def _text(parent, name, value):
    node = ET.SubElement(parent, name)
    node.text = str(value)
    return node


def _required(data, keys, prefix):
    missing = [key for key in keys if not str(data.get(key, "")).strip()]
    if missing:
        raise ValidationError({prefix: [f"缺少字段：{', '.join(missing)}"]})


def _issuer_settings():
    try:
        config = ConnectorConfig.objects.get(connector="sdi")
    except ConnectorConfig.DoesNotExist as exc:
        raise ValidationError({"sdi": ["尚未建立 SDI 连接配置。"]}) from exc
    issuer = (config.settings or {}).get("issuer") or {}
    _required(
        issuer,
        ["country_code", "vat_number", "name", "tax_regime", "address", "postal_code", "city", "country"],
        "issuer",
    )
    return config, issuer


def _customer_data(customer):
    if not (customer.vat_number or customer.fiscal_code):
        raise ValidationError({"customer": ["客户 VAT 税号或税务代码至少填写一项。"]})
    if not (customer.recipient_code or customer.pec):
        raise ValidationError({"customer": ["客户 SDI 接收代码或 PEC 邮箱至少填写一项。"]})
    address = customer.addresses.filter(
        address_type=CustomerAddress.AddressType.BILLING, active=True, is_default=True
    ).first() or customer.addresses.filter(
        address_type=CustomerAddress.AddressType.BILLING, active=True
    ).first()
    if not address:
        raise ValidationError({"customer": ["客户缺少启用的开票地址。"]})
    missing = [field for field in ["address_line", "postal_code", "city", "country"] if not getattr(address, field)]
    if missing:
        raise ValidationError({"customer_address": [f"开票地址缺少字段：{', '.join(missing)}"]})
    return address


def _add_party(parent, tag, party, address, is_issuer=False):
    node = ET.SubElement(parent, tag)
    identity = ET.SubElement(node, "DatiAnagrafici")
    vat = ET.SubElement(identity, "IdFiscaleIVA")
    _text(vat, "IdPaese", party["country_code"] if is_issuer else address.country)
    _text(vat, "IdCodice", party["vat_number"] if is_issuer else party.vat_number)
    fiscal_code = party.get("fiscal_code") if is_issuer else party.fiscal_code
    if fiscal_code:
        _text(identity, "CodiceFiscale", fiscal_code)
    details = ET.SubElement(identity, "Anagrafica")
    _text(details, "Denominazione", party["name"] if is_issuer else party.name)
    if is_issuer:
        _text(identity, "RegimeFiscale", party["tax_regime"])
    location = ET.SubElement(node, "Sede")
    _text(location, "Indirizzo", party["address"] if is_issuer else address.address_line)
    _text(location, "CAP", party["postal_code"] if is_issuer else address.postal_code)
    _text(location, "Comune", party["city"] if is_issuer else address.city)
    province = party.get("province", "") if is_issuer else address.province
    if province:
        _text(location, "Provincia", province[:2].upper())
    _text(location, "Nazione", party["country"] if is_issuer else address.country)


def _build_xml(document, document_type):
    config, issuer = _issuer_settings()
    customer_address = _customer_data(document.customer)
    lines = list(document.lines.all())
    if not lines:
        raise ValidationError({"lines": ["正式税务单据至少需要一条明细。"]})
    if document.currency != "EUR":
        raise ValidationError({"currency": ["当前 FatturaPA 生成器仅允许 EUR；外币单据须先形成 EUR 税务金额快照。"]})

    root = ET.Element(f"{{{NS}}}FatturaElettronica", {"versione": "FPR12"})
    header = ET.SubElement(root, "FatturaElettronicaHeader")
    transmission = ET.SubElement(header, "DatiTrasmissione")
    transmitter = ET.SubElement(transmission, "IdTrasmittente")
    _text(transmitter, "IdPaese", issuer["country_code"])
    _text(transmitter, "IdCodice", issuer["vat_number"])
    progressive = f"{document.pk:05d}{'C' if document_type == 'credit_note' else 'I'}"[-10:]
    _text(transmission, "ProgressivoInvio", progressive)
    _text(transmission, "FormatoTrasmissione", "FPR12")
    _text(transmission, "CodiceDestinatario", document.customer.recipient_code or "0000000")
    if document.customer.pec:
        _text(transmission, "PECDestinatario", document.customer.pec)
    _add_party(header, "CedentePrestatore", issuer, issuer, True)
    _add_party(header, "CessionarioCommittente", document.customer, customer_address)

    body = ET.SubElement(root, "FatturaElettronicaBody")
    general = ET.SubElement(body, "DatiGenerali")
    doc_data = ET.SubElement(general, "DatiGeneraliDocumento")
    _text(
        doc_data,
        "TipoDocumento",
        "TD04" if document_type == "credit_note" else document.sdi_document_type,
    )
    _text(doc_data, "Divisa", document.currency)
    issue_date = document.issue_date if document_type == "credit_note" else document.invoice_date
    _text(doc_data, "Data", issue_date.isoformat())
    _text(doc_data, "Numero", document.number)
    _text(doc_data, "ImportoTotaleDocumento", f"{_q(document.total):.2f}")
    if document_type == "credit_note":
        reference = ET.SubElement(general, "DatiFattureCollegate")
        _text(reference, "IdDocumento", document.invoice.number)
        _text(reference, "Data", document.invoice.invoice_date.isoformat())

    goods = ET.SubElement(body, "DatiBeniServizi")
    vat_totals = defaultdict(lambda: [Decimal("0"), Decimal("0")])
    for index, line in enumerate(lines, 1):
        detail = ET.SubElement(goods, "DettaglioLinee")
        _text(detail, "NumeroLinea", index)
        _text(detail, "Descrizione", line.description)
        _text(detail, "Quantita", f"{_q(line.quantity, '0.001'):.3f}")
        _text(detail, "PrezzoUnitario", f"{_q(line.unit_price, '0.0001'):.4f}")
        if line.discount_percent:
            discount = ET.SubElement(detail, "ScontoMaggiorazione")
            _text(discount, "Tipo", "SC")
            _text(discount, "Percentuale", f"{_q(line.discount_percent):.2f}")
        _text(detail, "PrezzoTotale", f"{_q(line.net_total):.2f}")
        _text(detail, "AliquotaIVA", f"{_q(line.vat_rate):.2f}")
        vat_totals[_q(line.vat_rate)][0] += _q(line.net_total)
        vat_totals[_q(line.vat_rate)][1] += _q(line.vat_amount)
    for rate, (taxable, tax) in sorted(vat_totals.items()):
        summary = ET.SubElement(goods, "DatiRiepilogo")
        _text(summary, "AliquotaIVA", f"{rate:.2f}")
        _text(summary, "ImponibileImporto", f"{_q(taxable):.2f}")
        _text(summary, "Imposta", f"{_q(tax):.2f}")

    payment = ET.SubElement(body, "DatiPagamento")
    _text(payment, "CondizioniPagamento", "TP02")
    payment_detail = ET.SubElement(payment, "DettaglioPagamento")
    _text(payment_detail, "ModalitaPagamento", "MP05")
    due_date = getattr(document, "due_date", None)
    if due_date:
        _text(payment_detail, "DataScadenzaPagamento", due_date.isoformat())
    _text(payment_detail, "ImportoPagamento", f"{_q(document.total):.2f}")

    content = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    return content, config, issuer


@transaction.atomic
def archive_fatturapa_xml(document, user=None):
    document_type = "credit_note" if document.__class__.__name__ == "CreditNote" else "invoice"
    content, config, issuer = _build_xml(document, document_type)
    relation = {"credit_note": document} if document_type == "credit_note" else {"invoice": document}
    version = (FiscalXmlArchive.objects.filter(**relation).order_by("-version").values_list("version", flat=True).first() or 0) + 1
    prefix = "IT" + issuer["vat_number"]
    filename = f"{prefix}_{document.pk:05d}_{'CN' if document_type == 'credit_note' else 'INV'}_V{version}.xml"
    return FiscalXmlArchive.objects.create(
        **relation,
        document_type=document_type,
        version=version,
        filename=filename,
        content=content,
        sha256=hashlib.sha256(content).hexdigest(),
        snapshot={
            "document_number": document.number,
            "customer_id": document.customer_id,
            "total": str(_q(document.total)),
            "currency": document.currency,
            "connector_config_id": config.pk,
        },
        generated_by=user,
    )
