from rest_framework import serializers
from .models import (
    BusinessContact, Customer, CustomerAddress, CustomerCategory, CustomerMarket, LabelTemplate, PriceList, PriceListItem,
    ExternalProductIdentifier, Product, ProductAlias, ProductCategory, ProductImageMatchBatch, ProductImageMatchItem, Supplier,
    TaxRate, UnitOfMeasure,
)
from .product_images import UnsupportedProductImage, has_registered_product_image, validate_uploaded_product_image
from .quantity import product_allows_fractional_quantity


class ProductSerializer(serializers.ModelSerializer):
    tax_rate = serializers.PrimaryKeyRelatedField(source="tax_rate_master", queryset=TaxRate.objects.all(), required=False, allow_null=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True, default="")
    category_path = serializers.SerializerMethodField()
    stock_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True, default=0)
    frozen_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True, default=0)
    reserved_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True, default=0)
    available_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True, default=0)
    last_receipt_quantity = serializers.DecimalField(
        max_digits=14, decimal_places=3, read_only=True, allow_null=True, default=None,
    )
    last_receipt_date = serializers.DateField(read_only=True, allow_null=True, default=None)
    no_discount = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    uploaded_image = serializers.FileField(write_only=True, required=False)
    tax_rate_name = serializers.CharField(source="tax_rate_master.name", read_only=True, default="")
    sales_uom_code = serializers.CharField(source="sales_uom.code", read_only=True, default="")
    sales_uom_name = serializers.CharField(source="sales_uom.name_zh", read_only=True, default="")
    quantity_allows_decimals = serializers.SerializerMethodField()

    def get_quantity_allows_decimals(self, obj):
        return product_allows_fractional_quantity(obj)

    def get_no_discount(self, obj):
        return obj.discount_type_code in (None, 0)

    def get_category_path(self, obj):
        node = obj.category
        names = []
        while node:
            names.append(node.name_zh)
            node = node.parent
        return " / ".join(reversed(names))

    def get_image_url(self, obj):
        if not obj.uploaded_image:
            if obj.source_system != "panda" or not has_registered_product_image(obj.source_id):
                return ""
        version = int(obj.updated_at.timestamp()) if obj.updated_at else 0
        return f"/api/v1/products/{obj.pk}/image/?v={version}"

    def validate_uploaded_image(self, value):
        try:
            validate_uploaded_product_image(value)
        except UnsupportedProductImage as exc:
            raise serializers.ValidationError(str(exc)) from exc
        return value

    def validate(self, attrs):
        errors = {}
        numeric_fields = [
            "purchase_price", "fob_price", "average_purchase_price", "commission_rate", "vat_rate",
            "package_quantity", "weight_kg", "gross_weight_kg", "net_weight_kg",
            "length_cm", "width_cm", "height_cm", "volume_cbm",
            "source_min_stock", "source_max_stock",
        ]
        for field in numeric_fields:
            value = attrs.get(field, getattr(self.instance, field, None) if self.instance else None)
            if value is not None and value < 0:
                errors[field] = "不能小于 0。"
        for field in ["commission_rate", "vat_rate"]:
            value = attrs.get(field, getattr(self.instance, field, None) if self.instance else None)
            if value is not None and value > 100:
                errors[field] = "不能大于 100。"
        minimum = attrs.get("source_min_stock", getattr(self.instance, "source_min_stock", None) if self.instance else None)
        maximum = attrs.get("source_max_stock", getattr(self.instance, "source_max_stock", None) if self.instance else None)
        if minimum is not None and maximum is not None and minimum > maximum:
            errors["source_max_stock"] = "库存上限不能小于库存下限。"
        ean = str(attrs.get("ean", getattr(self.instance, "ean", "") if self.instance else "") or "").strip()
        if ean:
            duplicates = Product.objects.filter(ean=ean)
            if self.instance:
                duplicates = duplicates.exclude(pk=self.instance.pk)
            if duplicates.exists():
                errors["ean"] = "EAN 已被其他商品使用。"
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    class Meta:
        model = Product
        fields = "__all__"
        read_only_fields = [
            "source_system", "source_id", "source_units_per_case", "source_created_at",
            "source_updated_at", "stock_source_updated_at", "image_thumbnail_name",
            "image_main_name", "safety_stock_pending", "frozen_quantity",
            "reserved_quantity", "available_quantity",
            "last_receipt_quantity", "last_receipt_date",
        ]

    def create(self, validated_data):
        tax_rate = validated_data.get("tax_rate_master")
        if tax_rate:
            validated_data["vat_rate"] = tax_rate.rate
            validated_data["tax_type_name"] = tax_rate.code
        validated_data["source_system"] = "manual"
        validated_data["source_id"] = ""
        if not validated_data.get("source_reference"):
            validated_data["source_reference"] = validated_data["sku"]
        return super().create(validated_data)

    def update(self, instance, validated_data):
        if "tax_rate_master" in validated_data and validated_data["tax_rate_master"]:
            validated_data["vat_rate"] = validated_data["tax_rate_master"].rate
            validated_data["tax_type_name"] = validated_data["tax_rate_master"].code
        return super().update(instance, validated_data)


class ProductAliasSerializer(serializers.ModelSerializer):
    product_sku = serializers.CharField(source="product.sku", read_only=True)

    class Meta:
        model = ProductAlias
        fields = "__all__"


class ExternalProductIdentifierSerializer(serializers.ModelSerializer):
    product_sku = serializers.CharField(source="product.sku", read_only=True)
    supplier_code = serializers.CharField(source="supplier.code", read_only=True, allow_null=True)

    class Meta:
        model = ExternalProductIdentifier
        fields = "__all__"

    def validate(self, attrs):
        kind = attrs.get("kind", getattr(self.instance, "kind", ""))
        supplier = attrs.get("supplier", getattr(self.instance, "supplier", None))
        value = str(attrs.get("value", getattr(self.instance, "value", ""))).strip()
        if not value:
            raise serializers.ValidationError({"value": "标识不能为空。"})
        attrs["value"] = value
        if kind == ExternalProductIdentifier.Kind.SUPPLIER_SKU and supplier is None:
            raise serializers.ValidationError({"supplier": "供应商货号必须指定正式供应商 ID。"})
        if kind != ExternalProductIdentifier.Kind.SUPPLIER_SKU and supplier is not None:
            raise serializers.ValidationError({"supplier": "旧 SKU/EAN 不应绑定供应商。"})
        duplicates = ExternalProductIdentifier.objects.filter(kind=kind, value=value)
        if supplier is None:
            duplicates = duplicates.filter(supplier__isnull=True)
        else:
            duplicates = duplicates.filter(supplier=supplier)
        if self.instance:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError({"value": "该精确标识已绑定其他商品。"})
        return attrs


class LabelTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = LabelTemplate
        fields = "__all__"

    def validate(self, attrs):
        columns = attrs.get("columns", getattr(self.instance, "columns", 2))
        rows = attrs.get("rows", getattr(self.instance, "rows", 5))
        if not 1 <= columns <= 4:
            raise serializers.ValidationError({"columns": "列数必须为 1 至 4。"})
        if not 1 <= rows <= 10:
            raise serializers.ValidationError({"rows": "行数必须为 1 至 10。"})
        if attrs.get("price_field", getattr(self.instance, "price_field", "retail_price")) not in {
            "retail_price", "wholesale_price", "purchase_price"
        }:
            raise serializers.ValidationError({"price_field": "价格字段不受支持。"})
        return attrs


class ProductImageMatchItemSerializer(serializers.ModelSerializer):
    product_sku = serializers.CharField(source="product.sku", read_only=True, default="")
    product_name = serializers.CharField(source="product.name_zh", read_only=True, default="")

    class Meta:
        model = ProductImageMatchItem
        fields = "__all__"


class ProductImageMatchBatchSerializer(serializers.ModelSerializer):
    items = ProductImageMatchItemSerializer(many=True, read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = ProductImageMatchBatch
        fields = "__all__"
        read_only_fields = ["status", "created_by"]


class CustomerMarketSerializer(serializers.ModelSerializer):
    customer_count = serializers.IntegerField(read_only=True, default=0)
    default_price_list_name = serializers.CharField(
        source="default_price_list.name", read_only=True, default="",
    )

    class Meta:
        model = CustomerMarket
        fields = "__all__"


class CustomerSerializer(serializers.ModelSerializer):
    addresses = serializers.SerializerMethodField()
    category_name = serializers.CharField(source="category.name", read_only=True, default="")
    effective_price_list = serializers.SerializerMethodField()

    class Meta:
        model = Customer
        fields = "__all__"

    def validate_credit_currency(self, value):
        code = str(value or "EUR").upper()
        if code not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError("信用额度币种仅支持 EUR、USD 或 CNY。")
        return code

    def get_addresses(self, obj):
        return CustomerAddressSerializer(obj.addresses.filter(active=True), many=True).data

    def get_effective_price_list(self, obj):
        price_list = obj.default_price_list or (obj.category.default_price_list if obj.category_id else None)
        return {"id": price_list.id, "code": price_list.code, "name": price_list.name} if price_list else None


class CustomerAddressSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)

    class Meta:
        model = CustomerAddress
        fields = "__all__"


class CustomerCompletePayloadSerializer(serializers.Serializer):
    customer = serializers.DictField()
    addresses = serializers.ListField(
        child=serializers.DictField(), required=False, default=list,
    )
    deleted_address_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, default=list,
    )


class ProductCategorySerializer(serializers.ModelSerializer):
    parent_name = serializers.CharField(source="parent.name_zh", read_only=True, default="")
    product_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = ProductCategory
        fields = "__all__"
        read_only_fields = ["level"]


class TaxRateSerializer(serializers.ModelSerializer):
    product_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = TaxRate
        fields = "__all__"


class UnitOfMeasureSerializer(serializers.ModelSerializer):
    product_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = UnitOfMeasure
        fields = "__all__"


class CustomerCategorySerializer(serializers.ModelSerializer):
    customer_count = serializers.IntegerField(read_only=True, default=0)
    price_list_code = serializers.CharField(source="default_price_list.code", read_only=True, default="")

    class Meta:
        model = CustomerCategory
        fields = "__all__"


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = "__all__"


class BusinessContactSerializer(serializers.ModelSerializer):
    owner_type = serializers.CharField(read_only=True)
    owner_name = serializers.CharField(read_only=True)
    owner_code = serializers.CharField(read_only=True)
    consent_label = serializers.CharField(source="get_consent_status_display", read_only=True)
    language_label = serializers.CharField(source="get_language_display", read_only=True)

    class Meta:
        model = BusinessContact
        fields = "__all__"

    def validate(self, attrs):
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        supplier = attrs.get("supplier", getattr(self.instance, "supplier", None))
        if bool(customer) == bool(supplier):
            raise serializers.ValidationError("联系人必须且只能归属于一个客户或供应商。")
        tags = attrs.get("tags", getattr(self.instance, "tags", []))
        if not isinstance(tags, list):
            raise serializers.ValidationError({"tags": "标签必须是数组。"})
        attrs["tags"] = list(dict.fromkeys(str(tag).strip() for tag in tags if str(tag).strip()))[:30]
        return attrs


class PriceListItemSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)

    class Meta:
        model = PriceListItem
        fields = "__all__"


class PriceListSerializer(serializers.ModelSerializer):
    items = PriceListItemSerializer(many=True, read_only=True)

    class Meta:
        model = PriceList
        fields = "__all__"
