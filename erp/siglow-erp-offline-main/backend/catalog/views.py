from decimal import Decimal
from io import BytesIO
from pathlib import Path
import re

from django.db import transaction
from django.db.models import Count, DateField, DecimalField, ExpressionWrapper, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.http import FileResponse, HttpResponse
from django.utils import timezone
from rest_framework import filters, pagination, response, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, UnsupportedMediaType, ValidationError
from openpyxl import Workbook, load_workbook
from core.models import AuditEvent
from .product_images import IMAGE_MIME_TYPES, UnsupportedProductImage, primary_product_image, validate_uploaded_product_image
from .models import (
    BusinessContact, Customer, CustomerAddress, CustomerCategory, CustomerMarket, ExternalProductIdentifier, LabelTemplate, PriceList, PriceListItem, Product,
    ProductAlias, ProductCategory, ProductImageMatchBatch, ProductImageMatchItem, Supplier,
    TaxRate, UnitOfMeasure,
)
from .serializers import (
    BusinessContactSerializer, CustomerAddressSerializer, CustomerCategorySerializer, CustomerCompletePayloadSerializer,
    CustomerMarketSerializer, CustomerSerializer, PriceListItemSerializer, PriceListSerializer,
    ExternalProductIdentifierSerializer, LabelTemplateSerializer, ProductAliasSerializer, ProductCategorySerializer,
    ProductImageMatchBatchSerializer, ProductImageMatchItemSerializer, ProductSerializer, SupplierSerializer, TaxRateSerializer,
    UnitOfMeasureSerializer,
)
from .label_documents import render_product_labels


class SearchViewSet(viewsets.ModelViewSet):
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]


class ProductAliasViewSet(SearchViewSet):
    queryset = ProductAlias.objects.select_related("product")
    serializer_class = ProductAliasSerializer
    search_fields = ["value", "product__sku", "product__name_zh"]


class ExternalProductIdentifierViewSet(SearchViewSet):
    queryset = ExternalProductIdentifier.objects.select_related("product", "supplier")
    serializer_class = ExternalProductIdentifierSerializer
    search_fields = ["value", "product__sku", "supplier__code"]


class LabelTemplateViewSet(SearchViewSet):
    queryset = LabelTemplate.objects.all()
    serializer_class = LabelTemplateSerializer
    search_fields = ["name"]


def _image_match_key(filename):
    stem = Path(filename).stem.lower().strip()
    return re.sub(r"(?:[_\- ]+(?:main|front|back|detail|\d+))$", "", stem)


class ProductImageMatchBatchViewSet(viewsets.ModelViewSet):
    queryset = ProductImageMatchBatch.objects.select_related("created_by").prefetch_related("items__product")
    serializer_class = ProductImageMatchBatchSerializer
    http_method_names = ["get", "post", "head", "options"]

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        files = request.FILES.getlist("files")
        if not files:
            return response.Response({"detail": "请选择至少一个商品图片。"}, status=400)
        batch = ProductImageMatchBatch.objects.create(
            name=request.data.get("name") or f"图片匹配 {timezone.now():%Y-%m-%d %H:%M}", created_by=request.user
        )
        for upload in files:
            key = _image_match_key(upload.name)
            try:
                validate_uploaded_product_image(upload)
            except UnsupportedProductImage as exc:
                ProductImageMatchItem.objects.create(
                    batch=batch, image=upload, original_name=upload.name, normalized_key=key,
                    status=ProductImageMatchItem.Status.UNMATCHED, note=str(exc),
                )
                continue
            direct = Product.objects.filter(
                Q(sku__iexact=key) | Q(ean__iexact=key) | Q(source_reference__iexact=key)
            )
            alias_ids = ProductAlias.objects.filter(value__iexact=key).values_list("product_id", flat=True)
            candidates = list(Product.objects.filter(Q(pk__in=direct.values("pk")) | Q(pk__in=alias_ids)).distinct())
            status_value = ProductImageMatchItem.Status.MATCHED if len(candidates) == 1 else ProductImageMatchItem.Status.AMBIGUOUS if candidates else ProductImageMatchItem.Status.UNMATCHED
            ProductImageMatchItem.objects.create(
                batch=batch, image=upload, original_name=upload.name, normalized_key=key,
                product=candidates[0] if len(candidates) == 1 else None,
                confidence=100 if len(candidates) == 1 else 0, status=status_value,
                candidate_ids=[item.pk for item in candidates],
            )
        return response.Response(self.get_serializer(batch).data, status=201)

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        batch = self.get_object()
        item = batch.items.get(pk=request.data.get("item_id"))
        product = Product.objects.get(pk=request.data.get("product_id"))
        item.product = product
        item.status = ProductImageMatchItem.Status.MATCHED
        item.confidence = 100
        item.note = "人工确认"
        item.save(update_fields=["product", "status", "confidence", "note", "updated_at"])
        return response.Response(ProductImageMatchItemSerializer(item).data)

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def apply(self, request, pk=None):
        batch = ProductImageMatchBatch.objects.select_for_update().get(pk=self.get_object().pk)
        if batch.status != ProductImageMatchBatch.Status.REVIEW:
            return response.Response({"detail": "该批次已经处理。"}, status=409)
        applied = 0
        for item in batch.items.select_for_update().filter(status=ProductImageMatchItem.Status.MATCHED, product__isnull=False):
            item.previous_uploaded_image_name = item.product.uploaded_image.name or ""
            item.image.open("rb")
            item.product.uploaded_image.save(item.original_name, item.image.file, save=True)
            item.applied_uploaded_image_name = item.product.uploaded_image.name or ""
            item.applied_at = timezone.now()
            item.status = ProductImageMatchItem.Status.APPLIED
            item.save(update_fields=[
                "previous_uploaded_image_name", "applied_uploaded_image_name", "applied_at", "status", "updated_at",
            ])
            applied += 1
        batch.status = ProductImageMatchBatch.Status.APPLIED
        batch.save(update_fields=["status", "updated_at"])
        return response.Response({"batch_id": batch.pk, "applied": applied})

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def revert(self, request, pk=None):
        batch = ProductImageMatchBatch.objects.select_for_update().get(pk=self.get_object().pk)
        if batch.status != ProductImageMatchBatch.Status.APPLIED:
            return response.Response({"detail": "只有已应用且未撤销的批次可以撤销。"}, status=409)
        items = list(
            batch.items.select_for_update().select_related("product")
            .filter(status=ProductImageMatchItem.Status.APPLIED, product__isnull=False)
            .order_by("product_id", "-applied_at", "-id")
        )
        latest_by_product = {}
        for item in items:
            latest_by_product.setdefault(item.product_id, item)
        conflicts = [
            item.product.sku for item in latest_by_product.values()
            if (item.product.uploaded_image.name or "") != item.applied_uploaded_image_name
        ]
        if conflicts:
            return response.Response({
                "detail": "部分商品图片已被后续操作修改，不能覆盖新结果。",
                "conflicts": conflicts,
            }, status=409)
        now = timezone.now()
        reverted = 0
        for item in items:
            current_name = item.product.uploaded_image.name or ""
            if current_name != item.applied_uploaded_image_name:
                return response.Response({
                    "detail": f"商品 {item.product.sku} 的图片链发生变化，请刷新后重试。",
                }, status=409)
            item.product.uploaded_image.name = item.previous_uploaded_image_name
            item.product.save(update_fields=["uploaded_image", "updated_at"])
            item.status = ProductImageMatchItem.Status.REVERTED
            item.reverted_at = now
            item.note = "批次撤销"
            item.save(update_fields=["status", "reverted_at", "note", "updated_at"])
            reverted += 1
        batch.status = ProductImageMatchBatch.Status.REVERTED
        batch.reverted_by = request.user
        batch.reverted_at = now
        batch.save(update_fields=["status", "reverted_by", "reverted_at", "updated_at"])
        return response.Response({"batch_id": batch.pk, "reverted": reverted})


class PriceListViewSet(SearchViewSet):
    queryset = PriceList.objects.prefetch_related("items__product").order_by("code")
    serializer_class = PriceListSerializer
    search_fields = ["code", "name"]

    @action(detail=False, methods=["get"])
    def resolve(self, request):
        from sales.pricing import resolve_sales_price

        product = Product.objects.get(pk=request.query_params.get("product"))
        customer = Customer.objects.select_related("default_price_list").filter(pk=request.query_params.get("customer")).first()
        quantity = Decimal(request.query_params.get("quantity", "1"))
        resolved = resolve_sales_price(
            product=product, customer=customer, quantity=quantity, on_date=timezone.localdate()
        )
        return response.Response(resolved.as_response())


class PriceListItemViewSet(SearchViewSet):
    queryset = PriceListItem.objects.select_related("price_list", "product")
    serializer_class = PriceListItemSerializer
    search_fields = ["product__sku", "product__name_zh", "price_list__code"]


class ProductPagination(pagination.PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200


class ProductViewSet(SearchViewSet):
    serializer_class = ProductSerializer
    pagination_class = ProductPagination
    search_fields = ["sku", "source_reference", "ean", "attach_barcodes", "name_zh", "name_it", "name_en", "remark"]
    ordering_fields = [
        "sku", "source_reference", "ean", "name_zh", "retail_price", "wholesale_price",
        "sell_price_3", "package_quantity", "units_per_case", "stock_quantity", "frozen_quantity",
        "reserved_quantity", "available_quantity",
        "last_receipt_quantity", "last_receipt_date",
        "source_min_stock", "source_max_stock", "category_name", "position_code",
        "source_created_at", "source_updated_at", "created_at", "updated_at",
    ]

    @action(detail=False, methods=["post"], url_path="print-labels")
    def print_labels(self, request):
        ids = request.data.get("ids", [])
        if not isinstance(ids, list) or not ids:
            return response.Response({"detail": "请至少选择一个商品。"}, status=400)
        products = list(Product.objects.filter(pk__in=ids).order_by("sku"))
        if len(products) != len(set(ids)):
            return response.Response({"detail": "选择中包含不存在的商品。"}, status=400)
        template = LabelTemplate.objects.filter(pk=request.data.get("template_id"), active=True).first()
        pdf = render_product_labels(
            products,
            columns=request.data.get("columns", 2),
            rows=request.data.get("rows", 5),
            copies=request.data.get("copies", 1),
            template=template,
        )
        result = HttpResponse(pdf, content_type="application/pdf")
        result["Content-Disposition"] = 'inline; filename="siglow-product-labels.pdf"'
        return result

    @action(detail=False, methods=["get"], url_path="export-xlsx")
    def export_xlsx(self, request):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Products"
        headers = [
            "sku", "ean", "name_zh", "name_it", "name_en", "category_code", "supplier_code",
            "purchase_price", "fob_price", "sales_price_1", "sales_price_2", "sales_price_3", "sales_price_4",
            "sales_price_5", "commission_rate", "vat_rate", "base_uom", "sales_uom_code", "units_per_case",
            "package_quantity", "weight_kg", "gross_weight_kg", "net_weight_kg",
            "length_cm", "width_cm", "height_cm", "volume_cbm",
            "minimum_stock", "maximum_stock", "remark", "active",
        ]
        sheet.append(headers)
        for product in Product.objects.select_related("supplier", "category").order_by("sku"):
            sheet.append([
                product.sku, product.ean, product.name_zh, product.name_it, product.name_en,
                product.category.code if product.category else product.category_code,
                product.supplier.code if product.supplier else "", product.purchase_price, product.fob_price,
                product.retail_price, product.wholesale_price, product.sell_price_3, product.sell_price_4,
                product.sell_price_5, product.commission_rate, product.vat_rate, product.base_uom,
                product.sales_uom.code if product.sales_uom else "", product.units_per_case,
                product.package_quantity, product.weight_kg, product.gross_weight_kg, product.net_weight_kg, product.length_cm,
                product.width_cm, product.height_cm, product.volume_cbm, product.source_min_stock,
                product.source_max_stock, product.remark, product.active,
            ])
        output = BytesIO()
        workbook.save(output)
        result = HttpResponse(output.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        result["Content-Disposition"] = 'attachment; filename="siglow-products.xlsx"'
        return result

    @action(detail=False, methods=["post"], url_path="import-xlsx")
    @transaction.atomic
    def import_xlsx(self, request):
        upload = request.FILES.get("file")
        if not upload:
            return response.Response({"detail": "请选择商品 Excel 文件。"}, status=400)
        workbook = load_workbook(upload, read_only=True, data_only=True)
        sheet = workbook.active
        rows = list(sheet.iter_rows(values_only=True))
        if not rows:
            return response.Response({"detail": "Excel 文件为空。"}, status=400)
        headers = [str(value or "").strip() for value in rows[0]]
        required = {"sku", "name_zh"}
        if not required.issubset(headers):
            return response.Response({"detail": "缺少必填列：sku、name_zh。"}, status=400)
        decimal_fields = {
            "purchase_price", "fob_price", "sales_price_1", "sales_price_2", "sales_price_3", "sales_price_4",
            "sales_price_5", "commission_rate", "vat_rate", "package_quantity", "weight_kg",
            "gross_weight_kg", "net_weight_kg", "length_cm", "width_cm", "height_cm", "volume_cbm",
            "minimum_stock", "maximum_stock",
        }
        errors = []
        normalized = []
        for number, values in enumerate(rows[1:], start=2):
            data = {headers[index]: values[index] for index in range(min(len(headers), len(values)))}
            sku = str(data.get("sku") or "").strip()
            name = str(data.get("name_zh") or "").strip()
            if not sku and not name:
                continue
            if not sku or not name:
                errors.append({"row": number, "error": "sku 和 name_zh 均不能为空。"})
                continue
            try:
                for field in decimal_fields:
                    if data.get(field) not in (None, ""):
                        data[field] = Decimal(str(data[field]))
            except Exception:
                errors.append({"row": number, "error": "价格、尺寸或库存字段不是有效数字。"})
                continue
            normalized.append((number, data))
        if errors:
            transaction.set_rollback(True)
            return response.Response({"detail": "校验失败，未写入任何商品。", "errors": errors}, status=400)
        dry_run = str(request.query_params.get("dry_run", "false")).lower() == "true"
        if dry_run:
            return response.Response({"valid_rows": len(normalized), "errors": []})
        created = updated = 0
        field_map = {
            "sales_price_1": "retail_price", "sales_price_2": "wholesale_price",
            "sales_price_3": "sell_price_3", "sales_price_4": "sell_price_4", "sales_price_5": "sell_price_5",
            "minimum_stock": "source_min_stock", "maximum_stock": "source_max_stock",
        }
        allowed = {
            "ean", "name_zh", "name_it", "name_en", "purchase_price", "fob_price", "commission_rate", "vat_rate",
            "base_uom", "units_per_case", "package_quantity", "weight_kg", "gross_weight_kg", "net_weight_kg", "length_cm", "width_cm",
            "height_cm", "volume_cbm", "remark", "active",
        }
        for _, data in normalized:
            defaults = {field_map.get(key, key): value for key, value in data.items() if key in allowed or key in field_map}
            category_code = str(data.get("category_code") or "").strip()
            supplier_code = str(data.get("supplier_code") or "").strip()
            if category_code:
                defaults["category"] = ProductCategory.objects.filter(code=category_code).first()
                defaults["category_code"] = category_code
                defaults["category_name"] = defaults["category"].name_zh if defaults["category"] else ""
            if supplier_code:
                defaults["supplier"] = Supplier.objects.filter(code=supplier_code).first()
            sales_uom_code = str(data.get("sales_uom_code") or "").strip()
            if sales_uom_code:
                defaults["sales_uom"] = UnitOfMeasure.objects.filter(code=sales_uom_code).first()
            product, was_created = Product.objects.update_or_create(
                sku=str(data["sku"]).strip(),
                defaults={"source_system": "manual", "source_id": "", "source_reference": str(data["sku"]).strip(), **defaults},
            )
            created += int(was_created)
            updated += int(not was_created)
        AuditEvent.objects.create(
            actor=request.user, action="catalog.products.imported", entity_type="Product",
            entity_id="bulk", after={"created": created, "updated": updated},
        )
        return response.Response({"created": created, "updated": updated})

    @action(detail=True, methods=["get"], url_path="purchase-history")
    def purchase_history(self, request, pk=None):
        from purchasing.models import InventoryValuationLayer

        product = self.get_object()
        rows = InventoryValuationLayer.objects.filter(product=product).select_related(
            "shipment_line__shipment", "shipment_line__purchase_order_line__order", "landed_cost"
        ).order_by("-posted_at", "-id")
        return response.Response([
            {
                "id": row.pk,
                "posted_at": row.posted_at,
                "shipment": row.shipment_line.shipment.reference,
                "purchase_order": row.shipment_line.purchase_order_line.order.number if row.shipment_line.purchase_order_line_id else "",
                "quantity": row.quantity,
                "base_unit_cost_eur": row.base_unit_cost_eur,
                "landed_unit_cost_eur": row.landed_unit_cost_eur,
                "total_unit_cost_eur": row.total_unit_cost_eur,
                "cost_status": row.cost_status,
            }
            for row in rows
        ])

    @action(detail=True, methods=["get"])
    def image(self, request, pk=None):
        product = self.get_object()
        if product.uploaded_image:
            extension = product.uploaded_image.name.rsplit(".", 1)[-1].lower()
            content_type = IMAGE_MIME_TYPES.get(f".{extension}")
            if content_type is None:
                raise UnsupportedMediaType("The uploaded product image format is not supported.")
            product.uploaded_image.open("rb")
            response = FileResponse(
                product.uploaded_image.file,
                content_type=content_type,
                as_attachment=False,
                filename=product.uploaded_image.name.rsplit("/", 1)[-1],
            )
            response["Cache-Control"] = "private, max-age=300"
            response["X-Product-Image-Asset"] = "uploaded"
            return response
        if product.source_system != "panda" or not product.source_id:
            raise NotFound("This product has no registered source image.")
        try:
            image = primary_product_image(product.source_id)
        except UnsupportedProductImage as exc:
            raise UnsupportedMediaType(str(exc)) from exc
        if image is None:
            raise NotFound("The registered product image is not available.")
        response = FileResponse(
            image["path"].open("rb"),
            content_type=image["content_type"],
            as_attachment=False,
            filename=image["filename"],
        )
        response["Cache-Control"] = "private, max-age=300"
        response["X-Product-Image-Asset"] = str(image["asset_id"])
        return response

    def get_queryset(self):
        from inventory.models import InventoryHold, InventoryHoldLine, InventoryReservation
        from purchasing.models import InboundReceiptLine

        decimal_output = DecimalField(max_digits=14, decimal_places=3)
        hold_remaining = InventoryHoldLine.objects.filter(
            product_id=OuterRef("pk"),
            hold__status__in=[InventoryHold.Status.ACTIVE, InventoryHold.Status.PARTIALLY_RELEASED],
        ).annotate(
            remaining=ExpressionWrapper(
                F("quantity") - F("released_quantity"), output_field=decimal_output,
            )
        ).values("product_id").annotate(total=Sum("remaining")).values("total")
        main_reservations = InventoryReservation.objects.filter(
            order_line__product_id=OuterRef("pk"),
            location__code="MAIN",
            status=InventoryReservation.Status.ACTIVE,
        ).values("order_line__product_id").annotate(total=Sum("quantity")).values("total")
        latest_receipt = InboundReceiptLine.objects.filter(
            shipment_line__product_id=OuterRef("pk"),
        ).values(
            "receipt_id", "receipt__receipt_date", "receipt__created_at",
        ).annotate(
            total=Sum(
                ExpressionWrapper(
                    F("received_quantity") + F("damaged_quantity"),
                    output_field=decimal_output,
                )
            )
        ).order_by(
            "-receipt__receipt_date", "-receipt__created_at", "-receipt_id",
        )
        queryset = Product.objects.select_related("supplier").annotate(
            incoming_main=Coalesce(
                Sum("stock_movements__quantity", filter=Q(stock_movements__destination_location__code="MAIN")),
                Value(Decimal("0")), output_field=decimal_output,
            ),
            outgoing_main=Coalesce(
                Sum("stock_movements__quantity", filter=Q(stock_movements__source_location__code="MAIN")),
                Value(Decimal("0")), output_field=decimal_output,
            ),
        ).annotate(
            stock_quantity=F("incoming_main") - F("outgoing_main"),
            frozen_quantity=Coalesce(
                Subquery(hold_remaining[:1], output_field=decimal_output),
                Value(Decimal("0")), output_field=decimal_output,
            ),
            reserved_quantity=Coalesce(
                Subquery(main_reservations[:1], output_field=decimal_output),
                Value(Decimal("0")), output_field=decimal_output,
            ),
            last_receipt_quantity=Subquery(
                latest_receipt.values("total")[:1], output_field=decimal_output,
            ),
            last_receipt_date=Subquery(
                latest_receipt.values("receipt__receipt_date")[:1], output_field=DateField(),
            ),
        ).annotate(available_quantity=F("stock_quantity") - F("reserved_quantity"))
        params = self.request.query_params
        text_filters = {
            "reference": "source_reference__icontains",
            "ean": "ean__icontains",
            "barcode": "attach_barcodes__icontains",
            "name": "name_zh__icontains",
            "category": "category_name__icontains",
            "supplier": "supplier__name__icontains",
            "position": "position_code__icontains",
        }
        for key, lookup in text_filters.items():
            value = params.get(key, "").strip()
            if value:
                queryset = queryset.filter(**{lookup: value})
        active_filter = params.get("active", "true").lower()
        if active_filter in {"true", "false"}:
            queryset = queryset.filter(active=active_filter == "true")
        for key, lookup in (("stock_min", "stock_quantity__gte"), ("stock_max", "stock_quantity__lte")):
            value = params.get(key, "").strip()
            if value:
                try:
                    queryset = queryset.filter(**{lookup: Decimal(value)})
                except Exception:
                    pass
        return queryset.order_by("source_reference", "source_id")


class CustomerViewSet(SearchViewSet):
    queryset = Customer.objects.select_related(
        "market", "category", "default_price_list", "category__default_price_list",
    ).prefetch_related("addresses").order_by("code")
    serializer_class = CustomerSerializer
    search_fields = ["code", "name", "vat_number", "fiscal_code", "recipient_code", "pec"]
    ordering_fields = ["code", "name", "created_at"]

    @action(detail=False, methods=["post"], url_path="save-complete")
    def save_complete(self, request):
        """Create or update a customer and its explicit address changes atomically."""
        complete_serializer = CustomerCompletePayloadSerializer(data=request.data)
        complete_serializer.is_valid(raise_exception=True)
        customer_data = complete_serializer.validated_data["customer"]
        address_rows = complete_serializer.validated_data["addresses"]
        deleted_ids = complete_serializer.validated_data["deleted_address_ids"]

        customer_payload = dict(customer_data)
        customer_id = customer_payload.pop("id", None)
        with transaction.atomic():
            customer = None
            if customer_id:
                customer = self.get_queryset().filter(pk=customer_id).first()
                if customer is None:
                    raise NotFound("客户不存在。")
            customer_serializer = self.get_serializer(
                customer, data=customer_payload, partial=bool(customer),
            )
            customer_serializer.is_valid(raise_exception=True)
            customer = customer_serializer.save()

            saved_address_ids = []
            for index, raw_row in enumerate(address_rows):
                row = dict(raw_row)
                address_id = row.pop("id", None)
                row.pop("customer_name", None)
                row.pop("address_type_label", None)
                row.pop("purpose_labels", None)
                instance = None
                if address_id:
                    instance = CustomerAddress.objects.filter(pk=address_id, customer=customer).first()
                    if instance is None:
                        raise ValidationError({"addresses": {index: "地址不存在或不属于当前客户。"}})
                row["customer"] = customer.pk
                address_serializer = CustomerAddressSerializer(
                    instance, data=row, partial=bool(instance), context=self.get_serializer_context(),
                )
                address_serializer.is_valid(raise_exception=True)
                saved_address_ids.append(address_serializer.save().pk)

            for address in CustomerAddress.objects.filter(pk__in=deleted_ids, customer=customer):
                defaults = address.default_purposes or ([address.address_type] if address.is_default else [])
                if defaults:
                    raise ValidationError({
                        "deleted_address_ids": (
                            f"地址 {address.code} 承担默认用途，不可删除；请先指定替代默认地址。"
                        )
                    })
                address.delete()

            customer.refresh_from_db()
            result = self.get_serializer(customer).data
            result["saved_address_ids"] = saved_address_ids
            return response.Response(result)


class SupplierViewSet(SearchViewSet):
    queryset = Supplier.objects.all().order_by("code")
    serializer_class = SupplierSerializer
    search_fields = ["code", "name", "email"]
    ordering_fields = ["code", "name", "created_at"]


class BusinessContactViewSet(SearchViewSet):
    queryset = BusinessContact.objects.select_related("customer", "supplier").all()
    serializer_class = BusinessContactSerializer
    search_fields = [
        "name", "email", "department", "job_title", "customer__code", "customer__name",
        "supplier__code", "supplier__name",
    ]
    ordering_fields = ["name", "email", "last_contact_at", "created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        params = self.request.query_params
        if params.get("owner_type") == "customer":
            queryset = queryset.filter(customer__isnull=False)
        elif params.get("owner_type") == "supplier":
            queryset = queryset.filter(supplier__isnull=False)
        if params.get("customer"):
            queryset = queryset.filter(customer_id=params["customer"])
        if params.get("supplier"):
            queryset = queryset.filter(supplier_id=params["supplier"])
        if params.get("language"):
            queryset = queryset.filter(language=params["language"])
        if params.get("consent_status"):
            queryset = queryset.filter(consent_status=params["consent_status"])
        if params.get("active") in {"true", "false"}:
            queryset = queryset.filter(active=params["active"] == "true")
        tag = params.get("tag", "").strip()
        if tag:
            queryset = queryset.filter(tags__icontains=tag)
        return queryset


class CustomerAddressViewSet(SearchViewSet):
    queryset = CustomerAddress.objects.select_related("customer").order_by("customer__code", "code")
    serializer_class = CustomerAddressSerializer
    search_fields = ["customer__code", "customer__name", "code", "name", "address_line", "city"]
    ordering_fields = ["customer__code", "code", "name", "created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        customer = self.request.query_params.get("customer")
        return queryset.filter(customer_id=customer) if customer else queryset

    def perform_destroy(self, instance):
        default_purposes = instance.default_purposes or ([instance.address_type] if instance.is_default else [])
        if default_purposes:
            raise ValidationError({
                "detail": "该地址承担默认用途，不可直接删除。请先为对应用途指定另一默认地址。"
            })
        super().perform_destroy(instance)


class CustomerMarketViewSet(SearchViewSet):
    queryset = CustomerMarket.objects.select_related("default_price_list").annotate(
        customer_count=Count("customers"),
    ).order_by("sort_order", "code")
    serializer_class = CustomerMarketSerializer
    search_fields = ["code", "name_zh", "name_it", "name_en"]
    ordering_fields = ["sort_order", "code", "name_zh", "created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        active = self.request.query_params.get("active")
        if active in {"true", "false"}:
            queryset = queryset.filter(active=active == "true")
        return queryset

    def perform_destroy(self, instance):
        if instance.system:
            raise ValidationError({"detail": "系统保留市场不可删除。"})
        if instance.customers.exists():
            raise ValidationError({"detail": "该市场已有客户使用，请改为停用。"})
        super().perform_destroy(instance)


class ProductCategoryViewSet(SearchViewSet):
    queryset = ProductCategory.objects.select_related("parent").annotate(product_count=Count("products")).order_by("level", "sort_order", "code", "id")
    serializer_class = ProductCategorySerializer
    search_fields = ["code", "name_zh", "name_it", "name_en"]
    ordering_fields = ["level", "sort_order", "code", "name_zh"]


class TaxRateViewSet(SearchViewSet):
    queryset = TaxRate.objects.annotate(product_count=Count("products")).order_by("sort_order", "rate", "code")
    serializer_class = TaxRateSerializer
    search_fields = ["code", "name", "exemption_code", "description"]
    ordering_fields = ["sort_order", "rate", "code", "name"]


class UnitOfMeasureViewSet(SearchViewSet):
    queryset = UnitOfMeasure.objects.annotate(product_count=Count("products")).order_by("kind", "code")
    serializer_class = UnitOfMeasureSerializer
    search_fields = ["code", "name_zh", "name_it"]
    ordering_fields = ["kind", "code", "name_zh"]

    def perform_destroy(self, instance):
        if instance.products.exists():
            raise ValidationError("已被商品使用的单位不能删除，可改为停用。")
        instance.delete()


class CustomerCategoryViewSet(SearchViewSet):
    queryset = CustomerCategory.objects.select_related("default_price_list").annotate(customer_count=Count("customers")).order_by("code")
    serializer_class = CustomerCategorySerializer
    search_fields = ["code", "name", "notes"]
    ordering_fields = ["code", "name", "created_at"]
