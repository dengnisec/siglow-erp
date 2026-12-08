from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from rest_framework import serializers
from accounts.permissions import ADMIN
from catalog.models import Product, ProductCategory
from catalog.quantity import validate_product_quantity
from .models import (
    InventoryCount,
    InventoryCountLine,
    InventoryLocation,
    InventoryReservation,
    InventoryTransfer,
    InventoryTransferLine,
    InventoryHold,
    InventoryHoldLine,
    InventoryHoldRelease,
    InventoryHoldReleaseLine,
    PickingLine,
    PickingList,
    PickingWave,
    PickingBackorder,
    StockMovement,
    SalesReturn,
    SalesReturnLine,
    SalesReturnDisposition,
    WarehouseZone,
    StorageBin,
    ScanEvent,
    CycleCountSchedule,
    WarehouseSuggestion,
    WarehouseExecutionTask,
    InventoryAutomationRule,
    InventoryAgingRebuildBatch,
)


def product_image_url(product):
    if not product.uploaded_image and (product.source_system != "panda" or not product.source_id):
        return ""
    version = int(product.updated_at.timestamp()) if product.updated_at else 0
    return f"/api/v1/products/{product.pk}/image/?v={version}"


class InventoryLocationSerializer(serializers.ModelSerializer):
    class Meta:
        model = InventoryLocation
        fields = "__all__"


class WarehouseZoneSerializer(serializers.ModelSerializer):
    location_code = serializers.CharField(source="location.code", read_only=True)

    class Meta:
        model = WarehouseZone
        fields = "__all__"


class StorageBinSerializer(serializers.ModelSerializer):
    zone_code = serializers.CharField(source="zone.code", read_only=True)
    location_code = serializers.CharField(source="zone.location.code", read_only=True)

    class Meta:
        model = StorageBin
        fields = "__all__"


class ScanEventSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True, allow_null=True)
    bin_code = serializers.CharField(source="storage_bin.code", read_only=True, allow_null=True)

    class Meta:
        model = ScanEvent
        fields = "__all__"
        read_only_fields = ["product", "storage_bin", "result", "message", "scanned_by"]


class CycleCountScheduleSerializer(serializers.ModelSerializer):
    warehouse_name = serializers.CharField(source="location.name", read_only=True)
    warehouse_code = serializers.CharField(source="location.code", read_only=True)
    zone_code = serializers.CharField(source="zone.code", read_only=True, default="")
    bin_code = serializers.CharField(source="storage_bin.code", read_only=True, default="")
    category_name = serializers.CharField(source="category.name_zh", read_only=True, default="")

    class Meta:
        model = CycleCountSchedule
        fields = "__all__"

    def validate(self, attrs):
        instance = self.instance or CycleCountSchedule()
        for key, value in attrs.items():
            setattr(instance, key, value)
        instance.clean()
        if instance.frequency_days <= 0:
            raise serializers.ValidationError({"frequency_days": "盘点周期必须大于 0 天。"})
        return attrs


class WarehouseSuggestionSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    source_bin_code = serializers.CharField(source="source_bin.code", read_only=True, default="")
    destination_bin_code = serializers.CharField(source="destination_bin.code", read_only=True, default="")
    completed_by_name = serializers.CharField(source="completed_by.username", read_only=True, default="")
    movement_reference = serializers.CharField(source="executed_movement.reference", read_only=True, default="")
    execution_task_id = serializers.IntegerField(source="execution_task.id", read_only=True, default=None)
    execution_task_number = serializers.CharField(source="execution_task.number", read_only=True, default="")
    execution_task_status = serializers.CharField(source="execution_task.status", read_only=True, default="")

    class Meta:
        model = WarehouseSuggestion
        fields = "__all__"
        read_only_fields = ["accepted_by", "completed_by", "completed_at", "executed_movement"]

    def validate(self, attrs):
        if self.instance and self.instance.status != WarehouseSuggestion.Status.OPEN:
            raise serializers.ValidationError("已接受、完成或忽略的建议不可直接修改。")
        source_bin = attrs.get("source_bin", getattr(self.instance, "source_bin", None))
        destination_bin = attrs.get("destination_bin", getattr(self.instance, "destination_bin", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", Decimal("0")))
        if quantity <= 0:
            raise serializers.ValidationError({"quantity": "建议数量必须大于零。"})
        if source_bin and destination_bin and source_bin.pk == destination_bin.pk:
            raise serializers.ValidationError({"destination_bin": "目标仓位不能与来源仓位相同。"})
        if source_bin and not source_bin.active:
            raise serializers.ValidationError({"source_bin": "来源库位已停用。"})
        if destination_bin and not destination_bin.active:
            raise serializers.ValidationError({"destination_bin": "目标库位已停用。"})
        if source_bin and destination_bin and source_bin.zone.location_id != destination_bin.zone.location_id:
            raise serializers.ValidationError("跨实体仓库必须使用正式库存调拨单。")
        suggestion_type = attrs.get("suggestion_type", getattr(self.instance, "suggestion_type", None))
        if suggestion_type in [WarehouseSuggestion.SuggestionType.PUTAWAY, WarehouseSuggestion.SuggestionType.RELOCATION]:
            if not source_bin or not destination_bin:
                raise serializers.ValidationError("上架或移库建议必须同时指定来源和目标库位。")
        if suggestion_type == WarehouseSuggestion.SuggestionType.PICK_ROUTE and (source_bin or destination_bin):
            raise serializers.ValidationError("拣货路径不能作为真实库存移库建议。")
        return attrs


class WarehouseExecutionTaskSerializer(serializers.ModelSerializer):
    suggestion_type = serializers.CharField(source="suggestion.get_suggestion_type_display", read_only=True)
    product_id = serializers.IntegerField(source="suggestion.product_id", read_only=True)
    sku = serializers.CharField(source="suggestion.product.sku", read_only=True)
    product_name = serializers.CharField(source="suggestion.product.name_zh", read_only=True)
    quantity = serializers.DecimalField(source="suggestion.quantity", max_digits=14, decimal_places=3, read_only=True)
    source_bin_code = serializers.CharField(source="suggestion.source_bin.code", read_only=True, default="")
    destination_bin_code = serializers.CharField(source="suggestion.destination_bin.code", read_only=True, default="")
    assigned_to_name = serializers.CharField(source="assigned_to.username", read_only=True, default="")
    movement_reference = serializers.CharField(source="executed_movement.reference", read_only=True, default="")
    progress_percent = serializers.SerializerMethodField()

    class Meta:
        model = WarehouseExecutionTask
        fields = "__all__"
        read_only_fields = [
            "number", "suggestion", "status", "required_steps", "completed_steps",
            "started_at", "completed_at", "executed_movement", "created_by",
        ]

    def get_progress_percent(self, obj):
        required = len(obj.required_steps or [])
        completed = {item.get("step") for item in (obj.completed_steps or [])}
        return round(len(completed) / required * 100, 1) if required else 100


class WarehouseTaskScanSerializer(serializers.Serializer):
    step = serializers.ChoiceField(choices=["source_bin", "product", "destination_bin"])
    token = serializers.CharField(max_length=160)
    quantity = serializers.DecimalField(
        max_digits=14, decimal_places=3, min_value=Decimal("0.001"), required=False, default=Decimal("1")
    )


class StockMovementSerializer(serializers.ModelSerializer):
    product_sku = serializers.CharField(source="product.sku", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    product_ean = serializers.CharField(source="product.ean", read_only=True)
    product_uom = serializers.CharField(source="product.base_uom", read_only=True)
    product_image_url = serializers.SerializerMethodField()
    source_code = serializers.CharField(source="source_location.code", read_only=True)
    source_name = serializers.CharField(source="source_location.name", read_only=True)
    source_kind = serializers.CharField(source="source_location.kind", read_only=True)
    source_bin_code = serializers.CharField(source="source_bin.code", read_only=True, default="")
    destination_code = serializers.CharField(source="destination_location.code", read_only=True)
    destination_name = serializers.CharField(source="destination_location.name", read_only=True)
    destination_kind = serializers.CharField(source="destination_location.kind", read_only=True)
    destination_bin_code = serializers.CharField(source="destination_bin.code", read_only=True, default="")
    movement_type_label = serializers.CharField(source="get_movement_type_display", read_only=True)
    created_by_name = serializers.SerializerMethodField()
    reversal_id = serializers.SerializerMethodField()
    can_reverse = serializers.SerializerMethodField()

    class Meta:
        model = StockMovement
        fields = "__all__"

    def get_reversal_id(self, obj):
        try:
            return obj.reversal.pk
        except StockMovement.DoesNotExist:
            return None

    def get_product_image_url(self, obj):
        return product_image_url(obj.product)

    def get_created_by_name(self, obj):
        if not obj.created_by:
            return ""
        return obj.created_by.get_full_name().strip() or obj.created_by.get_username()

    def get_can_reverse(self, obj):
        if not hasattr(self, "_request_user_can_reverse"):
            request = self.context.get("request")
            user = getattr(request, "user", None)
            self._request_user_can_reverse = bool(
                user
                and user.is_authenticated
                and (user.is_superuser or user.groups.filter(name=ADMIN).exists())
            )
        return self._request_user_can_reverse and not obj.reversal_of_id and self.get_reversal_id(obj) is None


class StockMovementReversalSerializer(serializers.Serializer):
    reason = serializers.CharField(min_length=3, max_length=500, trim_whitespace=True)


class InventoryCountLineSerializer(serializers.ModelSerializer):
    expected_quantity = serializers.SerializerMethodField()
    effective_counted_quantity = serializers.SerializerMethodField()
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    attach_barcodes = serializers.CharField(source="product.attach_barcodes", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    position_code = serializers.CharField(source="product.position_code", read_only=True)
    base_uom = serializers.CharField(source="product.base_uom", read_only=True)
    package_quantity = serializers.DecimalField(
        source="product.package_quantity", max_digits=14, decimal_places=3, read_only=True,
    )
    units_per_case = serializers.IntegerField(source="product.units_per_case", read_only=True)
    image_url = serializers.SerializerMethodField()
    difference = serializers.SerializerMethodField()
    reference_unit_cost_eur = serializers.SerializerMethodField()
    reference_cost_status = serializers.SerializerMethodField()

    class Meta:
        model = InventoryCountLine
        fields = "__all__"
        read_only_fields = ["inventory_count", "product", "expected_quantity", "posted_movement"]

    def get_expected_quantity(self, obj):
        count = obj.inventory_count
        if count.blind_count and count.status == InventoryCount.Status.COUNTING:
            return None
        return str(obj.expected_quantity)

    def get_effective_counted_quantity(self, obj):
        value = obj.effective_counted_quantity
        return str(value) if value is not None else None

    def get_difference(self, obj):
        count = obj.inventory_count
        if count.blind_count and count.status == InventoryCount.Status.COUNTING:
            return None
        return str(obj.difference) if obj.difference is not None else None

    def get_reference_unit_cost_eur(self, obj):
        value = getattr(obj, "reference_unit_cost_eur", None)
        return str(value) if value is not None else None

    def get_reference_cost_status(self, obj):
        return getattr(obj, "reference_cost_status", None)

    def get_image_url(self, obj):
        product = obj.product
        if not product.uploaded_image and (product.source_system != "panda" or not product.source_id):
            return ""
        version = int(product.updated_at.timestamp()) if product.updated_at else 0
        return f"/api/v1/products/{product.pk}/image/?v={version}"


class InventoryCountListSerializer(serializers.ModelSerializer):
    """Lightweight count-task list; line details are retrieved per selected task."""

    location_code = serializers.CharField(source="location.code", read_only=True)
    location_kind = serializers.CharField(source="location.kind", read_only=True)
    zone_code = serializers.CharField(source="zone.code", read_only=True, default="")
    storage_bin_code = serializers.CharField(source="storage_bin.code", read_only=True, default="")
    category_name = serializers.CharField(source="category.name_zh", read_only=True, default="")
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    line_count = serializers.IntegerField(read_only=True)
    counted_count = serializers.IntegerField(read_only=True)
    target_count = serializers.SerializerMethodField()

    def get_target_count(self, obj):
        return len(obj.target_product_ids or [])

    class Meta:
        model = InventoryCount
        fields = [
            "id", "number", "location", "location_code", "location_kind", "zone", "zone_code",
            "storage_bin", "storage_bin_code", "category", "category_name", "status", "status_label", "notes", "task_group", "risk_score",
            "risk_reasons", "blind_count", "recount_required", "workload_limit", "snapshot_at",
            "started_at", "submitted_at", "posted_at", "cancelled_at", "created_at", "updated_at",
            "line_count", "counted_count", "target_count",
        ]


class InventoryCountSerializer(serializers.ModelSerializer):
    lines = InventoryCountLineSerializer(many=True, read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    location_kind = serializers.CharField(source="location.kind", read_only=True)
    zone_code = serializers.CharField(source="zone.code", read_only=True, default="")
    storage_bin_code = serializers.CharField(source="storage_bin.code", read_only=True, default="")
    category_name = serializers.CharField(source="category.name_zh", read_only=True, default="")
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = InventoryCount
        fields = "__all__"
        read_only_fields = [
            "status", "snapshot_at", "started_at", "submitted_at", "posted_at", "cancelled_at",
            "created_by", "submitted_by", "approved_by", "cancelled_by",
        ]

    def validate_location(self, value):
        if value.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
            raise serializers.ValidationError("盘点单只能选择内部仓库或冻结隔离库位。")
        return value

    def validate(self, attrs):
        location = attrs.get("location", getattr(self.instance, "location", None))
        zone = attrs.get("zone", getattr(self.instance, "zone", None))
        storage_bin = attrs.get("storage_bin", getattr(self.instance, "storage_bin", None))
        if zone and location and zone.location_id != location.id:
            raise serializers.ValidationError({"zone": "所选仓区不属于盘点仓库。"})
        if storage_bin and location and storage_bin.zone.location_id != location.id:
            raise serializers.ValidationError({"storage_bin": "所选库位不属于盘点仓库。"})
        if zone and storage_bin and storage_bin.zone_id != zone.id:
            raise serializers.ValidationError({"storage_bin": "所选库位不属于盘点仓区。"})
        target_ids = attrs.get("target_product_ids", getattr(self.instance, "target_product_ids", [])) or []
        if len(target_ids) != len(set(target_ids)):
            raise serializers.ValidationError({"target_product_ids": "指定商品不能重复。"})
        valid_ids = set(Product.objects.filter(pk__in=target_ids, active=True, no_stock=False).values_list("pk", flat=True))
        if valid_ids != {int(value) for value in target_ids}:
            raise serializers.ValidationError({"target_product_ids": "指定商品中存在停用、非库存或无效商品。"})
        return attrs

    def create(self, validated_data):
        return InventoryCount.objects.create(created_by=self.context["request"].user, **validated_data)


class InventoryCountScopePreviewSerializer(serializers.Serializer):
    location = serializers.PrimaryKeyRelatedField(queryset=InventoryLocation.objects.filter(active=True))
    zone = serializers.PrimaryKeyRelatedField(queryset=WarehouseZone.objects.filter(active=True), allow_null=True, required=False)
    storage_bin = serializers.PrimaryKeyRelatedField(queryset=StorageBin.objects.filter(active=True), allow_null=True, required=False)
    category = serializers.PrimaryKeyRelatedField(queryset=ProductCategory.objects.all(), allow_null=True, required=False)
    target_product_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=True, required=False, default=list,
    )
    product_tokens = serializers.ListField(
        child=serializers.CharField(max_length=160, trim_whitespace=True), allow_empty=True, required=False, default=list,
    )
    workload_limit = serializers.IntegerField(min_value=1, max_value=500, required=False, default=100)

    def validate(self, attrs):
        location = attrs["location"]
        if location.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
            raise serializers.ValidationError({"location": "盘点范围只能选择内部仓库或冻结隔离库位。"})
        zone = attrs.get("zone")
        storage_bin = attrs.get("storage_bin")
        if zone and zone.location_id != location.pk:
            raise serializers.ValidationError({"zone": "所选仓区不属于盘点仓库。"})
        if storage_bin and storage_bin.zone.location_id != location.pk:
            raise serializers.ValidationError({"storage_bin": "所选库位不属于盘点仓库。"})
        if zone and storage_bin and storage_bin.zone_id != zone.pk:
            raise serializers.ValidationError({"storage_bin": "所选库位不属于盘点仓区。"})
        target_ids = attrs.get("target_product_ids") or []
        if len(target_ids) != len(set(target_ids)):
            raise serializers.ValidationError({"target_product_ids": "指定商品不能重复。"})
        valid_ids = set(Product.objects.filter(pk__in=target_ids, active=True, no_stock=False).values_list("pk", flat=True))
        if valid_ids != set(target_ids):
            raise serializers.ValidationError({"target_product_ids": "指定商品中存在停用、非库存或无效商品。"})
        return attrs


class InventoryCountLineUpdateSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    counted_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0, required=False)
    recount_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=0, required=False)
    recount_reason = serializers.CharField(max_length=500, allow_blank=True, required=False, trim_whitespace=True)
    variance_reason = serializers.CharField(max_length=500, allow_blank=True, required=False, trim_whitespace=True)


class InventoryCountLinesSerializer(serializers.Serializer):
    lines = InventoryCountLineUpdateSerializer(many=True, allow_empty=False)


class InventoryCountAddProductSerializer(serializers.Serializer):
    sku = serializers.CharField(max_length=120, trim_whitespace=True)
    storage_bin = serializers.PrimaryKeyRelatedField(
        queryset=StorageBin.objects.filter(active=True), required=False, allow_null=True,
    )


class InventoryCountCancelSerializer(serializers.Serializer):
    reason = serializers.CharField(min_length=3, max_length=500, trim_whitespace=True)


class ProductScanSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=160, trim_whitespace=True)


class InventoryTransferLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)

    class Meta:
        model = InventoryTransferLine
        fields = "__all__"
        read_only_fields = ["transfer", "movement"]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class InventoryTransferSerializer(serializers.ModelSerializer):
    lines = InventoryTransferLineSerializer(many=True)
    source_code = serializers.CharField(source="source_location.code", read_only=True)
    destination_code = serializers.CharField(source="destination_location.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = InventoryTransfer
        fields = "__all__"
        read_only_fields = [
            "status", "confirmed_at", "completed_at", "cancelled_at", "created_by",
            "confirmed_by", "completed_by", "cancelled_by",
        ]

    def validate(self, attrs):
        source = attrs.get("source_location", getattr(self.instance, "source_location", None))
        destination = attrs.get("destination_location", getattr(self.instance, "destination_location", None))
        if source and destination and source.pk == destination.pk:
            raise serializers.ValidationError("来源库位与目标库位不能相同。")
        for location in [source, destination]:
            if location and location.kind not in [InventoryLocation.Kind.INTERNAL, InventoryLocation.Kind.QUARANTINE]:
                raise serializers.ValidationError("调拨库位必须是内部仓库或隔离库位。")
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        item = InventoryTransfer.objects.create(created_by=self.context["request"].user, **validated_data)
        InventoryTransferLine.objects.bulk_create([
            InventoryTransferLine(transfer=item, **line) for line in lines
        ])
        return item

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != InventoryTransfer.Status.DRAFT:
            raise serializers.ValidationError("只有草稿调拨单可以修改。")
        lines = validated_data.pop("lines", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            InventoryTransferLine.objects.bulk_create([
                InventoryTransferLine(transfer=instance, **line) for line in lines
            ])
        return instance


class InventoryHoldLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    remaining_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    product_image = serializers.SerializerMethodField()

    def get_product_image(self, obj):
        return product_image_url(obj.product)

    class Meta:
        model = InventoryHoldLine
        fields = "__all__"
        read_only_fields = ["hold", "released_quantity", "freeze_movement"]

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        return attrs


class InventoryHoldReleaseLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="hold_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="hold_line.product.name_zh", read_only=True)

    class Meta:
        model = InventoryHoldReleaseLine
        fields = "__all__"
        read_only_fields = ["release", "movement"]


class InventoryHoldReleaseSerializer(serializers.ModelSerializer):
    lines = InventoryHoldReleaseLineSerializer(many=True, read_only=True)
    disposition_label = serializers.CharField(source="get_disposition_display", read_only=True)
    destination_code = serializers.CharField(source="destination_location.code", read_only=True)

    class Meta:
        model = InventoryHoldRelease
        fields = "__all__"


class InventoryHoldSerializer(serializers.ModelSerializer):
    lines = InventoryHoldLineSerializer(many=True)
    releases = InventoryHoldReleaseSerializer(many=True, read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    reason_label = serializers.CharField(source="get_reason_code_display", read_only=True)
    severity_label = serializers.CharField(source="get_severity_display", read_only=True)
    source_code = serializers.CharField(source="source_location.code", read_only=True)
    quarantine_code = serializers.CharField(source="quarantine_location.code", read_only=True)

    class Meta:
        model = InventoryHold
        fields = "__all__"
        read_only_fields = ["status", "activated_at", "closed_at", "cancelled_at", "created_by", "activated_by", "closed_by", "cancelled_by"]

    def validate(self, attrs):
        source = attrs.get("source_location", getattr(self.instance, "source_location", None))
        quarantine = attrs.get("quarantine_location", getattr(self.instance, "quarantine_location", None))
        if source and source.kind != InventoryLocation.Kind.INTERNAL:
            raise serializers.ValidationError({"source_location": "冻结来源必须是内部仓库。"})
        if quarantine and quarantine.kind != InventoryLocation.Kind.QUARANTINE:
            raise serializers.ValidationError({"quarantine_location": "冻结目标必须是隔离库位。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        item = InventoryHold.objects.create(created_by=self.context["request"].user, **validated_data)
        InventoryHoldLine.objects.bulk_create([InventoryHoldLine(hold=item, **line) for line in lines])
        return item

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != InventoryHold.Status.DRAFT:
            raise serializers.ValidationError("只有草稿冻结单可以修改。")
        lines = validated_data.pop("lines", None)
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            InventoryHoldLine.objects.bulk_create([InventoryHoldLine(hold=instance, **line) for line in lines])
        return instance


class InventoryHoldReleaseInputSerializer(serializers.Serializer):
    number = serializers.CharField(max_length=40)
    disposition = serializers.ChoiceField(choices=InventoryHoldRelease.Disposition.choices)
    destination_location = serializers.PrimaryKeyRelatedField(queryset=InventoryLocation.objects.filter(active=True))
    notes = serializers.CharField(required=False, allow_blank=True)
    lines = serializers.ListField(child=serializers.DictField(), allow_empty=False)

    def validate_lines(self, lines):
        normalized = []
        for line in lines:
            try:
                line_id = int(line.get("hold_line"))
                quantity = Decimal(str(line.get("quantity")))
            except (TypeError, ValueError, ArithmeticError):
                raise serializers.ValidationError("解冻明细格式不正确。")
            if quantity <= 0:
                raise serializers.ValidationError("解冻数量必须大于零。")
            normalized.append({"hold_line": line_id, "quantity": quantity})
        return normalized


class SalesReturnInspectionSerializer(serializers.Serializer):
    lines = serializers.ListField(child=serializers.DictField(), allow_empty=False)


class SalesReturnRefundSerializer(serializers.Serializer):
    refund_status = serializers.ChoiceField(choices=SalesReturn.RefundStatus.choices)
    platform_refund_number = serializers.CharField(required=False, allow_blank=True, max_length=100)
    refund_amount = serializers.DecimalField(required=False, max_digits=16, decimal_places=2, min_value=0)


class SalesReturnDispositionApprovalSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=SalesReturnDisposition.Decision.choices, required=False)
    destination_location = serializers.PrimaryKeyRelatedField(queryset=InventoryLocation.objects.filter(active=True))
    notes = serializers.CharField(required=False, allow_blank=True)


class SalesReturnDispositionSerializer(serializers.ModelSerializer):
    classification_label = serializers.CharField(source="get_classification_display", read_only=True)
    decision_label = serializers.CharField(source="get_decision_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    sku = serializers.CharField(source="return_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="return_line.product.name_zh", read_only=True)
    source_code = serializers.CharField(source="source_location.code", read_only=True)
    destination_code = serializers.CharField(source="destination_location.code", read_only=True)

    class Meta:
        model = SalesReturnDisposition
        fields = "__all__"
        read_only_fields = [
            "sales_return", "return_line", "classification", "quantity", "source_location", "status",
            "requested_by", "approved_by", "approved_at", "executed_by", "executed_at", "movement",
        ]


class SalesReturnLineSerializer(serializers.ModelSerializer):
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    invoice_line_number = serializers.CharField(source="invoice_line.invoice.number", read_only=True)
    delivery_note_number = serializers.CharField(source="delivery_note_line.delivery_note.number", read_only=True)
    product_image = serializers.SerializerMethodField()

    def get_product_image(self, obj):
        return product_image_url(obj.product)

    class Meta:
        model = SalesReturnLine
        fields = "__all__"
        read_only_fields = ["sales_return", "good_movement", "damaged_movement"]

    def validate(self, attrs):
        quantity = attrs.get("quantity", getattr(self.instance, "quantity", 0))
        classification_fields = ["good_quantity", "damaged_quantity", "repackage_quantity", "repair_quantity", "scrap_quantity", "supplier_return_quantity"]
        classified = sum(attrs.get(field, getattr(self.instance, field, 0)) for field in classification_fields)
        if classified > quantity:
            raise serializers.ValidationError("质检分类数量之和不能超过退货数量。")
        product = attrs.get("product", getattr(self.instance, "product", None))
        error = validate_product_quantity(product, quantity)
        if error:
            raise serializers.ValidationError(error)
        invoice_line = attrs.get("invoice_line", getattr(self.instance, "invoice_line", None))
        delivery_line = attrs.get("delivery_note_line", getattr(self.instance, "delivery_note_line", None))
        if product and invoice_line and invoice_line.product_id != product.id:
            raise serializers.ValidationError("退货商品与原发票行商品不一致。")
        if delivery_line and product and delivery_line.product_id != product.id:
            raise serializers.ValidationError("退货商品与原DDT行商品不一致。")
        original_sold = attrs.get("original_sold_quantity", getattr(self.instance, "original_sold_quantity", None))
        if original_sold is not None and quantity > original_sold:
            raise serializers.ValidationError("退货数量不能超过外部订单原售数量。")
        return attrs


class SalesReturnSerializer(serializers.ModelSerializer):
    lines = SalesReturnLineSerializer(many=True)
    dispositions = SalesReturnDispositionSerializer(many=True, read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    order_number = serializers.CharField(source="sales_order.number", read_only=True)
    invoice_number = serializers.CharField(source="sales_invoice.number", read_only=True)
    delivery_note_number = serializers.CharField(source="delivery_note.number", read_only=True)
    destination_code = serializers.CharField(source="destination_location.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    credit_note = serializers.SerializerMethodField()
    credit_note_number = serializers.SerializerMethodField()
    credit_note_status = serializers.SerializerMethodField()
    credit_note_status_label = serializers.SerializerMethodField()

    class Meta:
        model = SalesReturn
        fields = "__all__"
        read_only_fields = [
            "status", "approved_at", "received_at", "inspected_at", "completed_at", "cancelled_at", "created_by",
            "approved_by", "received_by", "inspected_by", "completed_by", "cancelled_by",
        ]

    def get_credit_note(self, obj):
        return getattr(getattr(obj, "credit_note", None), "id", None)

    def get_credit_note_number(self, obj):
        return getattr(getattr(obj, "credit_note", None), "number", "")

    def get_credit_note_status(self, obj):
        return getattr(getattr(obj, "credit_note", None), "status", "")

    def get_credit_note_status_label(self, obj):
        credit_note = getattr(obj, "credit_note", None)
        return credit_note.get_status_display() if credit_note else ""

    def validate(self, attrs):
        customer = attrs.get("customer", getattr(self.instance, "customer", None))
        order = attrs.get("sales_order", getattr(self.instance, "sales_order", None))
        invoice = attrs.get("sales_invoice", getattr(self.instance, "sales_invoice", None))
        delivery_note = attrs.get("delivery_note", getattr(self.instance, "delivery_note", None))
        destination = attrs.get("destination_location", getattr(self.instance, "destination_location", None))
        return_mode = attrs.get("return_mode", getattr(self.instance, "return_mode", SalesReturn.ReturnMode.RETURN_AND_REFUND))
        currency = str(attrs.get("currency", getattr(self.instance, "currency", "EUR"))).upper()
        if currency not in {"EUR", "USD", "CNY"}:
            raise serializers.ValidationError({"currency": "退货币种仅支持 EUR、USD 或 CNY。"})
        attrs["currency"] = currency
        if order and customer and order.customer_id != customer.pk:
            raise serializers.ValidationError("销售订单与退货客户不一致。")
        if return_mode == SalesReturn.ReturnMode.RETURN_AND_REFUND and not destination:
            raise serializers.ValidationError({"destination_location": "退货退款必须选择良品目标仓库。"})
        if return_mode == SalesReturn.ReturnMode.REFUND_ONLY and destination:
            raise serializers.ValidationError({"destination_location": "退款不退货不得选择目标仓库。"})
        if destination and destination.kind != InventoryLocation.Kind.INTERNAL:
            raise serializers.ValidationError("销售退货的良品目标必须是内部仓库。")
        source_type = attrs.get("source_type", getattr(self.instance, "source_type", SalesReturn.SourceType.ERP_INVOICE))
        platform_name = str(attrs.get("platform_name", getattr(self.instance, "platform_name", "")) or "").strip()
        platform_return_number = str(
            attrs.get("platform_return_number", getattr(self.instance, "platform_return_number", "")) or ""
        ).strip()
        attrs["platform_name"] = platform_name
        attrs["platform_return_number"] = platform_return_number
        if platform_return_number:
            duplicate = SalesReturn.objects.filter(
                source_type=source_type,
                platform_name__iexact=platform_name,
                platform_return_number__iexact=platform_return_number,
            )
            if self.instance:
                duplicate = duplicate.exclude(pk=self.instance.pk)
            if duplicate.exists():
                raise serializers.ValidationError({
                    "platform_return_number": "该来源的平台退货号已经登记，不能重复建单。"
                })
        if source_type == SalesReturn.SourceType.ERP_INVOICE and not invoice:
            raise serializers.ValidationError({"sales_invoice": "ERP发票退货必须关联原销售发票。"})
        governed_external_sources = {SalesReturn.SourceType.RETAIL_PLATFORM, SalesReturn.SourceType.STORE_POS}
        if source_type in governed_external_sources and not order:
            raise serializers.ValidationError({"sales_order": "零售平台或门店退货必须选择已导入或已登记的原销售订单，不能自由手填。"})
        if source_type in governed_external_sources and order:
            attrs["platform_order_number"] = order.external_order_id or order.number
        if source_type == SalesReturn.SourceType.MANUAL_EXCEPTION and not attrs.get("platform_order_number", getattr(self.instance, "platform_order_number", "")):
            raise serializers.ValidationError({"platform_order_number": "无票售后特批必须填写可追溯的来源单号。"})
        if invoice and customer and invoice.customer_id != customer.pk:
            raise serializers.ValidationError({"sales_invoice": "原发票与退货客户不一致。"})
        if invoice and invoice.status in ["draft", "cancelled"]:
            raise serializers.ValidationError({"sales_invoice": "只能对已开具的有效发票办理退货。"})
        if invoice and order and invoice.order_id != order.pk:
            raise serializers.ValidationError({"sales_invoice": "原发票不属于所选销售订单。"})
        if delivery_note and order and delivery_note.order_id != order.pk:
            raise serializers.ValidationError({"delivery_note": "原DDT不属于所选销售订单。"})
        for line in attrs.get("lines", []):
            if source_type == SalesReturn.SourceType.ERP_INVOICE and not line.get("invoice_line"):
                raise serializers.ValidationError({"lines": "ERP发票退货明细必须关联原发票行。"})
            if line.get("invoice_line") and invoice and line["invoice_line"].invoice_id != invoice.pk:
                raise serializers.ValidationError({"lines": "退货明细的原发票行不属于所选发票。"})
            if delivery_note and line.get("delivery_note_line") and line["delivery_note_line"].delivery_note_id != delivery_note.pk:
                raise serializers.ValidationError({"lines": "退货明细的原DDT行不属于所选DDT。"})
        self._validate_cumulative_lines(
            customer=customer,
            source_type=source_type,
            platform_order_number=attrs.get("platform_order_number", getattr(self.instance, "platform_order_number", "")),
            lines=attrs.get("lines", []),
            exclude_return_id=getattr(self.instance, "pk", None),
        )
        return attrs

    @staticmethod
    def _validate_cumulative_lines(*, customer, source_type, platform_order_number, lines, exclude_return_id=None, lock=False):
        if not lines:
            return
        if lock and customer:
            from catalog.models import Customer
            Customer.objects.select_for_update().get(pk=customer.pk)
        base = SalesReturnLine.objects.exclude(sales_return__status=SalesReturn.Status.CANCELLED)
        if exclude_return_id:
            base = base.exclude(sales_return_id=exclude_return_id)
        if source_type == SalesReturn.SourceType.ERP_INVOICE:
            invoice_lines = [line.get("invoice_line") for line in lines]
            if any(line is None for line in invoice_lines):
                raise serializers.ValidationError({"lines": "ERP发票退货明细必须关联原发票行。"})
            ids = [line.pk for line in invoice_lines]
            if len(ids) != len(set(ids)):
                raise serializers.ValidationError({"lines": "同一张退货单不能重复引用同一发票行。"})
            if lock:
                from sales.models import SalesInvoiceLine
                list(SalesInvoiceLine.objects.select_for_update().filter(pk__in=ids).values_list("pk", flat=True))
            for row, invoice_line in zip(lines, invoice_lines):
                returned = base.filter(invoice_line=invoice_line).aggregate(total=Sum("quantity"))["total"] or Decimal("0")
                if returned + row["quantity"] > invoice_line.quantity:
                    raise serializers.ValidationError({
                        "lines": f"{invoice_line.product.sku} 累计退货不能超过原发票数量 {invoice_line.quantity}；已登记 {returned}。"
                    })
            return
        if not customer or not str(platform_order_number or "").strip():
            return
        seen = set()
        for row in lines:
            reference = str(row.get("external_line_reference") or "").strip()
            original_sold = row.get("original_sold_quantity")
            if not reference:
                raise serializers.ValidationError({"lines": "外部订单退货每行必须填写外部行号或明细标识。"})
            if original_sold is None or original_sold <= 0:
                raise serializers.ValidationError({"lines": "外部订单退货每行必须填写大于零的原售数量。"})
            key = (row["product"].pk, reference)
            if key in seen:
                raise serializers.ValidationError({"lines": "同一张退货单不能重复填写相同商品和外部行号。"})
            seen.add(key)
            existing = base.filter(
                sales_return__customer=customer,
                sales_return__source_type=source_type,
                sales_return__platform_order_number=platform_order_number,
                product=row["product"],
                external_line_reference=reference,
            )
            if lock:
                list(existing.select_for_update().values_list("pk", flat=True))
            returned = existing.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
            if returned + row["quantity"] > original_sold:
                raise serializers.ValidationError({
                    "lines": f"外部行 {reference} 累计退货不能超过原售数量 {original_sold}；已登记 {returned}。"
                })

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        self._validate_cumulative_lines(
            customer=validated_data.get("customer"),
            source_type=validated_data.get("source_type", SalesReturn.SourceType.ERP_INVOICE),
            platform_order_number=validated_data.get("platform_order_number", ""),
            lines=lines,
            lock=True,
        )
        if not validated_data.get("authorization_number"):
            validated_data["authorization_number"] = f"RMA-{validated_data['number']}"
        item = SalesReturn.objects.create(created_by=self.context["request"].user, **validated_data)
        SalesReturnLine.objects.bulk_create([SalesReturnLine(sales_return=item, **line) for line in lines])
        return item

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status != SalesReturn.Status.DRAFT:
            raise serializers.ValidationError("只有草稿退货单可以修改。")
        lines = validated_data.pop("lines", None)
        if lines is not None:
            self._validate_cumulative_lines(
                customer=validated_data.get("customer", instance.customer),
                source_type=validated_data.get("source_type", instance.source_type),
                platform_order_number=validated_data.get("platform_order_number", instance.platform_order_number),
                lines=lines,
                exclude_return_id=instance.pk,
                lock=True,
            )
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            SalesReturnLine.objects.bulk_create([
                SalesReturnLine(sales_return=instance, **line) for line in lines
            ])
        return instance


class InventoryReservationSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="order_line.product.sku", read_only=True)
    order_number = serializers.CharField(source="order_line.order.number", read_only=True)

    class Meta:
        model = InventoryReservation
        fields = "__all__"
        read_only_fields = ["order_line", "location", "quantity", "status"]


class PickingLineSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(read_only=True)
    sku = serializers.CharField(source="product.sku", read_only=True)
    source_reference = serializers.CharField(source="product.source_reference", read_only=True)
    ean = serializers.CharField(source="product.ean", read_only=True)
    product_name = serializers.CharField(source="product.name_zh", read_only=True)
    base_uom = serializers.CharField(source="product.base_uom", read_only=True)
    units_per_case = serializers.IntegerField(source="product.units_per_case", read_only=True)
    product_image = serializers.SerializerMethodField()
    bin_code = serializers.CharField(source="storage_bin.code", read_only=True, allow_null=True)
    zone_code = serializers.CharField(source="storage_bin.zone.code", read_only=True, allow_null=True)
    exception_label = serializers.CharField(source="get_exception_code_display", read_only=True)
    requires_lot_tracking = serializers.BooleanField(source="product.requires_lot_tracking", read_only=True)
    requires_expiry_date = serializers.BooleanField(source="product.requires_expiry_date", read_only=True)

    def get_product_image(self, obj):
        product = obj.product
        if not product.uploaded_image and (product.source_system != "panda" or not product.source_id):
            return ""
        version = int(product.updated_at.timestamp()) if product.updated_at else 0
        return f"/api/v1/products/{product.pk}/image/?v={version}"

    class Meta:
        model = PickingLine
        fields = "__all__"
        read_only_fields = ["picking_list", "order_line", "product", "requested_quantity"]


class PickingListSerializer(serializers.ModelSerializer):
    lines = PickingLineSerializer(many=True, read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    customer_name = serializers.CharField(source="order.customer.name", read_only=True)
    customer_code = serializers.CharField(source="order.customer.code", read_only=True)
    customer_po = serializers.CharField(source="order.customer_po", read_only=True)
    requested_delivery_date = serializers.DateField(source="order.requested_delivery_date", read_only=True)
    shipping_address = serializers.CharField(source="order.shipping_address", read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    started_by_name = serializers.CharField(source="started_by.username", read_only=True, allow_null=True)
    completed_by_name = serializers.CharField(source="completed_by.username", read_only=True, allow_null=True)
    delivery_note_id = serializers.IntegerField(source="delivery_note.id", read_only=True, allow_null=True)
    delivery_note_number = serializers.CharField(source="delivery_note.number", read_only=True, allow_null=True)
    delivery_note_status = serializers.CharField(source="delivery_note.status", read_only=True, allow_null=True)
    line_count = serializers.IntegerField(source="lines.count", read_only=True)
    requested_total = serializers.SerializerMethodField()
    picked_total = serializers.SerializerMethodField()
    progress_percent = serializers.SerializerMethodField()
    wave_number = serializers.CharField(source="wave.number", read_only=True, allow_null=True)

    class Meta:
        model = PickingList
        fields = "__all__"

    def get_requested_total(self, obj):
        return sum((line.requested_quantity for line in obj.lines.all()), 0)

    def get_picked_total(self, obj):
        return sum((line.picked_quantity for line in obj.lines.all()), 0)

    def get_progress_percent(self, obj):
        requested = self.get_requested_total(obj)
        if not requested:
            return 0
        return min(round(self.get_picked_total(obj) / requested * 100, 1), 100)


class PickingWaveSerializer(serializers.ModelSerializer):
    picking_list_ids = serializers.ListField(
        child=serializers.IntegerField(), write_only=True, required=False, allow_empty=False
    )
    picking_lists = PickingListSerializer(many=True, read_only=True)
    location_code = serializers.CharField(source="location.code", read_only=True)
    assigned_to_name = serializers.CharField(source="assigned_to.username", read_only=True, allow_null=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    strategy_label = serializers.CharField(source="get_strategy_display", read_only=True)
    route = serializers.SerializerMethodField()
    order_count = serializers.IntegerField(source="picking_lists.count", read_only=True)

    class Meta:
        model = PickingWave
        fields = "__all__"
        read_only_fields = ["status", "started_at", "completed_at", "created_by"]

    def validate(self, attrs):
        ids = attrs.get("picking_list_ids", [])
        location = attrs.get("location", getattr(self.instance, "location", None))
        if ids:
            lists = list(PickingList.objects.filter(pk__in=ids).select_related("location", "wave"))
            if len(lists) != len(set(ids)):
                raise serializers.ValidationError({"picking_list_ids": "部分配货任务不存在。"})
            if any(item.location_id != location.id for item in lists):
                raise serializers.ValidationError({"picking_list_ids": "同一波次只能包含同一仓库的配货任务。"})
            if any(item.status != PickingList.Status.DRAFT for item in lists):
                raise serializers.ValidationError({"picking_list_ids": "只有待配货任务可以加入波次。"})
            if any(item.wave_id and (not self.instance or item.wave_id != self.instance.id) for item in lists):
                raise serializers.ValidationError({"picking_list_ids": "部分任务已经属于其他波次。"})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        ids = validated_data.pop("picking_list_ids", [])
        wave = PickingWave.objects.create(created_by=self.context["request"].user, **validated_data)
        tasks = list(
            PickingList.objects.filter(pk__in=ids).select_related("order")
        )
        if wave.strategy == PickingWave.Strategy.ORDER_PRIORITY:
            tasks.sort(key=lambda item: (
                item.priority,
                item.order.requested_delivery_date.isoformat() if item.order.requested_delivery_date else "9999-12-31",
                item.pk,
            ))
        else:
            tasks.sort(key=lambda item: item.pk)
        for sequence, item in enumerate(tasks, start=1):
            item.wave = wave
            item.wave_sequence = sequence
            item.save(update_fields=["wave", "wave_sequence", "updated_at"])
        return wave

    def get_route(self, obj):
        route = []
        for picking in obj.picking_lists.all():
            for line in picking.lines.all():
                route.append({
                    "picking_list": picking.id,
                    "picking_number": picking.number,
                    "order_number": picking.order.number,
                    "customer_name": picking.order.customer.name,
                    "line_id": line.id,
                    "product": line.product_id,
                    "sku": line.product.sku,
                    "product_name": line.product.name_zh,
                    "requested_quantity": str(line.requested_quantity),
                    "picked_quantity": str(line.picked_quantity),
                    "task_priority": picking.priority,
                    "requested_delivery_date": picking.order.requested_delivery_date.isoformat() if picking.order.requested_delivery_date else None,
                    "wave_sequence": picking.wave_sequence,
                    "bin_code": line.storage_bin.code if line.storage_bin else "",
                    "zone_code": line.storage_bin.zone.code if line.storage_bin else "",
                    "pick_sequence": line.storage_bin.pick_sequence if line.storage_bin else 999999,
                })
        if obj.strategy == PickingWave.Strategy.ORDER_PRIORITY:
            return sorted(route, key=lambda row: (
                row["task_priority"],
                row["requested_delivery_date"] or "9999-12-31",
                row["wave_sequence"],
                row["line_id"],
            ))
        return sorted(route, key=lambda row: (row["pick_sequence"], row["zone_code"], row["bin_code"], row["sku"]))


class PickingBackorderSerializer(serializers.ModelSerializer):
    order_number = serializers.CharField(source="order_line.order.number", read_only=True)
    customer_name = serializers.CharField(source="order_line.order.customer.name", read_only=True)
    sku = serializers.CharField(source="order_line.product.sku", read_only=True)
    product_name = serializers.CharField(source="order_line.product.name_zh", read_only=True)
    picking_number = serializers.CharField(source="source_picking_line.picking_list.number", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    release_picking_number = serializers.CharField(source="release_picking.number", read_only=True, allow_null=True)
    customer_code = serializers.CharField(source="order_line.order.customer.code", read_only=True)
    requested_delivery_date = serializers.DateField(source="order_line.order.requested_delivery_date", read_only=True)
    warehouse_id = serializers.IntegerField(source="source_picking_line.picking_list.location_id", read_only=True)
    warehouse_code = serializers.CharField(source="source_picking_line.picking_list.location.code", read_only=True)
    sales_owner_name = serializers.CharField(source="order_line.order.sales_owner.username", read_only=True, allow_null=True)

    class Meta:
        model = PickingBackorder
        fields = "__all__"
        read_only_fields = [
            "number", "order_line", "source_picking_line", "quantity", "reason_code", "reason",
            "release_picking", "resolved_at", "resolved_by", "completed_at",
        ]


class PickingLineUpdateSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    picked_quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0"))
    lot_code = serializers.CharField(max_length=80, allow_blank=True, required=False)
    expiry_date = serializers.DateField(allow_null=True, required=False)
    storage_bin = serializers.PrimaryKeyRelatedField(
        queryset=StorageBin.objects.filter(active=True), allow_null=True, required=False
    )
    exception_code = serializers.ChoiceField(
        choices=PickingLine.ExceptionCode.choices, allow_blank=True, required=False
    )
    exception_note = serializers.CharField(max_length=255, allow_blank=True, required=False)


class PickingLinesUpdateSerializer(serializers.Serializer):
    lines = PickingLineUpdateSerializer(many=True, allow_empty=False)

    def validate_lines(self, value):
        ids = [item["id"] for item in value]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError("配货明细不能重复。")
        product_by_line = {
            line.pk: line.order_line.product
            for line in PickingLine.objects.filter(pk__in=ids).select_related("order_line__product")
        }
        for item in value:
            product = product_by_line.get(item["id"])
            error = validate_product_quantity(product, item["picked_quantity"], field_name="picked_quantity")
            if error:
                raise serializers.ValidationError({item["id"]: error})
        return value


class PickingScanSerializer(serializers.Serializer):
    line_id = serializers.IntegerField()
    token = serializers.CharField(max_length=120)
    bin_code = serializers.CharField(max_length=120, allow_blank=True, required=False)
    quantity = serializers.DecimalField(
        max_digits=14, decimal_places=3, min_value=Decimal("0.001"), default=Decimal("1")
    )

    def validate(self, attrs):
        line = PickingLine.objects.filter(pk=attrs["line_id"]).select_related("order_line__product").first()
        if line:
            error = validate_product_quantity(line.order_line.product, attrs["quantity"])
            if error:
                raise serializers.ValidationError(error)
        return attrs


class PickingCompleteSerializer(serializers.Serializer):
    delivery_note_number = serializers.CharField(max_length=40)
    issue_date = serializers.DateField(required=False)


class InventoryAutomationRuleSerializer(serializers.ModelSerializer):
    def validate_config(self, value):
        import json
        if isinstance(value, str):
            try:
                value = json.loads(value or "{}")
            except json.JSONDecodeError as exc:
                raise serializers.ValidationError("参数 JSON 格式不正确。") from exc
        if not isinstance(value, dict):
            raise serializers.ValidationError("参数必须是 JSON 对象。")
        return value

    class Meta:
        model = InventoryAutomationRule
        fields = "__all__"
        read_only_fields = ["last_run_at", "last_result"]


class InventoryAgingRebuildBatchSerializer(serializers.ModelSerializer):
    class Meta:
        model = InventoryAgingRebuildBatch
        fields = "__all__"
        read_only_fields = ["number", "status", "changes", "comparison", "created_by", "applied_by", "rolled_back_by", "applied_at", "rolled_back_at"]
