# Stage 19.7 Completion Report — Shipment Confirmation & Inventory Deduction

## Identity

| # | Item | Value |
|---|------|-------|
| 1 | Project path | `D:\CursorProjects\wms-location-manager` |
| 2 | Branch | `feature/shipment-confirmation-19.7` |
| 3 | Start commit | `25880c26da48d248c3578d86b764749c87c90f64` |
| 4 | Feature commit | `8598136085aea3e7a55610def8dc874ab3332fa2` |
| 5 | Final HEAD | `8598136085aea3e7a55610def8dc874ab3332fa2` |
| 6 | Workspace | clean after hash record commit |

## Audits

| # | Item | Result |
|---|------|--------|
| 7 | Readiness | `docs/stage-19.7-shipment-readiness.md` |
| 8 | Legacy audit | `docs/stage-19.7-legacy-shipment-completion-audit.md` |

## Schema / models

| # | Item | Result |
|---|------|--------|
| 9 | Migration | `033_shipment_confirmation_core` |
| 10–15 | Models | shipments / items / confirmations / inventory_links / events / exceptions |
| 16 | Numbering | `SHIP-YYYYMMDD-######` (+ `SHIPCFM-…`) |
| 17 | Eligibility | `picked` / `partially_picked`; no active task/wave; no open reallocation |
| 18 | Partial policy | `FULL_ONLY` (default) / `ALLOW_PARTIAL` |

## Core behavior

| # | Item | Result |
|---|------|--------|
| 19 | Quantity invariant | `0 ≤ shipped ≤ picked ≤ ordered` (Main-aggregated confirmable) |
| 20–21 | Preview / Confirm txn | Preview read-only; confirm IMMEDIATE single txn |
| 22–23 | InventoryService | `shipOutbound` → `outbound_shipment` ledger; revision bump; no negative stock |
| 24 | Reservation | Partial/full consume via `consumed_quantity` + status `consumed` |
| 25–26 | Pick / Batch | Maps task item or wave item → allocation/reservation/relation |
| 27–28 | Idempotency / Concurrency | confirmation idempotency_key; duplicate safe |
| 29–30 | Order / Shipment status | `shipped` / `partially_shipped`; shipment `confirmed` / `partially_confirmed` — never `completed` |
| 31 | Cancel / Reversal | Draft cancel only; no silent reverse of confirmed |
| 32–33 | Legacy / Audit | Formal `OutboundService.complete` → `legacy_shipment_bypass_attempt` anomaly |

## UI / IPC / Security

| # | Item | Result |
|---|------|--------|
| 34–38 | UI / IPC / perms / i18n | 发货确认 / Conferma spedizione; `wms:shipment:*`; Main permission gates |

## Gates

| # | Item | Result |
|---|------|--------|
| 39–43 | Perf | `docs/stage-19.7-shipment-perf.json` — preview p95 ~0.3ms; confirm ~1.4ms; detail ~0.1ms |
| 44 | Tests | **797** passed / **87** files |
| 45–48 | typecheck / lint / migrate:check / build | PASS |
| 49 | Manual | checklist covered by automated paths |

## Inventory / stage boundaries

| # | Question | Answer |
|---|----------|--------|
| 52 | Reduced on_hand? | **Yes** (on confirm only, via InventoryService) |
| 53 | Increased revision? | **Yes** |
| 54 | Generated inventory transaction? | **Yes** (`outbound_shipment`) |
| 55 | Increased shipped_quantity? | **Yes** |
| 56 | Consumed reservation? | **Yes** (shipped qty only) |
| 57 | Completed Shipment? | Shipment `confirmed` / `partially_confirmed` (not order `completed`) |
| 58 | ERP Writeback? | **No** |
| 59 | Carrier Integration? | **No** |
| 60 | Next stage started? | **No** |

## Known limitations

- Perf script covers single-item 100-qty path; large multi-item stress is not fully synthetic at 1000 lines.
- Shipment Reversal / Return Transaction reserved for later.
- Carrier / packing / ERP writeback intentionally out of scope.
