from django.conf import settings
from django.db import models
from core.models import TimeStampedModel


class ProductCategory(TimeStampedModel):
    """可维护的多级商品分类树，最多允许六级。"""

    code = models.CharField(max_length=80, unique=True)
    name_zh = models.CharField(max_length=160)
    name_it = models.CharField(max_length=160, blank=True)
    name_en = models.CharField(max_length=160, blank=True)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.PROTECT, related_name="children"
    )
    level = models.PositiveSmallIntegerField(default=1, editable=False)
    sort_order = models.PositiveIntegerField(default=0)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["level", "sort_order", "code"]

    def clean(self):
        from django.core.exceptions import ValidationError

        level = 1
        node = self.parent
        visited = {self.pk} if self.pk else set()
        while node:
            if node.pk in visited:
                raise ValidationError({"parent": "商品分类不能形成循环。"})
            visited.add(node.pk)
            level += 1
            if level > 6:
                raise ValidationError({"parent": "商品分类最多支持六级。"})
            node = node.parent
        self.level = level

    def save(self, *args, **kwargs):
        self.full_clean()
        return super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name_zh}"


class TaxRate(TimeStampedModel):
    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=100)
    rate = models.DecimalField(max_digits=5, decimal_places=2)
    surcharge_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    is_exempt = models.BooleanField(default=False)
    exemption_code = models.CharField(max_length=30, blank=True)
    description = models.CharField(max_length=255, blank=True)
    system = models.BooleanField(default=False)
    sort_order = models.PositiveIntegerField(default=0)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["sort_order", "rate", "code"]

    def __str__(self):
        return f"{self.code} - {self.rate}%"


class UnitOfMeasure(TimeStampedModel):
    class Kind(models.TextChoices):
        PIECE = "piece", "个"
        INNER_PACK = "inner_pack", "中包"
        CASE = "case", "外箱"
        WEIGHT = "weight", "重量"
        OTHER = "other", "其他"

    code = models.CharField(max_length=20, unique=True)
    name_zh = models.CharField(max_length=80)
    name_it = models.CharField(max_length=80, blank=True)
    kind = models.CharField(max_length=20, choices=Kind.choices, default=Kind.PIECE)
    base_multiplier = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["kind", "code"]

    def __str__(self):
        return f"{self.code} - {self.name_zh}"


class Product(TimeStampedModel):
    sku = models.CharField(max_length=80, unique=True)
    ean = models.CharField(max_length=32, blank=True, db_index=True)
    name_zh = models.CharField(max_length=255)
    name_it = models.CharField(max_length=255, blank=True)
    name_en = models.CharField(max_length=255, blank=True)
    base_uom = models.CharField(max_length=20, default="PCS")
    units_per_case = models.PositiveIntegerField(default=1)
    purchase_price = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    fob_price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    average_purchase_price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    last_purchase_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    last_purchase_date = models.DateTimeField(null=True, blank=True)
    damaged_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    stock_source_updated_at = models.DateTimeField(null=True, blank=True)
    purchase_discount = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    no_stock = models.BooleanField(default=False)
    wholesale_price = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    retail_price = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    sell_price_3 = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    sell_price_4 = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    sell_price_5 = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=22)
    tax_rate_master = models.ForeignKey("TaxRate", null=True, blank=True, on_delete=models.PROTECT, related_name="products")
    sales_uom = models.ForeignKey("UnitOfMeasure", null=True, blank=True, on_delete=models.PROTECT, related_name="products")
    category = models.ForeignKey(
        ProductCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="products"
    )
    category_code = models.CharField(max_length=80, blank=True)
    category_name = models.CharField(max_length=255, blank=True)
    position_code = models.CharField(max_length=80, blank=True)
    supplier = models.ForeignKey(
        "Supplier", null=True, blank=True, on_delete=models.PROTECT, related_name="products"
    )
    source_system = models.CharField(max_length=20, default="manual", db_index=True)
    source_id = models.CharField(max_length=80, blank=True)
    source_reference = models.CharField(max_length=80, blank=True)
    attach_barcodes = models.TextField(blank=True)
    remark = models.TextField(blank=True)
    discount_type_code = models.IntegerField(null=True, blank=True)
    tax_type_name = models.CharField(max_length=80, blank=True)
    sales_unit_code = models.IntegerField(null=True, blank=True)
    package_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    weight_kg = models.DecimalField(max_digits=12, decimal_places=4, null=True, blank=True)
    gross_weight_kg = models.DecimalField(max_digits=12, decimal_places=4, null=True, blank=True)
    net_weight_kg = models.DecimalField(max_digits=12, decimal_places=4, null=True, blank=True)
    length_cm = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    width_cm = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    height_cm = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    volume_cbm = models.DecimalField(max_digits=14, decimal_places=6, null=True, blank=True)
    image_thumbnail_name = models.CharField(max_length=255, blank=True)
    image_main_name = models.CharField(max_length=255, blank=True)
    uploaded_image = models.FileField(upload_to="products/%Y/%m/", blank=True)
    source_created_at = models.DateTimeField(null=True, blank=True)
    source_updated_at = models.DateTimeField(null=True, blank=True)
    source_units_per_case = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    source_min_stock = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    source_max_stock = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    safety_stock_pending = models.BooleanField(default=False)
    requires_lot_tracking = models.BooleanField(default=False)
    requires_expiry_date = models.BooleanField(default=False)
    active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["source_system", "source_id"],
                condition=~models.Q(source_id=""),
                name="uq_product_source_identity",
            )
        ]

    def __str__(self):
        return f"{self.sku} - {self.name_zh}"


class ProductAlias(TimeStampedModel):
    class AliasType(models.TextChoices):
        PREVIOUS_SKU = "previous_sku", "原 SKU"
        SUPPLIER_SKU = "supplier_sku", "供应商 SKU"
        BARCODE = "barcode", "其他条码"

    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="aliases")
    alias_type = models.CharField(max_length=30, choices=AliasType.choices)
    value = models.CharField(max_length=120, db_index=True)
    source = models.CharField(max_length=120, blank=True)

    class Meta:
        ordering = ["value"]
        constraints = [models.UniqueConstraint(fields=["alias_type", "value"], name="uq_product_alias_type_value")]


class ExternalProductIdentifier(TimeStampedModel):
    """Explicit, exact identifiers used by external systems; names are never keys."""

    class Kind(models.TextChoices):
        LEGACY_SKU = "legacy_sku", "旧 SKU"
        LEGACY_EAN = "legacy_ean", "旧 EAN"
        SUPPLIER_SKU = "supplier_sku", "供应商货号"

    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="external_identifiers")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    value = models.CharField(max_length=120)
    supplier = models.ForeignKey(
        "Supplier", null=True, blank=True, on_delete=models.CASCADE, related_name="product_identifiers"
    )
    source_system = models.CharField(max_length=40, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["kind", "value"], condition=models.Q(kind__in=["legacy_sku", "legacy_ean"]),
                name="uq_external_product_identifier_global",
            ),
            models.UniqueConstraint(
                fields=["supplier", "kind", "value"], condition=models.Q(kind="supplier_sku"),
                name="uq_external_product_identifier_supplier",
            ),
            models.CheckConstraint(
                condition=(models.Q(kind="supplier_sku", supplier__isnull=False) |
                           ~models.Q(kind="supplier_sku")),
                name="ck_supplier_sku_requires_supplier",
            ),
            models.CheckConstraint(
                condition=(~models.Q(kind__in=["legacy_sku", "legacy_ean"]) |
                           models.Q(supplier__isnull=True)),
                name="ck_legacy_identifier_without_supplier",
            ),
        ]

    def clean(self):
        from django.core.exceptions import ValidationError

        if self.kind == self.Kind.SUPPLIER_SKU and not self.supplier_id:
            raise ValidationError({"supplier": "供应商货号必须指定正式供应商 ID。"})
        if self.kind != self.Kind.SUPPLIER_SKU and self.supplier_id:
            raise ValidationError({"supplier": "旧 SKU/EAN 不应绑定供应商。"})
        self.value = self.value.strip()
        if not self.value:
            raise ValidationError({"value": "标识不能为空。"})

    def save(self, *args, **kwargs):
        self.full_clean()
        return super().save(*args, **kwargs)


class LabelTemplate(TimeStampedModel):
    name = models.CharField(max_length=120, unique=True)
    columns = models.PositiveSmallIntegerField(default=2)
    rows = models.PositiveSmallIntegerField(default=5)
    copies = models.PositiveSmallIntegerField(default=1)
    show_qr = models.BooleanField(default=True)
    show_barcode = models.BooleanField(default=True)
    show_ean = models.BooleanField(default=True)
    show_uom = models.BooleanField(default=True)
    show_price = models.BooleanField(default=False)
    price_field = models.CharField(max_length=30, default="retail_price")
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]


class ProductImageMatchBatch(TimeStampedModel):
    class Status(models.TextChoices):
        REVIEW = "review", "待复核"
        APPLIED = "applied", "已应用"
        REVERTED = "reverted", "已撤销"
        CANCELLED = "cancelled", "已取消"

    name = models.CharField(max_length=160)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.REVIEW)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="product_image_match_batches"
    )
    reverted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="reverted_product_image_match_batches",
    )
    reverted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class ProductImageMatchItem(TimeStampedModel):
    class Status(models.TextChoices):
        MATCHED = "matched", "已匹配"
        AMBIGUOUS = "ambiguous", "匹配不唯一"
        UNMATCHED = "unmatched", "未匹配"
        APPLIED = "applied", "已应用"
        REVERTED = "reverted", "已撤销"
        SKIPPED = "skipped", "已跳过"

    batch = models.ForeignKey(ProductImageMatchBatch, on_delete=models.CASCADE, related_name="items")
    image = models.FileField(upload_to="product-match/%Y/%m/")
    original_name = models.CharField(max_length=255)
    normalized_key = models.CharField(max_length=160, db_index=True)
    product = models.ForeignKey(Product, null=True, blank=True, on_delete=models.PROTECT)
    confidence = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.UNMATCHED)
    candidate_ids = models.JSONField(default=list, blank=True)
    note = models.CharField(max_length=255, blank=True)
    previous_uploaded_image_name = models.CharField(max_length=500, blank=True)
    applied_uploaded_image_name = models.CharField(max_length=500, blank=True)
    applied_at = models.DateTimeField(null=True, blank=True)
    reverted_at = models.DateTimeField(null=True, blank=True)


class CustomerMarket(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name_zh = models.CharField(max_length=120)
    name_it = models.CharField(max_length=120, blank=True)
    name_en = models.CharField(max_length=120, blank=True)
    default_language = models.CharField(max_length=5, default="zh")
    default_currency = models.CharField(max_length=3, default="EUR")
    default_price_list = models.ForeignKey(
        "PriceList", null=True, blank=True, on_delete=models.SET_NULL, related_name="customer_markets"
    )
    discount_1 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    discount_2 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    discount_3 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    no_discount = models.BooleanField(default=False)
    sort_order = models.PositiveIntegerField(default=100)
    system = models.BooleanField(default=False)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["sort_order", "code"]

    def __str__(self):
        return f"{self.code} - {self.name_zh}"


class CustomerCategory(TimeStampedModel):
    """Commercial customer segment with pricing and discount defaults."""

    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    discount_1 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    discount_2 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    discount_3 = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    default_price_list = models.ForeignKey(
        "PriceList", null=True, blank=True, on_delete=models.PROTECT, related_name="customer_categories"
    )
    no_discount = models.BooleanField(default=False)
    notes = models.TextField(blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["code"]

    def clean(self):
        from django.core.exceptions import ValidationError

        errors = {}
        for field in ("discount_1", "discount_2", "discount_3"):
            value = getattr(self, field)
            if value < 0 or value > 100:
                errors[field] = "折扣必须在 0% 到 100% 之间。"
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.full_clean()
        return super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"



class Customer(TimeStampedModel):
    class Market(models.TextChoices):
        CHINESE = "chinese", "华人市场"
        ITALIAN = "italian", "意大利本地市场"
        UNKNOWN = "unknown", "未分类"

    def __init__(self, *args, **kwargs):
        # Preserve callers written for the former CharField market API.
        market = kwargs.get("market")
        if isinstance(market, str):
            kwargs["market_id"] = kwargs.pop("market")
        super().__init__(*args, **kwargs)

    def __setattr__(self, name, value):
        # Some import services assign the legacy code after construction.
        if name == "market" and isinstance(value, str):
            code = getattr(value, "value", value)
            return super().__setattr__("market_id", code)
        return super().__setattr__(name, value)

    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=255)
    market = models.ForeignKey(
        CustomerMarket, to_field="code", db_column="market", on_delete=models.PROTECT,
        related_name="customers", default="unknown",
    )
    category = models.ForeignKey(
        CustomerCategory, null=True, blank=True, on_delete=models.PROTECT, related_name="customers"
    )
    vat_number = models.CharField(max_length=32, blank=True)
    fiscal_code = models.CharField(max_length=32, blank=True)
    recipient_code = models.CharField(max_length=7, blank=True)
    pec = models.EmailField(blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=40, blank=True)
    legal_representative = models.CharField(max_length=160, blank=True)
    billing_address = models.TextField(blank=True)
    shipping_address = models.TextField(blank=True)
    payment_terms_days = models.PositiveIntegerField(default=0)
    credit_limit = models.DecimalField(max_digits=16, decimal_places=2, null=True, blank=True)
    credit_currency = models.CharField(max_length=3, default="EUR")
    credit_hold = models.BooleanField(default=False)
    credit_hold_reason = models.CharField(max_length=255, blank=True)
    default_price_list = models.ForeignKey(
        "PriceList", null=True, blank=True, on_delete=models.SET_NULL, related_name="customers"
    )
    source_system = models.CharField(max_length=20, default="manual", db_index=True)
    source_id = models.CharField(max_length=80, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["source_system", "source_id"],
                condition=~models.Q(source_id=""),
                name="uq_customer_source_identity",
            )
        ]

    def __str__(self):
        return f"{self.code} - {self.name}"


class CustomerAddress(TimeStampedModel):
    class AddressType(models.TextChoices):
        BILLING = "billing", "开票地址"
        SHIPPING = "shipping", "收货地址"
        WAREHOUSE = "warehouse", "客户仓库"

    customer = models.ForeignKey(Customer, on_delete=models.CASCADE, related_name="addresses")
    code = models.CharField(max_length=40)
    name = models.CharField(max_length=160)
    purposes = models.JSONField(default=list, blank=True)
    default_purposes = models.JSONField(default=list, blank=True)
    # Retained for compatibility with older integrations. New clients use
    # purposes/default_purposes so one physical address can serve several roles.
    address_type = models.CharField(max_length=20, choices=AddressType.choices, default=AddressType.SHIPPING)
    contact_name = models.CharField(max_length=120, blank=True)
    phone = models.CharField(max_length=40, blank=True)
    address_line = models.TextField()
    city = models.CharField(max_length=100, blank=True)
    province = models.CharField(max_length=100, blank=True)
    postal_code = models.CharField(max_length=20, blank=True)
    country = models.CharField(max_length=2, default="IT")
    is_default = models.BooleanField(default=False)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["customer__code", "code"]
        constraints = [
            models.UniqueConstraint(fields=["customer", "code"], name="uq_customer_address_code")
        ]

    def __str__(self):
        return f"{self.customer.code} - {self.name}"


class Supplier(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=255)
    country = models.CharField(max_length=2, default="CN")
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=40, blank=True)
    vat_number = models.CharField(max_length=32, blank=True)
    address = models.TextField(blank=True)
    lead_time_days = models.PositiveIntegerField(default=30)
    payment_method = models.CharField(max_length=80, blank=True)
    payment_terms_days = models.PositiveIntegerField(default=0)
    bank_name = models.CharField(max_length=120, blank=True)
    bank_account = models.CharField(max_length=120, blank=True)
    source_system = models.CharField(max_length=20, default="manual", db_index=True)
    source_id = models.CharField(max_length=80, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["source_system", "source_id"],
                condition=~models.Q(source_id=""),
                name="uq_supplier_source_identity",
            )
        ]

    def __str__(self):
        return f"{self.code} - {self.name}"


class BusinessContact(TimeStampedModel):
    class Language(models.TextChoices):
        ZH = "zh", "中文"
        EN = "en", "English"
        IT = "it", "Italiano"

    class ConsentStatus(models.TextChoices):
        UNKNOWN = "unknown", "待确认"
        BUSINESS = "business", "业务往来"
        OPTED_IN = "opted_in", "已同意"
        OPTED_OUT = "opted_out", "已退订"

    customer = models.ForeignKey(
        Customer, null=True, blank=True, on_delete=models.CASCADE, related_name="contacts"
    )
    supplier = models.ForeignKey(
        Supplier, null=True, blank=True, on_delete=models.CASCADE, related_name="contacts"
    )
    name = models.CharField(max_length=160)
    email = models.EmailField(db_index=True)
    phone = models.CharField(max_length=40, blank=True)
    department = models.CharField(max_length=120, blank=True)
    job_title = models.CharField(max_length=120, blank=True)
    language = models.CharField(max_length=5, choices=Language.choices, default=Language.IT)
    tags = models.JSONField(default=list, blank=True)
    consent_status = models.CharField(
        max_length=20, choices=ConsentStatus.choices, default=ConsentStatus.UNKNOWN, db_index=True
    )
    consent_source = models.CharField(max_length=160, blank=True)
    last_contact_at = models.DateTimeField(null=True, blank=True, db_index=True)
    is_primary = models.BooleanField(default=False)
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name", "email"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(customer__isnull=False, supplier__isnull=True)
                    | models.Q(customer__isnull=True, supplier__isnull=False)
                ),
                name="business_contact_exactly_one_owner",
            ),
            models.UniqueConstraint(
                fields=["customer", "email"],
                condition=models.Q(customer__isnull=False),
                name="uq_customer_contact_email",
            ),
            models.UniqueConstraint(
                fields=["supplier", "email"],
                condition=models.Q(supplier__isnull=False),
                name="uq_supplier_contact_email",
            ),
        ]

    @property
    def owner_type(self):
        return "customer" if self.customer_id else "supplier"

    @property
    def owner_name(self):
        return self.customer.name if self.customer_id else self.supplier.name

    @property
    def owner_code(self):
        return self.customer.code if self.customer_id else self.supplier.code

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        return super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.owner_name} - {self.name} <{self.email}>"


class PriceList(TimeStampedModel):
    code = models.CharField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    currency = models.CharField(max_length=3, default="EUR")
    valid_from = models.DateField(null=True, blank=True)
    valid_until = models.DateField(null=True, blank=True)
    active = models.BooleanField(default=True)

    def __str__(self):
        return self.code


class PriceListItem(TimeStampedModel):
    price_list = models.ForeignKey(PriceList, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="price_list_items")
    minimum_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    unit_price = models.DecimalField(max_digits=14, decimal_places=4)
    maximum_discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)

    class Meta:
        ordering = ["product__sku", "minimum_quantity"]
        constraints = [
            models.UniqueConstraint(fields=["price_list", "product", "minimum_quantity"], name="uq_price_list_product_qty")
        ]
