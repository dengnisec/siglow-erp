# Stage 20.0 Completion Report - Inventory Aging & Slow-Moving Analysis

## Identity

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Branch | `feature/inventory-aging-20.0` |
| Start Commit | `cb4f206a95aa5064d8f699958007092df2a34e24` (Stage 19.7 HEAD) |
| Feature Commit | `4c5791f9a9fa2e2e9fa1171156e2302e1794a718` |
| Final HEAD | `4c5791f9a9fa2e2e9fa1171156e2302e1794a718` |
| Workspace | clean |

**Not used as baseline:** Stage 19.8 `814b865...` / Stage 19.9 `2d90e79...` (branches kept, not mainline)

Chinese UI labels: 库存库龄 / Analisi anzianita scorte

## Readiness Report

See `docs/stage-20.0-aging-readiness.md` — no Aging Layer / no aging UI on baseline; `received_at`/`expiry_date` columns exist but were never written.

## Historical inventory source audit

See `docs/stage-20.0-legacy-aging-source-audit.md` — rebuild from ledger for inbound/adjust/transfer; missing evidence uses `AGING_SOURCE_UNKNOWN` (never invent receipt dates).

## Migration

- `034_inventory_aging_core`
- Tables: `inventory_aging_layers`, `inventory_aging_layer_consumptions`, `inventory_aging_bucket_config`, `inventory_aging_slow_moving_rules`, `inventory_aging_rebuild_runs`, `inventory_aging_rebuild_checkpoints`, sequences

## Aging Layer model

Fields: `warehouse_id`, `location_id`, `product_id`, `batch_no`, `source_type`, `source_id`, `source_transaction_id`, `received_at`, `original_quantity`, `remaining_quantity`, `unit_cost`, `expiry_date`, timestamps.

## Source tracking rules

| Ledger / business | Aging source_type |
|---------------|---------------------|
| inbound | RECEIVING |
| initial_import / import | INITIAL_INVENTORY |
| transfer_in | INVENTORY_TRANSFER |
| stocktake / manual adjust | INVENTORY_ADJUSTMENT |
| return_in | RETURN |
| correction reverse | REVERSAL |
| unrecoverable | AGING_SOURCE_UNKNOWN |

Multiple receipts => multiple Aging Layers on the same Inventory Relation.

## Outbound consume rules

`decreaseInventory` / `shipOutbound` / `transfer_out` / adjust-down / correction-down / layout clear => `consumeLayers` (FIFO default; FEFO when ship allocation strategy is FEFO). Consumptions recorded in `inventory_aging_layer_consumptions` (idempotent per transaction). Gaps raise `aging_outbound_layer_missing` — no fabricated layers.

## FIFO / FEFO link

- After layer changes, sync `product_locations.received_at` / `expiry_date` (without changing quantity/revision).
- Stage 19.2 Allocation still selects at Inventory Relation / Batch grain; it can read synced dates.
- Allocation Engine was not rewritten. True per-layer picking is a follow-up (around Stage 20.3).

## Age buckets

Configurable defaults: 0-30 / 31-60 / 61-90 / 91-180 / 181-365 / 365+ (`inventory_aging_bucket_config`).

## Weighted average age

Weighted by layer `remaining_quantity`: sum(age_days * qty) / sum(qty).

## Slow-moving rules

Configurable: `NO_OUTBOUND_30/60/90/180_DAYS`, `NO_MOVEMENT_365_DAYS`; flags separate `isAgeOld` / `isNoOutbound` / `isNoMovement` / `isHighQuantity`.

## Expiry rules

EXPIRED / 0-30 / 31-60 / 61-90 / 90+ / NO_EXPIRY (from layer `expiry_date`).

## Historical rebuild

`InventoryAgingRebuildService`: dry-run | preview | commit + checkpoint + resume.

- Does not modify on_hand / revision / Reservation / shipped_quantity
- Does not create formal stock-adjustment Transactions
- Idempotent: commit replaces derived layers

## Reconciliation

`InventoryAgingReconcileService`: layer remaining vs on_hand; optional Audit Anomaly writes.

## Anomalies & Audit

`aging_source_missing`, `aging_layer_quantity_mismatch`, `aging_layer_negative_quantity`, `aging_layer_exceeds_on_hand`, `aging_expiry_before_receipt`, `aging_unknown_receipt_date`, `aging_outbound_layer_missing`, `aging_rebuild_conflict`, `aging_cost_missing` => `audit_anomalies`.

## UI / IPC / Permissions

- Page: inventory aging (zh: 库存库龄 / it: Analisi anzianita scorte)
- IPC: `wms:aging:*` (dashboard / relations / layers / buckets / rules / rebuild / reconcile / allocation-note)
- Permissions: `aging.view` | `aging.rebuild` | `aging.configure` | `aging.reconcile` (operator: view only)

## Performance

Relation-level aggregation; rebuild checkpoints per relation. No dedicated million-row perf script; full suite passed.

## Tests & gates

| Gate | Result |
|------|--------|
| Tests | **821** passed / **88** files |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

## Boundary confirmation

| Question | Answer |
|------|------|
| Rebuild modifies on_hand? | **No** |
| Rebuild modifies revision? | **No** |
| Rebuild creates adjustment Transactions? | **No** |
| Modifies Reservation? | **No** |
| Modifies shipped_quantity? | **No** |
| Includes ERP? | **No** |
| Includes Carrier? | **No** |
| Includes Packing extension? | **No** |
| Next stage started? | **No** (stopped for 20.0 acceptance) |

## Next roadmap (not started)

20.1 ABC -> 20.2 putaway -> 20.3 pick optimization 2.0 -> 20.4 heatmap -> 20.5 cycle count -> 20.6 replenishment
