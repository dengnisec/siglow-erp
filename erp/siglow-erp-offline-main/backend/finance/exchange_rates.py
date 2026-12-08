from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from urllib.request import Request, urlopen
from xml.etree import ElementTree

from django.db import transaction
from django.utils import timezone

from config.offline_policy import OfflineNetworkBlocked, require_external_network
from .models import ExchangeRate


ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
SIX_PLACES = Decimal("0.000001")


class ExchangeRateSyncError(RuntimeError):
    pass


@dataclass(frozen=True)
class EcbDailyRates:
    rate_date: date
    eur_quotes: dict[str, Decimal]


def parse_ecb_daily_xml(payload: bytes) -> EcbDailyRates:
    try:
        root = ElementTree.fromstring(payload)
        date_node = next(node for node in root.iter() if node.attrib.get("time"))
        rate_date = date.fromisoformat(date_node.attrib["time"])
        quotes = {
            node.attrib["currency"].upper(): Decimal(node.attrib["rate"])
            for node in date_node
            if node.attrib.get("currency") and node.attrib.get("rate")
        }
    except (ElementTree.ParseError, KeyError, StopIteration, ValueError) as exc:
        raise ExchangeRateSyncError("ECB 汇率响应格式无效。") from exc
    if not quotes:
        raise ExchangeRateSyncError("ECB 汇率响应未包含任何币种。")
    return EcbDailyRates(rate_date=rate_date, eur_quotes=quotes)


def fetch_ecb_daily_rates(timeout: int = 15) -> EcbDailyRates:
    try:
        require_external_network()
    except OfflineNetworkBlocked as exc:
        raise ExchangeRateSyncError(str(exc)) from exc
    request = Request(ECB_DAILY_URL, headers={"User-Agent": "SIGLOW-ERP/1.0"})
    try:
        with urlopen(request, timeout=timeout) as response:
            payload = response.read()
    except OSError as exc:
        raise ExchangeRateSyncError(f"无法获取 ECB 每日参考汇率：{exc}") from exc
    return parse_ecb_daily_xml(payload)


@transaction.atomic
def sync_ecb_reference_rates(currencies=("USD", "CNY")) -> list[ExchangeRate]:
    daily = fetch_ecb_daily_rates()
    now = timezone.now()
    rows = []
    for currency in currencies:
        code = currency.upper()
        eur_quote = daily.eur_quotes.get(code)
        if not eur_quote or eur_quote <= 0:
            raise ExchangeRateSyncError(f"ECB 响应缺少 {code} 参考汇率。")
        rate_to_eur = (Decimal("1") / eur_quote).quantize(SIX_PLACES, rounding=ROUND_HALF_UP)
        existing = ExchangeRate.objects.select_for_update().filter(
            rate_date=daily.rate_date, source_currency=code, target_currency="EUR"
        ).first()
        defaults = {
            "rate": rate_to_eur,
            "source": "ECB",
            "source_url": ECB_DAILY_URL,
            "retrieved_at": now,
            "status": ExchangeRate.Status.REFERENCE,
            "approved_by": None,
            "approved_at": None,
            "notes": "ECB euro foreign exchange reference rate; 1 source currency converted to EUR.",
        }
        if existing and existing.status == ExchangeRate.Status.APPROVED:
            rows.append(existing)
            continue
        row, _ = ExchangeRate.objects.update_or_create(
            rate_date=daily.rate_date,
            source_currency=code,
            target_currency="EUR",
            defaults=defaults,
        )
        rows.append(row)
    return rows


def latest_rate_snapshot(currencies=("USD", "CNY")) -> list[dict]:
    result = []
    for currency in currencies:
        row = ExchangeRate.objects.filter(
            source_currency=currency.upper(), target_currency="EUR"
        ).order_by("-rate_date", "-id").first()
        if not row:
            continue
        result.append({
            "id": row.id,
            "rate_date": row.rate_date,
            "source_currency": row.source_currency,
            "target_currency": row.target_currency,
            "rate_to_eur": row.rate,
            "eur_to_currency": (Decimal("1") / row.rate).quantize(SIX_PLACES, rounding=ROUND_HALF_UP),
            "source": row.source,
            "status": row.status,
            "retrieved_at": row.retrieved_at,
        })
    return result
