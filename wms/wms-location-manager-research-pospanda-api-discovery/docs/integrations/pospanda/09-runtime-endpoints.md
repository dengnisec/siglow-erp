# POSPanda Runtime Endpoints — Phase 1.2

**Mode:** offline only (static assembly + prior SAZ).  
**No live calls. No writes. No WMS changes. No Adapter.**

Evidence tags: `static assembly` | `captured request` | `captured response` | `inferred / unverified`

## Priority matrix

| Priority | Endpoint | In Api.dll paths? | In Models strings? | In SAZ Phase 1.1? | Runtime body proven? |
|----------|----------|-------------------|--------------------|-------------------|----------------------|
| P1 | `Api/Product/V2/Query` | **No** | **Yes** | **No** | **static_confirmed + runtime_not_observed + not_required_for_v1** |
| P1 | `Api/Product/V2/QueryPagination` | **No** | **No** | **No** | **Path absent; not_required_for_v1** |
| P1 | `Api/ProductStockReport/V1/Get` | **Yes** | — | **No** | DTO only |
| P1 alt | `Api/Sync/V1/Request` + `GetDatas` Entity **1000** | **Yes** | — | **Yes** | **Runtime product pipeline** — see `sync-name-catalog.md` |
| P2 | `Api/SalesOrder/V1/Query` | **Yes** | — | **No** | DTO only |
| P2 | `Api/SalesOrder/V1/QueryPagination` | **No** | **No** | **No** | **Path not found** |
| P2 alt | `Api/SalesOrderDraft/V1/QueryPagination` | **Yes** | — | **No** | DTO only |
| P3 | Warehouse API | **No** | **No** | **No** | Use **Store** concept |
| P3 | `Api/Position/V1/Query` | InsertOnly in Api.dll; **Query string in Models** | **Yes** | **No** | DTO only |
| P3 | Batch / Lot | `Api/ProductLotMovements/V1/Query` (read) | Lot DTOs | **No** | DTO only |

Related incremental channel already captured: `Api/Sync/V1/GetDatas` (`captured`) with `Entity`, `PageNumber`, `PageSize`, `Version`, `UpdateDateTime`.

---

## 1) Product

### `Api/Product/V2/Query`

| Item | Finding | Tag |
|------|---------|-----|
| Status flags | **static_confirmed**, **runtime_not_observed** (PandaDev.Backstage), **not_required_for_v1** | — |
| Path | Present in `KaolaStd.Models.dll` strings; **not** listed in Backstage `KaolaStd.Api.dll` path table; **never** seen in Full SAZ / UI captures | static + captured absence |
| v1 product source | Use **Sync** (`EntityName.Product = 1000`) instead | captured + static enum |

### `Api/Product/V2/QueryPagination`

| Item | Finding |
|------|---------|
| Path | **Not found** in assemblies |
| Status flags | **runtime_not_observed**, **not_required_for_v1** (and not static-confirmed as a real path) |
| Conclusion | **Do not call.** Not a Phase 1 blocker. |

---

## 2) Product stock report

### `Api/ProductStockReport/V1/Get`

| Item | Finding | Tag |
|------|---------|-----|
| Path | Confirmed | static assembly (Api.dll) |
| HTTP | POST (inferred from Stage pattern) | inferred |
| Request DTO | `ProductStockReportRequest`: `Date`, `PageNumber`, `PageSize` | static |
| Response DTO | `ProductStockReportResponse`: `Stocks`, `PageNumber`, `TotalPage`, `PageSize` | static |
| Pagination | PageNumber / PageSize / TotalPage | static |
| Entity PK | Stock rows via `ProductStock.Id` / nested `Product` keys | static |
| Update time | `ProductStock.UpdateDateTime` | static |
| Version | `ProductStock.Version` | static |
| Incremental | Report is point-in-time by `Date` — **not** a delta feed; use Sync/update windows for deltas | static / inferred |
| Capture | **Missing** from SAZ | — |

`ProductWarehouseStock`: `Id`, `PositionId`, `Position`, `ProductId`, `Product`, `CurrentQuantity`, `CreateDateTime`, `UpdateDateTime`

**WMS rule:** report-only; never write `on_hand`.

---

## 3) Sales order

### `Api/SalesOrder/V1/Query`

| Item | Finding | Tag |
|------|---------|-----|
| Path | Confirmed | static assembly (Api.dll) |
| HTTP | POST (Stage pattern) | inferred |
| Request DTO | `SalesOrderQueryRequest` | static |
| Response | Collection of `SalesOrder` (+ items) — wire envelope `Info`/`Data` inferred from other captures | static + pattern |
| Pagination | **No** dedicated QueryPagination path on SalesOrder | static |
| Entity PK | No `Id` on PropertyMap; use `No` / `Number` / `SerialNumber` / `SourceOrderId` (+ account) | static |
| Status | `State`, `DisplayState`, `FulfillmentStatus`, `SettlementState`, `IssueType`, `ImportState` | static |
| Update time | Not on SalesOrder props; query filters `StartDateTime`/`EndDateTime` (document window) | static |
| Version | Not on SalesOrder props | static |
| Incremental | **Partial** — filter by date range / states; Sync may carry entities | static / inferred |
| Capture | **Missing** | — |

#### `SalesOrderQueryRequest`

`SourceOrderNumbers`, `State`, `States`, `FulfillmentStatuses`, `SettlementStates`, `SalesOrderIssueTypes`, `SettlementId`, `StartDateTime`, `EndDateTime`, `CustomerId`, `Customer`, `Serial`, `Number`, `Value`

#### Line (`SalesOrderItem`)

`ProductId`, `Barcode`, `Reference`, `Name`, `OrderQuantity`, `PickedQuantity`, `ShippedQuantity`, `RemainingQuantity`, discounts/prices, `OrderDateTime`, `SourceOrderId`, …

### `Api/SalesOrder/V1/QueryPagination`

| Item | Finding |
|------|---------|
| Path | **Not found** |
| Alternative | `Api/SalesOrderDraft/V1/QueryPagination` + `SalesOrderDraftQueryRequestByPage` (`State`,`Account`,`StartDateTime`,`EndDateTime`,`SearchText`) |

---

## 4) Warehouse / Location / Batch (P3)

| Concept | POSPanda reality | Read API | DTO | PK / version / update |
|---------|------------------|----------|-----|------------------------|
| Warehouse | **`Store`** (`IsParent`,`Account`,`DeviceInfos`) — no `Api/Warehouse/*` | none dedicated | `Store` | Account-level; not a WMS warehouse row | 
| Location | **`Position`** (shelf/hallway) | `Api/Position/V1/Query` string in Models; Api.dll has InsertOrUpdate only | `Position`: `Id`,`Code`,`HallwayCode`,`ShelfCode`,`Number`,`Floor`,`Version`,`CreateDateTime`,`UpdateDateTime`,`IsDeleted`,… | `Id` + `Code`; **Version** + **UpdateDateTime** |
| Batch / Lot | **`ProductLot` / `ProductLotItem`** | Read: `Api/ProductLotMovements/V1/Query` | Lot item: `SerialNumber`,`ExpiryDate`,`ProductId`,`Quantity`,… | Lot serial (+ product); movements query by `StartDate`,`EndDate`,`ProductId`,`LotNumber` |

---

## Endpoint → DTO → WMS mapping

| Endpoint | Request DTO | Response DTO | WMS target | Link key | Owner | Sync notes |
|----------|-------------|--------------|------------|----------|-------|------------|
| `Api/Sync/V1/Request` | `DatabaseInfo[]` as `Data` | dirty `DatabaseInfo[]` | — | `Name` int | POSPanda | Version handshake |
| `Api/Sync/V1/GetDatas` Entity **1000** | `Entity,PageNumber,PageSize,Version,UpdateDateTime` | `{Entity,Data}` JSON string array | `products` + links | `Reference`/`Barcode` (+ id if present) | POSPanda | **Preferred v1 product source** |
| `Api/Product/V2/Query` | (DTO exists) | (DTO exists) | — | — | — | **not_required_for_v1**; runtime_not_observed |
| `Api/Product/V2/QueryPagination` | — | — | — | — | — | **Absent / not_required_for_v1** |
| `Api/ProductStockReport/V1/Get` | `ProductStockReportRequest` | `ProductStockReportResponse` | variance report only | `ProductId`/`Reference` | POSPanda | **Never** InventoryService |
| `Api/SalesOrder/V1/Query` | `SalesOrderQueryRequest` | `SalesOrder`[+items] | `staging_outbound_orders` / lines | `No`/`Number`/`SerialNumber`/`SourceOrderId` | POSPanda | Date/state filters |
| `Api/SalesOrder/V1/QueryPagination` | — | — | — | — | — | **Does not exist** |
| `Api/SalesOrderDraft/V1/QueryPagination` | `SalesOrderDraftQueryRequestByPage` | draft list | staging (optional) | draft serial/source ids | POSPanda | Draft ≠ formal SO |
| `Api/Position/V1/Query` | (query body TBD) | `Position` | external ref only | `Position.Id`/`Code` | POSPanda | Optional |
| `Api/ProductLotMovements/V1/Query` | `ProductLotMovementsRequest` | movements | batch metadata only | `LotNumber`+`ProductId` | POSPanda | No stock write |

---

## Gaps blocking runtime verification

1. Auth / Data-Signature still BLOCKED for *our* live probe (Phase 1.1 conflict).  
2. SalesOrder Query / StockReport Get still lack dedicated SAZ samples (optional for product v1).  
3. Encrypted `Kaola_*.db` schema/row counts not readable without SQLCipher key (key not extracted).  

**Not blockers:** `Product/V2/Query` / `QueryPagination` — marked **not_required_for_v1**.

## Next capture checklist (user / lab)

Capture **read-only** UI actions that load:

1. Product list / search (expect `Product/V2/Query` or Sync)  
2. Stock report screen (`ProductStockReport/V1/Get`)  
3. Sales order list (`SalesOrder/V1/Query`)  
4. Position / shelf list if available  

Still **no** InsertOrUpdate / Update / Action.
