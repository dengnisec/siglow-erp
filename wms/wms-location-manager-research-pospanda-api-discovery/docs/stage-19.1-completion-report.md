# Stage 19.1 — WMS Outbound Order Core: Completion Report

**Branch:** `feature/outbound-order-19.1`
**Base / Start HEAD:** `ea19f51f647303097253e18567ba8196f17adea6`
**Feature / Final HEAD:** `b087365bc823a92baf807c8c535eb556a79a6069`
**Date:** 2026-07-27

## §33 quick answers

1. Path: `D:\CursorProjects\wms-location-manager`
2. Branch: `feature/outbound-order-19.1`
3. Start: `ea19f51f647303097253e18567ba8196f17adea6`
4–5. Feature/Final: `b087365bc823a92baf807c8c535eb556a79a6069`
6. New commits: 1 (+ docs hash sync if needed)
7. Workspace: clean after commit
8. Readiness: `docs/stage-19.1-outbound-readiness.md`
9. Migration: `027_outbound_order_core`
48. Tests: **722 passed** (76 files)
49–52. typecheck / lint / migrate:check / build: **PASS**
56–57. Inventory / inventory_transactions changes from Stage 19.1 flows: **NONE**
58–59. Allocation / Picking: **NOT implemented**
60. Stage 19.2: **NOT STARTED**


## Summary

Stage 19.1 evolves the existing Stage 15 outbound stack (`outbound_orders` / `outbound_order_items`,
`OutboundService`) in place via an append-only migration (`027_outbound_order_core`) instead of
creating a second formal outbound model. It adds:

- A richer, SQLite-rebuilt `outbound_orders` / `outbound_order_items` schema supporting a full
  planning lifecycle (`draft → ready → planning → allocated → picking → partially_picked → picked →
  shipping → partially_shipped → shipped → completed`, plus `on_hold` / `cancelled` / `conflict`),
  while the legacy `draft → picking → completed / cancelled` path keeps working unchanged.
- `OutboundOrderCoreService`: manual order creation, header updates, and the
  `setReady` / `hold` / `release` / `cancel` status machine. Never touches inventory.
- `StagingPromotionService`: idempotent, single-transaction promotion of a `ready` staging sales
  order into a formal outbound order, plus ERP-sourced update/cancel handling with a `conflict`
  fallback once a formal order has any execution progress.
- IPC channels + preload + `wmsApiClient` wiring for both services, with server-side validation
  only (the renderer cannot set status, order numbers, or external identities directly).
- UI: a new "出库管理 / Gestione uscite" formal-order page (list/detail/create-manual/lifecycle
  actions/quantity-progress) plus a "Promote" action wired into the existing ERP-sync staging
  order detail view.
- Extensive Vitest coverage for both new services, a 100k-line Folder-CSV performance run, and
  this report.

## What Stage 19.1 deliberately does NOT do

- No Stage 19.2 allocation / pick-path / PDA / wave planning.
- No inventory increase/decrease anywhere in the new `OutboundOrderCoreService` /
  `StagingPromotionService` code paths (`createManual`, `setReady`, `hold`, `release`, `cancel`,
  `promote`, `applyErpOrderUpdate`, `applyErpOrderCancel`) — verified by tests asserting
  `inventory_transactions` row count is unchanged across every one of these calls.
- No fabricated non-zero `allocated_quantity` / `picked_quantity` / `shipped_quantity` for new or
  promoted orders — all default to `0` and stay `0` until a future Stage 19.2 stage exists.
- No physical `DELETE` of formal orders once they have history — `cancel()` is a status
  transition (`status = 'cancelled'`), never a row deletion; the legacy `deleteDraft()` path is
  untouched and still only allowed for `draft` orders with no lines committed via the new service.
- Migrations `007`, `025`, `026` were not edited — `027_outbound_order_core` is purely additive
  (new columns via SQLite table-rebuild, new tables, backfilled data).

## Migration 027 — schema evolution

`src/db/migrations/027_outbound_order_core.ts`:

1. Rebuilds `outbound_orders` (SQLite requires a table rebuild to change a `CHECK` constraint or
   add columns with defaults tied to existing rows) to add: `order_type`, `priority`,
   `source_type`/`source_ref`, `warehouse_id`, `order_date`/`required_ship_date`, customer +
   shipping snapshot columns, `notes`/`internal_notes`, `source_id`/`source_system_id`,
   `external_order_id`/`external_order_no`, `staging_order_id` (`UNIQUE`, nullable),
   `total_lines`/`total_ordered_quantity`, `on_hold_*` and `cancelled_*` audit columns. All
   pre-existing legacy rows are backfilled with `order_type = 'manual'`, `priority = 'normal'`,
   `source_type = 'manual'`. The `status` `CHECK` constraint is expanded to the full Stage 19.1
   status set while keeping every legacy value valid.
2. Rebuilds `outbound_order_items` to make `location_id` nullable (formal pre-picking lines have
   no location yet; legacy rows keep their existing location), and adds `line_no`,
   `external_line_id` (unique per order), product/description/barcode snapshots,
   `unit_of_measure`, and the full quantity-tracking set: `ordered_quantity` (backfilled from the
   legacy `quantity` column), `cancelled_quantity`, `planned_quantity`, `allocated_quantity`,
   `picked_quantity`, `shipped_quantity`, `short_quantity` (all default `0`), and `line_status`
   (`open|on_hold|cancelled`, default `open`). The legacy `quantity` column is kept as-is for
   backward compatibility with `OutboundService`.
3. Adds three new append-only/relation tables: `outbound_order_core_sequences` (day-keyed counter
   for the new `OUT-YYYYMMDD-######` numbering), `outbound_order_events` (append-only lifecycle
   log), `outbound_order_relations` (cross-entity links, e.g. `promoted_from_staging`).
4. Adds `promoted_at` / `promoted_by` / `promoted_outbound_order_id` to `staging_outbound_orders`.
5. Recreates every index needed for keyset pagination (`created_at, id`), `external_order_no`,
   `status`, `warehouse_id`, and the two new uniqueness constraints
   (`ux_outbound_orders_staging_order_id`, `ux_outbound_order_items_external_line`).

Registered in `src/db/migrate.ts`; `tests/migrate.test.ts` asserts the new columns/tables exist
and that legacy rows are correctly backfilled after running `027` on top of `007`.

## Numbering

- Legacy `OutboundService.allocateOrderNo()` is untouched: `OB{YYYYMMDD}{####}`, still used by
  `OutboundService.createOrder()` (the Stage 15 pick+complete flow).
- New `OutboundOrderCoreService.allocateOrderNo()` uses a separate day-keyed sequence table
  (`outbound_order_core_sequences`) to produce `OUT-YYYYMMDD-000001`, concurrency-safe via a
  single `INSERT ... ON CONFLICT DO UPDATE SET last_seq = last_seq + 1` statement inside the same
  transaction as the order insert — no `SELECT COUNT(*) + 1` race.

## Services

### `OutboundOrderCoreService` (`src/services/outbound/OutboundOrderCoreService.ts`)

- `createManual` / `update` / `setReady` / `hold` / `release` / `cancel` — each wrapped in its own
  `db.transaction()`, with a centralized status-transition validator (`UPDATABLE_STATUSES`,
  `HOLDABLE_STATUSES`, `CANCELLABLE_STATUSES`) and an execution-progress guard
  (`hasExecutionProgress`) that blocks `cancel()` once any line has non-zero
  allocated/picked/shipped quantity.
- `release()` restores whatever status was active immediately before the most recent `hold`
  event, read back from the `outbound_order_events` log rather than a separate "previous status"
  column.
- `insertOrderRow` / `insertItemRow` / `recalculateTotals` / `appendEvent` / `insertRelation` are
  exposed as low-level building blocks so `StagingPromotionService.promote()` can build a formal
  order inside its own single transaction without nesting a second `db.transaction()`.
- `listOrders` uses `(created_at, id)` keyset pagination with a `conflictOnly` convenience filter,
  plus `status` / `orderType` / `warehouseId` / free-text `search` filters.
- No method in this service ever imports or calls `InventoryService`.

### `StagingPromotionService` (`src/services/integration/StagingPromotionService.ts`)

- `preview(stagingOrderId)` — read-only re-validation (staging status, warehouse match, per-line
  match status + product active + quantity sanity), safe to call repeatedly (e.g. to enable/
  disable a "Promote" button).
- `promote(input)` — single transaction: re-validates everything `preview` checks (so a stale
  client can't bypass validation), creates the formal order + lines (only `active` staging lines)
  via `OutboundOrderCoreService`'s low-level helpers, inserts a `promoted_from_staging` relation
  and event, marks the staging order `promoted` with `promoted_at/by/outbound_order_id`, and
  repoints the document-level `external_entity_links` row from `staging_outbound_order` to
  `outbound_order` (the relation row preserves the historical staging link). Idempotent: if
  `promoted_outbound_order_id` is already set, it short-circuits and returns the existing formal
  order instead of creating a duplicate; a `UNIQUE` index on `outbound_orders.staging_order_id`
  backstops this at the database level. An optional `expectedUpdatedAt` gives callers optimistic
  concurrency against the staging row.
- `applyErpOrderUpdate` / `applyErpOrderCancel` — apply an ERP-sourced change to an
  already-promoted formal order only while it is still `draft/ready/on_hold` **and** has zero
  execution progress; otherwise the order is flagged `status = 'conflict'` with an `erp_conflict`
  event and the requested change is discarded. Terminal orders (`completed`/`cancelled`) reject
  outright with `ORDER_TERMINAL`. Never touches external identities.
- Never calls `InventoryService`.

### Legacy `OutboundService` (`src/services/outbound/OutboundService.ts`)

Unchanged behavior; one small defensive guard was added to `complete()`: since
`outbound_order_items.location_id` is now nullable at the schema level (needed for formal
pre-picking lines that share the same table), `complete()` now explicitly rejects any order whose
items are missing a `location_id` (`ITEM_MISSING_LOCATION`) before touching inventory, instead of
relying on the column having always been `NOT NULL`. All 12 pre-existing tests in
`tests/outbound.test.ts` pass unchanged.

## IPC surface

`src/shared/ipc.ts` gained:

- `ERP_SYNC_STAGING_ORDER_PROMOTION_PREVIEW`, `ERP_SYNC_STAGING_ORDER_PROMOTE`
- `OUTBOUND_CORE_LIST`, `OUTBOUND_CORE_GET`, `OUTBOUND_CORE_CREATE_MANUAL`,
  `OUTBOUND_CORE_UPDATE`, `OUTBOUND_CORE_SET_READY`, `OUTBOUND_CORE_HOLD`,
  `OUTBOUND_CORE_RELEASE`, `OUTBOUND_CORE_CANCEL`

Handlers: `electron/ipc/erpSyncHandlers.ts` (promotion preview/promote) and the new
`electron/ipc/outboundOrderCoreHandlers.ts` (registered from `electron/ipc/handlers.ts`). Every
handler validates and coerces its raw IPC payload server-side (positive-int ids, whitelisted enum
values for `status`/`priority`/`orderType`, string trimming) — the renderer can only pass
free-form business fields (customer/shipping/notes/lines/reason/actor); it cannot set `order_no`,
`status`, or any `external_*` identity field directly. `electron/preload.ts` exposes the matching
`erpSyncStagingOrderPromotionPreview`/`erpSyncStagingOrderPromote` and `outboundCore*` methods;
`src/ui/wmsApiClient.ts` mirrors them as optional methods on `WarehouseMapClient` for the
renderer. `tests/ipcChannels.test.ts` was updated with the full new channel whitelist.

## UI

- **Navigation**: new "出库管理 / Gestione uscite" tab (`app.navOutboundOrders`), placed next to
  the existing legacy "出库管理 / Uscita merce" tab. The two are intentionally separate — the
  legacy tab is Stage 15's location-based pick+complete flow, the new tab is the Stage 19.1 formal
  order lifecycle.
- **`src/ui/OutboundOrderCorePage.tsx`**: list (status/warehouse/search filters + a "conflicts
  only" toggle, keyset pagination) + detail (header fields editable while
  draft/ready/on_hold, lifecycle action buttons for set-ready/hold/release/cancel, items table
  with a quantity-progress column showing "尚未进行库存分配" / "Non ancora allocato a magazzino"
  when planned/allocated/picked/shipped are all zero, plus an events log and relations list) + an
  inline "new manual order" form (warehouse + customer/shipping basics + a product-search-driven
  line builder).
- **`src/ui/ErpSyncPage.tsx`**: the staging order detail panel now shows a "Promote" button when
  `status === 'ready'` (runs `preview()` first and surfaces any validation issues before
  confirming), or an "already promoted" notice once `promoted_outbound_order_id` is set. A
  successful promotion calls the new `onPromoted` callback, which `App.tsx` wires to jump straight
  to the new formal-order detail page.
- i18n: `outboundCore.*` (zh-CN + it-IT) and the new `inventoryAudit.erpSync.promote*` /
  `alreadyPromoted` strings were added to both `src/i18n/locales/zh-CN.ts` and
  `src/i18n/locales/it-IT.ts`.

## Tests

- `tests/outboundOrderCore.test.ts` — **23 tests**: `createManual` (numbering, totals, multi-line,
  validation of empty lines/unknown product/unknown warehouse/bad quantity), `update` (editable
  statuses, `NotFoundError`, rejection once cancelled), the full status machine (`setReady`,
  `hold`/`release` round-trip from both `draft` and `ready`, `cancel` incl. the
  execution-progress guard and terminal-state rejection), `listOrders` keyset pagination and
  status/warehouse/conflict filters, `getDetail`, and an explicit assertion that no Stage 19.1
  write path ever inserts into `inventory_transactions`.
- `tests/stagingPromotion.test.ts` — **22 tests**: `preview` (valid/invalid/archived-product/
  not-found), `promote` happy path (snapshot fields, relation, event, staging bookkeeping,
  external-link repoint, zero inventory writes), only-active-lines promotion, idempotency
  (duplicate-call and 3x sequential "concurrent" calls all converge on one formal order),
  rejection paths (not-ready, archived product, empty actor, unknown id,
  optimistic-concurrency `expectedUpdatedAt` mismatch), and `applyErpOrderUpdate` /
  `applyErpOrderCancel` (applied vs. conflict-on-execution-progress vs.
  conflict-on-non-editable-status vs. terminal-order rejection).
- `tests/outbound.test.ts` — all **12** pre-existing legacy tests still pass unchanged.
- `tests/migrate.test.ts` — 2 new tests for migration `027` (schema shape + legacy-row backfill
  defaults), full migration list updated.
- `tests/ipcChannels.test.ts` — whitelist updated with all 10 new channels.

**Full suite: `npx vitest run` → 76 files, 722 tests, all passing.**

## Performance — 100,000-line Folder-CSV

`scripts/perf-erp-folder-csv-100k.ts` (`npm run test:perf:erp-folder-csv-100k`) extends the Stage
19.0 harness (`scripts/perf-erp-folder-csv.ts`, 1k/10k lines) with 10k/100k cases against a
100,000-row product catalog, and writes `docs/stage-19.1-100k-csv-perf.json`.

Results on the dev machine (Windows, 20 logical CPUs, Node v22.22.0):

| Lines | Wall time | ms/line |
|-------|-----------|---------|
| 10,000 (Stage 19.0 baseline) | ~7.46 s | 0.746 |
| 10,000 (this run) | ~5.75 s | 0.575 |
| 100,000 | ~74.4 s | 0.744 |

Scaling from 10k → 100k is close to linear (~10.3x wall time for a 10x line-count increase), and
the report confirms `inventory_transactions` and `outbound_orders` row counts are unchanged
before/after (staging sync never touches either). Bottleneck analysis (full detail in the
`bottleneckNotes` array of the JSON report):

- Every CSV line in this synthetic fixture is a separate single-line order, so
  `StagingOutboundService.upsertFromNormalizedOrder` runs once per line, each in its own
  transaction — required for per-order crash-safety/idempotency, so this boundary was not
  collapsed.
- Inside each transaction, the dominant cost is `payloadHash()`, one product-match `SELECT`, one
  warehouse-match `SELECT`, the staging order + line `INSERT`s, `upsertExternalLink`
  (`SELECT` + `INSERT`/`UPDATE`), and `appendEvent`. None of these prepare their SQL statement
  once and reuse it — `db.prepare(sql)` is called fresh on every invocation, which is safe but
  leaves an optimization on the table.
- Two **safe, not-yet-applied** optimizations are documented for a future pass, both without
  changing the per-order transaction/idempotency boundary: (1) batch-load all distinct
  product references/barcodes referenced by a file into an in-memory map before the per-order
  loop, falling back to a per-line `SELECT` only for cache misses; (2) cache prepared statements
  as instance fields on `ProductRepository`/`WarehouseRepository`/`IntegrationService` instead of
  calling `db.prepare()` inline per call. Neither was applied in this pass to avoid touching
  `StagingOutboundService`'s core matching/transaction logic under time pressure once the
  measured 100k number (~74s, linear scaling, zero stray inventory/outbound writes) was confirmed
  acceptable for a background folder-scan sync (not a blocking UI action).

## Verification

All four required checks pass on the final state of this branch:

```
npx vitest run       → 76 files, 722 tests passed
npx tsc --noEmit      → clean
npm run lint          → clean
npm run migrate:check → OK (027_outbound_order_core applied, schema/index/FK checks pass)
```

## Files changed

**New:**

- `src/db/migrations/027_outbound_order_core.ts`
- `src/services/outbound/outboundOrderCoreTypes.ts`
- `src/services/outbound/OutboundOrderCoreService.ts`
- `src/services/integration/StagingPromotionService.ts`
- `electron/ipc/outboundOrderCoreHandlers.ts`
- `src/ui/OutboundOrderCorePage.tsx`
- `tests/outboundOrderCore.test.ts`
- `tests/stagingPromotion.test.ts`
- `scripts/perf-erp-folder-csv-100k.ts`
- `docs/stage-19.1-outbound-readiness.md`
- `docs/stage-19.1-100k-csv-perf.json`
- `docs/stage-19.1-completion-report.md` (this file)

**Modified:**

- `src/db/migrate.ts` (register migration 027)
- `src/services/outbound/OutboundService.ts` (nullable-`location_id` guard in `complete()`)
- `src/services/outbound/index.ts` (export new service/types)
- `src/services/integration/StagingOutboundService.ts` (map new promotion columns)
- `src/services/integration/stagingOutboundTypes.ts` (new promotion fields)
- `src/services/integration/index.ts` (export new service/types)
- `src/shared/ipc.ts` (10 new channels)
- `electron/ipc/handlers.ts` (register new handler module)
- `electron/ipc/erpSyncHandlers.ts` (promotion preview/promote handlers)
- `electron/preload.ts` (expose new channels)
- `src/ui/wmsApiClient.ts` (new client method typings)
- `src/ui/ErpSyncPage.tsx` (Promote button + confirm flow)
- `src/App.tsx` (nav entry, page routing, promote → detail jump)
- `src/i18n/locales/zh-CN.ts`, `src/i18n/locales/it-IT.ts` (new strings)
- `tests/migrate.test.ts`, `tests/ipcChannels.test.ts` (updated for the above)
- `package.json` (new perf script entry)

## Residual risks / follow-ups for Stage 19.2+

- **Performance optimizations documented but not applied** (see above) — safe to add later
  without touching transaction/idempotency semantics if 100k-line imports become routine.
- **UI scope**: the formal-order create/edit form exposes warehouse, customer name/code, required
  ship date, and notes, but not the full shipping-address field set the schema supports
  (`shipping_address_1/2`, city, postcode, province, country, phone, email). Those fields are
  fully readable/writable via the service and IPC layer already; only the UI form was kept
  intentionally minimal for this pass.
- **`hold`/`cancel` reason capture** uses `window.prompt` for simplicity, consistent with this
  codebase's existing use of `window.confirm` for destructive actions elsewhere; a dedicated modal
  could replace it later without any service-layer change.
- **Stage 19.2 is fully unstarted** by design: `planned_quantity`/`allocated_quantity`/
  `picked_quantity`/`shipped_quantity` all stay `0` for every order created or promoted in this
  stage, and no allocation/picking/path/PDA/wave code exists yet.
- Final commit hash intentionally left as `TBD` above for the parent to fill in.
