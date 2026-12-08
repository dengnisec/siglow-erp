from calendar import monthrange
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from .models import FixedAssetDepreciation


def generate_asset_depreciation(asset, through_date: date) -> list[int]:
    """Idempotently create draft monthly depreciation rows through a date."""
    start = asset.depreciation_start_date or asset.acquisition_date
    monthly = asset.monthly_depreciation.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if monthly <= 0:
        return []
    created = []
    current = date(start.year, start.month, monthrange(start.year, start.month)[1])
    for _ in range(asset.useful_life_months):
        if current > through_date or current > (asset.disposal_date or date.max):
            break
        row, was_created = FixedAssetDepreciation.objects.get_or_create(
            asset=asset, period_date=current, defaults={"amount": monthly}
        )
        if was_created:
            created.append(row.pk)
        year = current.year + (1 if current.month == 12 else 0)
        month = 1 if current.month == 12 else current.month + 1
        current = date(year, month, monthrange(year, month)[1])
    return created
