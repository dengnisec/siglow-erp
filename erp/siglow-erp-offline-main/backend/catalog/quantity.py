from decimal import Decimal, InvalidOperation

from .models import UnitOfMeasure


FRACTIONAL_UOM_CODES = {
    "G", "GRAM", "GRAMS", "KG", "KGS", "KILOGRAM", "KILOGRAMS",
    "L", "LTR", "LITRE", "LITRES", "LITER", "LITERS", "ML",
    "M", "METER", "METERS", "METRE", "METRES", "CM", "MM",
    "M2", "M²", "SQM", "M3", "M³", "CBM",
}


def product_allows_fractional_quantity(product) -> bool:
    """Return whether stock/document quantities for a product may be fractional.

    Product quantities are stored in ``base_uom``.  Weight/length/volume units
    are fractional; piece, pack, case, pallet and unknown units are discrete by
    default.  The conservative default prevents accidental half-piece stock.
    """
    if product is None:
        return False

    base_code = str(getattr(product, "base_uom", "") or "").strip().upper()
    if base_code in FRACTIONAL_UOM_CODES:
        return True

    sales_uom = getattr(product, "sales_uom", None)
    if not base_code and sales_uom is not None:
        sales_code = str(getattr(sales_uom, "code", "") or "").strip().upper()
        if sales_code in FRACTIONAL_UOM_CODES:
            return True
        return getattr(sales_uom, "kind", "") == UnitOfMeasure.Kind.WEIGHT

    return False


def validate_product_quantity(product, value, *, field_name="quantity"):
    """Return a DRF-compatible field error mapping, or ``None`` when valid."""
    if value is None or product_allows_fractional_quantity(product):
        return None
    try:
        decimal_value = Decimal(value)
    except (InvalidOperation, TypeError, ValueError):
        return None
    if decimal_value != decimal_value.to_integral_value():
        code = str(getattr(product, "base_uom", "") or "PCS").upper()
        return {
            field_name: (
                f"{code} 为离散计量单位，数量必须是整数；"
                "只有 KG、L、M 等重量、体积或长度单位允许小数。"
            )
        }
    return None
