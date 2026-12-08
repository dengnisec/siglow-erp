# POSPanda → SIGLOW WMS Field Mapping

**Rule:** Never use POSPanda IDs as WMS primary keys. Persist links via existing `external_entity_links` / integration link model (`source_id` + `external_ref` + `wms_entity_type` + `wms_entity_id`).

Owner systems: `POSPanda` (source of truth for commercial docs/masters in this flow) vs `WMS` (warehouse execution truth).

Conflict strategy default: **staging + manual review**; WMS wins for on-hand / reservations; POSPanda wins for commercial document identity until promotion rules say otherwise.

Verification: `verified` = static assembly (+ UI column where noted). `inferred` = design proposal only.

## Product

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| ProductId (FK on lines / stock) | `external_entity_links.external_ref` | opt→req when present | stringify | unique per source | POSPanda | reject duplicate link | verified as FK name; wire id **unverified** on Product props |
| Reference | `products.sku` / `products.code` | req | trim | unique in WMS | POSPanda→WMS | match-or-create staging | verified (UI + Product DTO) |
| Barcode | `products.barcode` | opt | normalize | unique if present | POSPanda | manual if clash | verified (UI + DTO) |
| Name | `products.name` | req | trim | — | POSPanda | update staging draft | verified (UI + DTO) |
| Category.Name / CategoryId | `product_categories` + link | opt | map via link table | — | POSPanda | create category stub | verified |
| PackageQuantity | pack factor / UOM | opt | decimal | — | POSPanda | keep WMS pack if set | verified |
| Description | `products.description` | opt | — | — | POSPanda | optional overwrite | verified |
| StartUpdateDateTime / EndUpdateDateTime (query) | ingest watermark | opt | ISO | — | probe/adapter | incremental pull | verified (QueryProduct* DTO) |
| Supplier.Name / SupplierId | supplier link (ref only) | opt | external link | — | POSPanda | no CRM module | verified |

**Endpoint:** prefer `Api/Product/V2/Query` with paged body — **not** `…/QueryPagination` (path absent). See `09-runtime-endpoints.md`.

## Warehouse / Position / Store

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| Store / Account (SignIn `Stores`) | `warehouses` via link | req | config map account/store→warehouse_id | 1 WMS WH per mapping | WMS mapping table | fail ingest if unmapped | verified capture (SignIn stores) + Store DTO |
| Position.Id / Code / Version / UpdateDateTime | WMS location **not** auto-created in v1 | opt | external ref only | Position.Id | POSPanda | ignore for v1 putaway | verified (Position DTO) |
| ProductWarehouseStock.CurrentQuantity | **do not write** `on_hand` | — | report-only | — | POSPanda snapshot | never auto-sync stock | verified (DTO) |

No `Api/Warehouse/*` path (`static assembly`).

## SalesOrder

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| No / Number / SerialNumber / SourceOrderId | `staging_outbound_orders.external_order_id` (+ display no) | req | prefer `SourceOrderId` then `No`/`Number` | unique per source | POSPanda | upsert staging by external id | verified (DTO); **no Id prop** on SalesOrder |
| State / FulfillmentStatus / SettlementState | staging status + cancel flags | req | map enum→staging state | — | POSPanda | cancel/hold rules | verified (fields); enum values inferred |
| CustomerId / Customer | customer code/name on staging | opt | denormalize | — | POSPanda | no CRM | verified |
| DocumentDate | `order_date` | opt | ISO date | — | POSPanda | — | verified |
| StartDateTime / EndDateTime (query) | ingest window | opt | — | — | adapter | incremental-ish | verified (query DTO) |
| Shipping address fields | staging ship-* | opt | copy | — | POSPanda | — | verified |
| Remark | `notes` | opt | — | — | POSPanda | — | verified |
| Items[] | `staging_outbound_order_lines` | req | see Order Line | — | POSPanda | — | verified |

**Endpoint:** `Api/SalesOrder/V1/Query` only — **`Api/SalesOrder/V1/QueryPagination` does not exist**. Draft paging: `Api/SalesOrderDraft/V1/QueryPagination`.

## Order Line

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| line id (SalesOrderItem id) | `external_line_id` | req | stringify | unique per order | POSPanda | — | inferred (Item id fields exist on model) |
| ProductId / Product.Reference/Barcode | resolve `product_id` via links | req | barcode/sku match | — | both | quarantine if unresolved | inferred + UI product keys |
| Order quantity fields | `qty_ordered` | req | decimal | — | POSPanda | — | inferred (OrderTotalQuantity etc. on header; line qty needs capture) |
| LotNumber / Expiry (if present on line) | batch hint only | opt | no auto allocate | — | POSPanda | WMS allocation owns pick | inferred |

## DeliveryNote (alternate inbound doc)

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| DeliveryNote.Id / DeliveryNumber / SerialNumber | staging external ids | req | choose one stable key | unique per source | POSPanda | — | verified |
| State / ReviewLevel | staging status | req | map | — | POSPanda | — | verified |
| DeliveryNoteItem.* | staging lines | req | product resolve + qty | — | POSPanda | — | verified |
| LotNumber / ExpiryDate | batch metadata on line | opt | — | — | POSPanda | — | verified |

## Customer

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| Customer.Id / Number | external link only | opt | — | per source | POSPanda | no CRM | verified (UI Number) |
| Name / BusinessName | staging customer_name | opt | — | — | POSPanda | — | verified (UI) |
| Address / City / PostCode / … | staging ship fields if order uses customer addr | opt | — | — | POSPanda | — | verified (UI) |
| NIF / TaxCode | optional note/ref | opt | — | — | POSPanda | PII handle carefully | verified (UI) |

## Inventory Report

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| ProductStockReportResponse.Stocks | read-only compare report | opt | never write on_hand | — | POSPanda | variance report only | verified |
| PageNumber / PageSize / TotalPage | probe pagination cap | req | limit≤10 | — | probe | — | verified |
| ProductWarehouseStock.CurrentQuantity | variance column | opt | — | — | POSPanda | **no InventoryService call** | verified |

## Batch

| POSPanda field | WMS field | Req / opt | Transform | Uniqueness | Owner | Conflict | Verified |
|----------------|-----------|-----------|-----------|------------|-------|----------|----------|
| LotNumber | `batches.lot_code` via link later | opt | — | per product | POSPanda | WMS batch id separate | verified (DeliveryNoteItem) |
| ExpiryDate | `batches.expiry_date` | opt | date | — | POSPanda | — | verified |

## Future WMS → POSPanda shipment writeback (design only — not implemented)

| Field | Notes |
|-------|-------|
| external document id | POSPanda SalesOrder/DeliveryNote id |
| external line id | line id |
| WMS shipment no | formal shipment number |
| shipped / short / remaining qty | from WMS confirmation |
| completed at | ISO UTC |
| idempotency key | stable hash of shipment+line+qty |

Reuse Stage 19.x integration tables conceptually; **do not merge** `feature/erp-shipment-writeback-19.8` in this research.
