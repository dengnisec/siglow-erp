from dataclasses import asdict, dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from django.db.models import Q

from catalog.models import Customer, PriceListItem, Product

from .models import CommissionPolicy, Promotion, PromotionItem


MONEY_QUANT = Decimal("0.0001")


@dataclass(frozen=True)
class ResolvedPrice:
    unit_price: Decimal
    price_source: str
    price_list: str | None
    maximum_discount_percent: Decimal
    promotion_id: int | None
    promotion_code: str | None
    commission_rate: Decimal
    overlap_count: int
    trace: dict

    def as_response(self):
        data = asdict(self)
        for key in ("unit_price", "maximum_discount_percent", "commission_rate"):
            data[key] = str(data[key])
        return data


def _promotion_candidate(promotion, item, product, fallback_commission_rate):
    base_price = Decimal(product.retail_price or 0)
    discount = item.discount_percent if item and item.discount_percent is not None else promotion.default_discount_percent
    if item and item.promotional_price is not None:
        unit_price = item.promotional_price
        mode = "fixed_price"
    else:
        unit_price = base_price * (Decimal("1") - Decimal(discount or 0) / Decimal("100"))
        mode = "discount"
    selected_policy = item.commission_policy if item and item.commission_policy_id else promotion.commission_policy
    legacy_source = None
    if selected_policy is not None:
        commission_rate = selected_policy.commission_rate
    elif item and item.commission_rate not in (None, Decimal("0")):
        # Historical rows and fixtures created before the policy migration keep
        # their signed snapshot. New API writes zero these legacy fields and
        # select a versioned policy instead.
        commission_rate = item.commission_rate
        legacy_source = "promotion_item_legacy_snapshot"
    elif promotion.commission_rate not in (None, Decimal("0")):
        commission_rate = promotion.commission_rate
        legacy_source = "promotion_legacy_snapshot"
    else:
        commission_rate = fallback_commission_rate
    return {
        "unit_price": Decimal(unit_price).quantize(MONEY_QUANT, rounding=ROUND_HALF_UP),
        "promotion": promotion,
        "item": item,
        "commission_rate": Decimal(commission_rate or 0),
        "commission_policy": selected_policy,
        "commission_legacy_source": legacy_source,
        "specificity": 2 if item else 1,
        "mode": mode,
        "discount_percent": Decimal(discount or 0),
    }


def resolve_sales_price(*, product: Product, customer: Customer | None, quantity=Decimal("1"), on_date: date | None = None):
    """Resolve one auditable price and commission snapshot.

    Eligible candidates are the product sales price, the customer's valid price-list
    tier, and active promotions. The lowest customer price wins. Promotion ties are
    deterministic: product-specific item, priority, latest start date, then id.
    """
    on_date = on_date or date.today()
    quantity = Decimal(str(quantity or 1))
    base_price = Decimal(product.retail_price or 0).quantize(MONEY_QUANT)
    policy_candidates = CommissionPolicy.objects.filter(
        active=True, effective_from__lte=on_date,
    ).filter(
        Q(effective_until__isnull=True) | Q(effective_until__gte=on_date),
        Q(customer__isnull=True) | Q(customer=customer),
        Q(category__isnull=True) | Q(category=product.category),
        Q(product__isnull=True) | Q(product=product),
    )
    policy = max(
        policy_candidates,
        key=lambda row: (
            int(bool(row.product_id)) * 4 + int(bool(row.customer_id)) * 2 + int(bool(row.category_id)),
            row.priority, row.effective_from, row.version, row.id,
        ),
        default=None,
    )
    base_commission_rate = Decimal(policy.commission_rate if policy else product.commission_rate or 0)
    candidates = [
        {
            "unit_price": base_price,
            "source": "sales_price",
            "price_list": None,
            "maximum_discount_percent": Decimal("0"),
            "promotion": None,
            "commission_rate": base_commission_rate,
            "rank": (0, 0, date.min, 0),
        }
    ]

    price_list = None
    price_list_source = None
    if customer:
        if customer.default_price_list_id:
            price_list = customer.default_price_list
            price_list_source = "customer"
        elif customer.category_id and customer.category.default_price_list_id:
            price_list = customer.category.default_price_list
            price_list_source = "customer_category"
    if price_list and price_list.active and (not price_list.valid_from or price_list.valid_from <= on_date) and (
        not price_list.valid_until or price_list.valid_until >= on_date
    ):
        price_item = PriceListItem.objects.filter(
            price_list=price_list, product=product, minimum_quantity__lte=quantity
        ).order_by("-minimum_quantity", "-id").first()
        if price_item:
            candidates.append(
                {
                    "unit_price": Decimal(price_item.unit_price).quantize(MONEY_QUANT),
                    "source": "price_list",
                    "price_list": price_list.code,
                    "maximum_discount_percent": Decimal(price_item.maximum_discount_percent or 0),
                    "promotion": None,
                    "commission_rate": base_commission_rate,
                    "rank": (0, 0, date.min, 0),
                }
            )

    promotion_candidates = []
    if product.discount_type_code not in (None, 0):
        promotions = Promotion.objects.filter(
            status=Promotion.Status.ACTIVE, start_date__lte=on_date, end_date__gte=on_date
        ).filter(Q(category__isnull=True) | Q(category=product.category)).select_related("commission_policy").prefetch_related("items__commission_policy")
        for promotion in promotions:
            item = next((entry for entry in promotion.items.all() if entry.product_id == product.id), None)
            if item or promotion.category_id in (None, product.category_id):
                candidate = _promotion_candidate(promotion, item, product, base_commission_rate)
                candidate.update(
                    {
                        "source": "promotion",
                        "price_list": None,
                        "maximum_discount_percent": Decimal("0"),
                        "rank": (candidate["specificity"], promotion.priority, promotion.start_date, promotion.id),
                    }
                )
                promotion_candidates.append(candidate)
        if promotion_candidates:
            best_promotion = min(promotion_candidates, key=lambda entry: entry["unit_price"])
            same_price = [entry for entry in promotion_candidates if entry["unit_price"] == best_promotion["unit_price"]]
            best_promotion = max(same_price, key=lambda entry: entry["rank"])
            candidates.append(best_promotion)

    lowest_price = min(entry["unit_price"] for entry in candidates)
    lowest = [entry for entry in candidates if entry["unit_price"] == lowest_price]
    # At an equal price prefer an explicit customer tier, then the most specific promotion.
    winner = max(lowest, key=lambda entry: (entry["source"] == "price_list", entry.get("rank", (0, 0, date.min, 0))))
    promotion = winner.get("promotion")
    legacy_commission_source = winner.get("commission_legacy_source")
    applied_policy = winner.get("commission_policy") or (None if legacy_commission_source else policy)
    trace = {
        "on_date": on_date.isoformat(),
        "quantity": str(quantity),
        "base_price": str(base_price),
        "selected_source": winner["source"],
        "selected_price": str(winner["unit_price"]),
        "price_list": winner.get("price_list"),
        "price_list_source": price_list_source if winner["source"] == "price_list" else None,
        "promotion": promotion.code if promotion else None,
        "eligible_promotions": [entry["promotion"].code for entry in promotion_candidates],
        "commission_policy": f"{applied_policy.code}/V{applied_policy.version}" if applied_policy else None,
        "commission_policy_id": applied_policy.id if applied_policy else None,
        "commission_source": legacy_commission_source or ("versioned_policy" if applied_policy else "product_default"),
    }
    return ResolvedPrice(
        unit_price=winner["unit_price"],
        price_source=winner["source"],
        price_list=winner.get("price_list"),
        maximum_discount_percent=winner.get("maximum_discount_percent", Decimal("0")),
        promotion_id=promotion.id if promotion else None,
        promotion_code=promotion.code if promotion else None,
        commission_rate=winner.get("commission_rate", base_commission_rate),
        overlap_count=len(promotion_candidates),
        trace=trace,
    )
