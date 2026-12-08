# Stage 19.1 Outbound Readiness Report

**Branch:** `feature/outbound-order-19.1`  
**Base HEAD:** `ea19f51f647303097253e18567ba8196f17adea6`  
**Date:** 2026-07-27

## Verdict

Evolve the **existing** Stage 15 `outbound_orders` / `outbound_order_items` model — do **not** create a second formal outbound stack. Stage 19.1 adds promotion from staging, richer lifecycle fields, events, and blocks inventory mutation on the new formal path.

| # | Check | Finding | Action |
|---|--------|---------|--------|
| 1 | outbound_orders / items | Exist since migration `007_outbound` | Reuse + ALTER / rebuild via `027` |
| 2 | Old ship model | Status: `draft\|picking\|completed\|cancelled`; items require `location_id` + `quantity`; `complete()` calls `InventoryService.decreaseInventory` | Keep legacy complete path for old tests; Stage 19.1 promotion orders stay `draft/ready/on_hold/cancelled/conflict` without stock writes |
| 3 | Naming | Formal `outbound_*` vs staging `staging_outbound_*` already distinct | Keep |
| 4 | Staging fields | ready/needs_review/conflict/cancelled/rejected/promoted + snapshots | Promote only `ready` |
| 5 | external_entity_links | Stage 18.2/19.0 | Update WMS entity to outbound on promote; keep staging link |
| 6 | Product / warehouse / UOM | products.is_active; warehouses; integer qty only | Reject archived on promote |
| 7 | Permissions | Light role model | Map promote/hold/cancel to Main checks / created_by patterns |
| 8 | Numbering | `outbound_order_sequences` day_key | Keep `OUT-YYYYMMDD-######` pattern |
| 9 | Transactions | `db.transaction()` | Per-promotion atomic |
| 10 | Audit events | integration_events; no outbound_order_events yet | Add append-only `outbound_order_events` |
| 11 | Reservation model | None | Do not invent; qty progress fields default 0 |
| 12 | Picking Task | None | Do not create |
| 13 | Direct stock on outbound | `OutboundService.complete` decreases stock | Must not run for Stage 19.1 promotion path; tests assert no new inventory_transactions from promote |
| 14 | Customer Portal outbound | None found | N/A |
| 15 | ERP adapter fields | staging + integration config | Formal order stores external_* + staging_order_id |
| 16 | Nav / i18n | ErpSync + InventoryAudit | Add 出库管理 / Gestione uscite |
| 17 | Keyset | Inventory audit pattern | Reuse for outbound list |
| 18 | 19.0 perf | 10k ~7.5s | Batch product match / inserts if optimizing during 100k retest |
| 19 | 100k CSV fixture | `scripts/perf-erp-folder-csv.ts` exists | Extend for 100k + bottleneck report |
| 20 | Duplicate models | Must not add parallel formal tables | Single `outbound_orders` evolution |

## Hard constraints

```text
Promotion / Stage 19.1 formal lifecycle MUST NOT call InventoryService.decrease/increase/adjust
inventory quantity / revision / transaction count must remain unchanged by Stage 19.1 flows
Stage 19.2 Allocation / Picking / Path planning: NOT STARTED
```

## Schema evolution plan (Migration 027)

- Expand `outbound_orders` columns (order_type, staging_order_id UNIQUE, warehouse, customer/shipping snapshots, external ids, priority, cancel fields, totals, …)
- Expand status CHECK to full Stage 19.1 machine (SQLite: table rebuild if needed)
- Evolve `outbound_order_items` → support nullable `location_id` for pre-allocation lines; add ordered/cancelled/planned/allocated/picked/shipped/short qty; snapshots; external_line_id; line status
- Add `outbound_order_events`, `outbound_order_relations`
- Add staging columns: `promoted_at`, `promoted_by`, `promoted_outbound_order_id` if missing
- No dangerous ON DELETE CASCADE from products/warehouses wiping formal history
