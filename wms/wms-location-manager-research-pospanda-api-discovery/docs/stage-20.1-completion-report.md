# Stage 20.1 Completion Report — ABC Classification & Inventory Turnover

## Identity

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Branch | `feature/abc-turnover-20.1` |
| Start Commit | `4f186d1496b9e98604fb7264c8015304e04abd58` (Stage 20.0 PASS + roadmap) |
| Feature Commit | `64b8bf8a474b496107c449c286c407c18c16fd67` |
| Final HEAD | `64b8bf8a474b496107c449c286c407c18c16fd67` |
| Workspace | clean |

## Stage Scope Check

Passed — WMS inventory analysis only; no ERP/Carrier/Packing/Finance/Purchase/Sales; no stock mutations; Stage 20.2 not started.

## Documents

- `docs/stage-20.1-abc-turnover-readiness.md`
- `docs/stage-20.1-legacy-abc-turnover-audit.md`
- `docs/SIGLOW_WMS_ROADMAP.md` (read before start)

## Migration

`035_abc_turnover_core` — policies, calculation runs, product metrics, versioned classification results, demand variability, turnover snapshots, structure alerts.

## Core design

| Topic | Decision |
|-------|----------|
| Formal demand | `outbound_shipment` inventory transactions only (HIGH) |
| Frequency | Count of formal shipment documents (`outboundShipmentCount`) |
| Value ABC | Only when reliable `unit_cost` exists; missing cost ≠ 0 |
| Average inventory | Opening/closing average, flagged `estimated` |
| Turnover | qty_out / avg_inventory; DIO = periodDays / turnover; NO_TURNOVER → null DIO |
| Days of supply | available / avg_daily; NO_DEMAND when avg_daily = 0 |
| Sell-through SKU | SKUs with outbound / SKUs with stock |
| XYZ | Weekly CV; X≤0.5, Y≤1.0, else Z; zero mean → UNCLASSIFIED |
| ABC | Sort by metric desc → cumulative contribution → A/B/C thresholds |
| Aging | Reuses Stage 20.0 metrics (weighted age, oldest, last movement) |
| Preview vs commit | Preview does not set `is_current`; commit versions + preserves history |
| Idempotent commit | Unique on warehouse+policy+payload_hash |

## UI / IPC / Permissions

- Page: ABC与库存周转 / Classificazione ABC e rotazione scorte
- IPC: `wms:abc:*`
- Permissions: `abc.view|run|preview|commit|policy-view|policy-manage|export|alert-view|supervise`

## Gates

| Gate | Result |
|------|--------|
| Tests | **836** passed / **89** files |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

## Boundary confirmation

| Question | Answer |
|----------|--------|
| on_hand changed by analysis? | **No** |
| revision changed? | **No** |
| inventory transactions added by analysis? | **No** |
| Reservation changed? | **No** |
| shipped_quantity changed? | **No** |
| Allocation / Picking changed? | **No** |
| Replenishment / PO created? | **No** |
| ERP / Carrier / Packing? | **No** |
| Stage 20.2 started? | **No** |

## Known limits

- Product category/brand/supplier/sale price absent — filters N/A
- Returns / shipment reversal not formal — net outbound = confirmed outbound only
- Average inventory is **estimated** (opening/closing), not daily snapshots
- XLSX export returns CSV content with format hint (Excel-compatible); dedicated binary XLSX not required
- Allocation still relation/batch grain (Stage 20.0 note; fix in 20.3)
- No dedicated 100k/1M perf script this stage; full suite passed

## Next (not started)

Stage 20.2 Smart putaway — wait for acceptance.
