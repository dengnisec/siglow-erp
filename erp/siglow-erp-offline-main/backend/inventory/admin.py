from django.contrib import admin
from .models import (
    InventoryHold, InventoryHoldLine, InventoryHoldRelease, InventoryHoldReleaseLine,
    InventoryLocation, InventoryReservation, PickingLine, PickingList, SafetyStockRule,
    SalesReturn, SalesReturnLine, SalesReturnDisposition, StockMovement,
)

admin.site.register([
    InventoryLocation, StockMovement, InventoryReservation, SafetyStockRule, PickingList, PickingLine,
    InventoryHold, InventoryHoldLine, InventoryHoldRelease, InventoryHoldReleaseLine,
    SalesReturn, SalesReturnLine, SalesReturnDisposition,
])
