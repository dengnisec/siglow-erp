# POSPanda API Catalog

Source: UTF-16 strings in `KaolaStd.Api.dll` / `KaolaStd.Models.dll` / `KaolaStd.Services.dll` — **`static assembly`**.  
HTTP verbs: **`inferred / unverified`** (client uses `RestPostAsync` / `QueryAsync` style).  
No path below was live-called for write purposes in this research.

## Probe allowlist (Phase 1.2)

Capture-confirmed Stage reads/auth (all **POST** in SAZ):

| Path | Role | Write? |
|------|------|--------|
| `Api/User/V2/SignIn` | Auth | Auth (live signed BLOCKED) |
| `Api/Version/V1/Get` | Version | Read |
| `Api/DeliveryNote/V2/Query` | Delivery notes | Read |
| `Api/ProductHistory/V1/Query` | Product history | Read |
| `Api/Ticket/V4/Query` | Tickets | Read |
| `Api/Sync/V1/Request` | Sync handshake | Read-ish |
| `Api/Sync/V1/GetDatas` | Sync pages | Read |
| `Api/Report/V1/Query` | Report | Read |
| `Api/Promotion/V1/Query` | Promotion | Read |
| `Api/PromotionCampaign/V1/Query` | Campaign | Read |

Static-confirmed reads (**DTO known; Backstage wire may use Sync instead**):

| Path | Role | Notes |
|------|------|-------|
| `Api/Product/V2/Query` | Products | **static_confirmed; runtime_not_observed; not_required_for_v1** |
| `Api/SalesOrder/V1/Query` | Sales orders | Api.dll |
| `Api/ProductStockReport/V1/Get` | Stock report | Api.dll |
| `Api/SalesOrderDraft/V1/Query` | SO drafts | Api.dll |
| `Api/SalesOrderDraft/V1/QueryPagination` | SO draft pages | Exists |
| `Api/ProductLotMovements/V1/Query` | Lot movements | Batch/lot read |
| `Api/Position/V1/Query` | Positions | Optional |
| `Api/Sync/V1/Request` | Sync handshake | **v1 product dirty-check** |
| `Api/Sync/V1/GetDatas` | Sync download | **v1 product payload (Entity 1000)** |

### Paths that do **not** exist / not required for v1

| Path | Result |
|------|--------|
| `Api/Product/V2/QueryPagination` | **Not found**; **not_required_for_v1** |
| `Api/SalesOrder/V1/QueryPagination` | **Not found** |
| `Api/Warehouse/*` | **Not found** — warehouse ≈ `Store` |

Seen in SAZ but **never allowlisted**: `Api/Product/V2/InsertOrUpdate`, `Api/Customer/V1/InsertOrUpdate`.

Detail: `09-runtime-endpoints.md`.

## Permanent deny

| Path | Policy |
|------|--------|
| `Api/Debug/V1/SqlExecution` | Hard deny forever |
| Any path whose final segment matches deny verbs below | Default deny |

Deny verb fragments: `Insert`, `InsertOrUpdate`, `Update`, `Upsert`, `Delete`, `Action`, `Convert`, `Complete`, `Confirm`, `Post`, `SqlExecution`, plus create/import/upload-style mutations when classifying.

## Full path list (185)

```text
Api/AwsCredential/V1/Query
Api/CategoryPromotion/V1/InsertOrUpdate
Api/ClientInfo/V1/Query
Api/Company/V1/Query
Api/Customer/V1/GetInitialCoupon
Api/Customer/V1/InsertOrUpdate
Api/Customer/V1/PointToMoney
Api/Customer/V1/Query
Api/CustomerCategory/V1/InsertOrUpdate
Api/CustomerCategory/V1/Query
Api/CustomerExtesionVariety/V1/Query
Api/CustomerExtesionVariety/V1/Request
Api/CustomerPointExchangeRule/V1/InsertOrUpdate
Api/CustomerPointExchangeRule/V1/Query
Api/CustomerPointExchangeTicket/V1/InsertOrUpdate
Api/CustomerPointRule/V1/InsertOrUpdate
Api/DamagedItem/V1/InsertOrUpdate
Api/DamagedItem/V1/Query
Api/Debug/V1/SqlExecution
Api/DeliveryNote/V1/Query
Api/DeliveryNote/V1/Update
Api/DeliveryNote/V2/InsertOrUpdate
Api/DeliveryNote/V2/Query
Api/DeliveryNoteItem/V1/QueryPagination
Api/DeviceBrand/V1/InsertOrUpdate
Api/DeviceBrand/V1/Query
Api/DeviceInfo/V1/InsertOrUpdate
Api/DeviceInfo/V1/Query
Api/DeviceModel/V1/InsertOrUpdate
Api/DeviceModel/V1/Query
Api/Employee/V1/InsertOrUpdate
Api/Employee/V1/Query
Api/GeneralSetting/V1/InsertOrUpdate
Api/GeneralSetting/V1/Query
Api/HangOrder/V1/Get
Api/HangOrder/V1/InsertOrUpdate
Api/HangOrder/V1/Put
Api/HangOrder/V1/Query
Api/HangOrder/V2/Query
Api/HangOrder/V2/Upload
Api/InventoryItem/V1/Insert
Api/Invoice/V1/SalesInvoice
Api/InvoiceCustomer/V1/InsertOrUpdate
Api/InvoiceCustomer/V1/Query
Api/MediaClient/V1/Get
Api/MediaClient/V1/InsertOrUpdate
Api/MediaClient/V1/Query
Api/MediaClientRule/V1/InsertOrUpdate
Api/MediaClientRule/V1/Query
Api/Migration/V1/Migration
Api/OpenApiClient/V1/Get
Api/OrganizeNote/V1/InsertOrUpdate
Api/OrganizeNote/V1/Query
Api/OutboundItem/V1/QueryPagination
Api/OutboundItem/V2/QueryPagination
Api/OutboundNote/V1/Convert
Api/OutboundNote/V1/InsertOrUpdate
Api/OutboundNote/V1/Query
Api/PackingNote/V1/InsertOrUpdate
Api/PackingNote/V1/Query
Api/PaymentMethod/V1/InsertOrUpdate
Api/PDMedia/V1/InsertOrUpdate
Api/PickingNote/V1/Generate
Api/PickingNote/V1/InsertOrUpdate
Api/PickingNote/V1/Query
Api/PickingOrder/V1/Action
Api/PickingOrder/V1/ActionGzip
Api/PickingOrder/V1/Create
Api/PickingOrder/V1/Query
Api/PickingOrder/V1/QueryPagination
Api/Position/V1/InsertOrUpdate
Api/Position/V1/Query
Api/PosNote/V1/InsertOrUpdate
Api/PosNote/V1/Query
Api/PospalSync/V1/Get
Api/PosQuickMenu/V1/InsertOrUpdate
Api/PrintLabelTemplate/V1/InsertOrUpdate
Api/Product/V2/InsertOrUpdate
Api/Product/V2/Query
Api/ProductAttribute/V1/InsertOrUpdate
Api/ProductCategory/V1/InsertOrUpdate
Api/ProductHistory/V1/Query
Api/ProductImage/V1/InsertOrUpdate
Api/ProductInfoDetail/V1/Query
Api/ProductLot/V1/InsertOrUpdate
Api/ProductLoteItem/V1/InsertOrUpdate
Api/ProductLotMovements/V1/Query
Api/ProductPrice/V1/Query
Api/ProductPrice/V1/Update
Api/ProductPromotion/V2/InsertOrUpdate
Api/ProductStockReport/V1/Get
Api/ProductStockVariety/V1/Insert
Api/ProductStockVariety/V1/Query
Api/ProductTaxType/V1/InsertOrUpdate
Api/Promotion/V1/InsertOrUpdate
Api/Promotion/V1/Query
Api/Promotion/V1/Query2
Api/Promotion/V1/Validate
Api/PromotionCampaign/V1/InsertOrUpdate
Api/PromotionCampaign/V1/Query
Api/ReceivingNote/V1/InsertOrUpdate
Api/RechargeCard/V1/Query
Api/RechargeCard/V1/Recharge
Api/RechargeCard/V1/Update
Api/RechargeCard/V1/Variety
Api/RechargeCard/V2/InsertOrUpdate
Api/RechargeCard/V2/Query
Api/RechargeCardVariety/V1/Query
Api/RechargeRule/V1/InsertOrUpdate
Api/RechargeRule/V1/Query
Api/Replenish/V1/Query
Api/ReplenishItem/V1/InsertOrUpdate
Api/ReplenishNote/V1/InsertOrUpdate
Api/ReplenishNote/V1/Query
Api/Report/V1/Query
Api/SalesBudget/V1/Import
Api/SalesBudget/V1/InsertOrUpdate
Api/SalesBudget/V1/Query
Api/SalesInvoice/V1/Query
Api/SalesInvoice/V2/Query
Api/SalesInvoice/V3/InsertOrUpdate
Api/SalesInvoice/V3/Update
Api/SalesInvoice/V4/InsertOrUpdate
Api/SalesInvoiceProfile/V1/InsertOrUpdate
Api/SalesInvoiceProfile/V1/Query
Api/SalesInvoiceSequence/V1/InsertOrUpdate
Api/SalesOrder/V1/Import
Api/SalesOrder/V1/InsertOrUpdate
Api/SalesOrder/V1/Query
Api/SalesOrder/V1/Update
Api/SalesOrderDraft/V1/ConvertToSalesOrder
Api/SalesOrderDraft/V1/InsertOrUpdate
Api/SalesOrderDraft/V1/Query
Api/SalesOrderDraft/V1/QueryPagination
Api/SalesOrderDraftInfo/V1/Get
Api/SellPriceDecimalRule/V1/InsertOrUpdate
Api/SellPriceMarginRule/V1/InsertOrUpdate
Api/SepecialCode/V1/Execute
Api/Service/V1/InsertOrUpdate
Api/Service/V1/Query
Api/Settlement/V1/Action
Api/SettlementSession/V1/Query
Api/SharedSetting/V1/InsertOrUpdate
Api/SharedSetting/V1/Query
Api/SignInInfo/V1/Query
Api/StocktakeDetail/V1/QueryPagination
Api/StocktakeDetail/V1/Upsert
Api/StocktakeItem/V1/QueryPagination
Api/StocktakeItem/V1/Upsert
Api/StocktakeSheet/V1/Upsert
Api/StocktakeTask/V1/Action
Api/StocktakeTask/V1/Query
Api/StocktakeTask/V1/QueryPagination
Api/StocktakeTask/V1/Upsert
Api/Supplier/V1/InsertOrUpdate
Api/Supplier/V1/Query
Api/Sync/V1/GetDatas
Api/Sync/V1/GetDatasByVersion
Api/Sync/V1/Request
Api/Ticket/V1/BatchUpdate
Api/Ticket/V1/Checkout
Api/Ticket/V1/InsertOrUpdate
Api/Ticket/V1/Query
Api/Ticket/V1/Update
Api/Ticket/V2/InsertOrUpdate
Api/Ticket/V2/Query
Api/Ticket/V3/Query
Api/Ticket/V4/Query
Api/TicketInfo/V1/Query
Api/TicketItem/V1/QueryPagination
Api/TicketReportMonthly/V1/Query
Api/Todo/V1/InsertOrUpdate
Api/Todo/V1/Query
Api/TransferItem/V1/Insert
Api/User/V1/Cancellation
Api/User/V1/GetPasswordVerificationCode
Api/User/V1/PasswordReset
Api/User/V1/Register
Api/User/V1/UpdateInfo
Api/User/V2/SignIn
Api/UserLog/V1/InsertOrUpdate
Api/UserLog/V1/Query
Api/VATReport/V1/Query
Api/Version/V1/Get
Api/Version/V1/InsertOrUpdate
```

## Classification counts (name heuristic only)

| Class | Count | Note |
|-------|-------|------|
| Read-named (Query/Get/…) | ~89 | Not all are safe; allowlist is stricter |
| Write-named | ~95 | Never called by probe |
| Confirmed path strings | 185 | |
