from django.contrib import admin
from .models import (
    FactoryInventoryDocument, FactoryInventoryDocumentLine, FactoryInventorySnapshot,
    InboundImportBatch, InboundImportRow, InboundReceipt, InboundReceiptLine, InboundShipment, InboundShipmentLine,
    PurchaseOrder, PurchaseOrderLine, ReplenishmentLine, ReplenishmentRun,
)

admin.site.register([
    PurchaseOrder, PurchaseOrderLine, InboundShipment, InboundShipmentLine, InboundReceipt, InboundReceiptLine,
    ReplenishmentRun, ReplenishmentLine, InboundImportBatch, InboundImportRow,
    FactoryInventorySnapshot, FactoryInventoryDocument, FactoryInventoryDocumentLine,
])
