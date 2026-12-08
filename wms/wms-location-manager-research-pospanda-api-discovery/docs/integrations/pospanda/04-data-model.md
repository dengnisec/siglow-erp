# POSPanda Data Model (static)

All property lists below are from .NET metadata PropertyMap on `KaolaStd.Models.dll` unless noted — **`static assembly`**.  
JSON wire names may differ (camelCase) — casing **`inferred / unverified`**.

## Authentication DTOs

### SignInRequest
`Item`, `DatabaseInfos`

### SignInResponse
`ErrorCode`, `DatabaseInfos`, `Employee`, `AppVersion`, `Users`, `Stores`, `DataSignature`

### SignInInfo
`Id`, `Account`, `JobNumber`, `IsSuccess`, `FailReason`, `AppVersion`, `ClientAppId`, `AppType`, `DeviceType`, `AppDisplayText`, `Platform`, `DeviceManufacturer`, `DeviceModel`, `DeviceID`, `DeviceVersion`, `SystemDisplayText`, `DeviceName`, `DeviceDisplayText`, `IPAddress`, `CreateDateTime`, `DeviceInfoId`, `DeviceInfo`

### UserInfo
`IsOffLine`, `Account`, `JobNumber`, `Password`, `Employee`

### DatabaseInfo
`Id`, `Account`, `Name`, `Priority`, `UpdateMode`, `CreateDateTime`, `UpdateDateTime`, `RequestVersion`, `Version`, `IsChildDatabase`, `VarietyCount`, `Count`

## Pagination

### PaginationInfo
`PageSize`, `CurrentPage`, `HasMore`, `ContinueToken`

### RequestBodyPagination\`1
`Data`, `PageSize`, `PageIndex`, `ContinueToken`, `UseCursor`

### QueryProductPagedRequest / Response
Request: `GS1Item`, `Label`, `Value`, `IsMultiSelection`, `IsExactMatch`, `SupplierId`, `Supplier`, `SellPositionId`, `Position`, `ProductCategoryId`, `ProductCategory`, `IsIncluideChildren`, `StartUpdateDateTime`, `EndUpdateDateTime`, `PageIndex`, `PageSize`  
Response: `Items`, `PageIndex`, `PageSize`, `TotalCount`, `TotalPages`, `TotalStock`, `TotalCost`, `TotalCostWithoutTax`

### ProductStockReportRequest / Response
Request: `Date`, `PageNumber`, `PageSize`  
Response: `Stocks`, `PageNumber`, `TotalPage`, `PageSize`

## Product

### QueryProductRequest
`IsMultiSelection`, `IsExactMatch`, `IsIncluideChildren`, `Limit`, `GS1Item`, `Label`, `Value`, `SupplierId`, `Supplier`, `SellPositionId`, `Position`, `ProductCategoryId`, `ProductCategory`, `TaxTypeId`, `TaxType`, `StartUpdateDateTime`, `EndUpdateDateTime`, `RetailPriceRange`, `PromotionState`, …  

### QueryProductResponseItem
`Product`, `Prices`

### Product (entity, selected) — static
Business keys: `Reference`, `Barcode` / `Barcodes` / `AttachBarcodes`.  
Also: `Name`, `Description`, `CategoryId`/`Category`, `PackageQuantity`, `CaseQuantity`, `SalesUnit`, `SupplierId`/`Supplier`, `Stock`, `MinStock`/`MaxStock`, `SellPosition`, price/tax/promotion fields, `Lot`.  
**No `Id` / `Version` / `UpdateDateTime` on Product PropertyMap** (numeric `ProductId` still appears as FK on other types).

### ProductInfoDetailRequest / Response
Request: `Account`, `ProductIds`  
Response: `Items`

### UI Product grid columns (local `appsettings.db`) — not API response proof
`Reference`, `Barcode`, `AttachBarcodesDisplayText`, `Name`, `Description`, `Supplier.Name`, `PackageQuantity`, `CaseQuantity`, `Stock.QuantityTotal`, `MinStock`, `MaxStock`, `Category.Name`, `CreateDateTime`, `UpdateDateTime`, …

## SalesOrder

### SalesOrder (entity)
Includes: `Account`, `Source`, `State`, `FulfillmentStatus`, `SettlementState`, `IssueType`, `SerialNumber`, `No`, `Number`, `CustomerId`, `Customer`, `Items`, shipping address fields (`Recipient`, `Address`, `City`, `Province`, `Country`, `PostCode`, `Tel`, `Email`), quantities/amounts (`OrderTotalQuantity`, `ShippedTotalQuantity`, …), `Remark`, `TrackingNumber`, `DocumentDate`, …  
**No `Id` PropertyMap field** — identity via `No`/`Number`/`SerialNumber`/`SourceOrderId`.

### SalesOrderItem
`ProductId`, `Barcode`, `Reference`, `Name`, `OrderQuantity`, `PickedQuantity`, `ShippedQuantity`, `RemainingQuantity`, price/discount fields, `OrderDateTime`, `SourceOrderId`, …

### SalesOrderQueryRequest
`SourceOrderNumbers`, `State`, `States`, `FulfillmentStatuses`, `SettlementStates`, `SalesOrderIssueTypes`, `SettlementId`, `StartDateTime`, `EndDateTime`, `CustomerId`, `Customer`, `Serial`, `Number`, `Value`

### SalesOrderDraft paging
`SalesOrderDraftQueryRequestByPage`: `State`, `Account`, `StartDateTime`, `EndDateTime`, `SearchText`  
Path: `Api/SalesOrderDraft/V1/QueryPagination` (exists). **`Api/SalesOrder/V1/QueryPagination` does not.**

Enum type name: `SalesOrderState` (members not fully dumped).

## Store / Position / Lot

### Store (warehouse analogue)
`IsParent`, `Account`, `DeviceInfos` — **no Warehouse API**.

### Position (location)
`Id`, `Account`, `Code`, `Type`, `Direction`, `ShelfCode`, `HallwayCode`, `Number`, `Floor`, `IsDeleted`, `CanUpdate`, `Remark`, `Version`, `CreateDateTime`, `UpdateDateTime`

### ProductLot / ProductLotItem (batch)
Lot: `Type`, `Product`, `Items`  
Item: `IsUnique`, `SerialNumber`, `ExpiryDate`, `ProductId`, `Product`, `DisplayPurchasePrice`, `Quantity`, `DisplayText`  
Movements request: `Account`, `StartDate`, `EndDate`, `ProductId`, `LotNumber`

## DeliveryNote

### DeliveryNote
`Id`, `Account`, `SerialNumber`, `DeliveryNumber`, `InvoiceNumber`, `State`, `SupplierId`, `Supplier`, `Items`, dates, review/quantity exception fields, …

### DeliveryNoteItem
`Id`, `DeliveryNoteId`, `ProductId`, `Product`, `QuantityReceivable`, `QuantityReceived`, `Quantity`, `LotNumber`, `ExpiryDate`, `LotDetails`, …

### DeliveryNoteQueryRequest
`SerieNumber`, `Account`, `IsParentStore`, `SupplierId`, `Supplier`, `State`, `Type`, `InputValue`, `IncludeReceivingNotes`, `StartDateTime`, `EndDateTime`, `DetailText`

## Inventory / warehouse-ish

### ProductWarehouseStock
`Id`, `PositionId`, `Position`, `ProductId`, `Product`, `CurrentQuantity`, `CreateDateTime`, `UpdateDateTime`

### ProductStockVarietyItem
`Id`, `ProductStock`, `TicketItems`, `DeliveryNoteItems`, `ProductStockVarietyDetails`, `ProductHistoryItems`

Note: POSPanda “Position” ≈ store/shelf location concept — **not** identical to SIGLOW WMS location. Mapping uses `integration_links` / `external_entity_links`, never ERP id as WMS PK.

## Customer / Supplier

### CustomerInfo — type exists; UI columns from local config:
`Number`, `Category.Name`, `NIF`, `TaxCode`, `Name`, `BusinessName`, `Address`, `City`, `PostCode`, `Province`, `Country`, `Mobile`, `Email`, …

### Supplier
Referenced on DeliveryNote / Product UI (`Supplier.Name`) — full property dump deferred; treat detail fields as needing capture.

## Error model

### ErrorItem
`Level`, `IsSuccess`, `HasError`, `Data`, `FormatMessage`, `Message`

### SignInResponse.ErrorCode / SignInErrorCode
Present as types — member values **`inferred / unverified`**.

## Status / confidence summary (Phase 1.2)

| Model | Request | Response | Pagination | PK | Update/Version | Incremental | Wire capture |
|-------|---------|----------|------------|----|----------------|-------------|--------------|
| Product query | `QueryProductRequest` / paged | `QueryProductResponseItem` / paged | Body `PageIndex`/`PageSize` — **no** Product QueryPagination path | `Reference`+`Barcode` (FK `ProductId` elsewhere) | Query window `Start/EndUpdateDateTime`; stock has `Version` | Likely via datetime window + Sync | **Missing** |
| ProductStockReport | `Date`,`PageNumber`,`PageSize` | `Stocks`+pages | `PageNumber`/`TotalPage` | `ProductStock.Id` | `UpdateDateTime`,`Version` on stock | Point-in-time report | **Missing** |
| SalesOrder | `SalesOrderQueryRequest` | `SalesOrder`+items | **No** SO QueryPagination path | `No`/`Number`/`SerialNumber`/`SourceOrderId` | Date filters; no Version on SO props | Date/state filters | **Missing** |
| SalesOrderDraft pages | `SalesOrderDraftQueryRequestByPage` | drafts | **`…/QueryPagination` exists** | draft serial/source ids | draft dates | date/search | **Missing** |
| Store (warehouse) | — | `Store` | — | `Account` | — | via SignIn/Sync | SignIn stores captured |
| Position (location) | TBD | `Position` | — | `Id`/`Code` | `Version`,`UpdateDateTime` | possible | **Missing** |
| Lot/Batch | `ProductLotMovementsRequest` | movements | date range | `LotNumber`+`ProductId` | movement dates | date range | **Missing** |

| Model | Confirmed enough for adapter design? | Tag |
|-------|--------------------------------------|-----|
| Auth DTO names | Yes (shapes partial) | static + captured SignIn |
| Pagination | Yes (page index + continue token + report pages) | static + captured Ticket/Sync |
| Product query | DTO yes; wire **no** | static assembly |
| SalesOrder / DeliveryNote | Entity yes; SO wire **no**; DN wire **yes** | mixed |
| Inventory report | DTO yes; wire **no** | static assembly |
