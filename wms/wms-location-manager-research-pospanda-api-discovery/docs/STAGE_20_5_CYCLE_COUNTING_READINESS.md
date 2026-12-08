# Stage 20.5 Cycle Counting Readiness Report

**Date:** 2026-08-01  
**Baseline HEAD:** `6cd46738c554da7328e8ca04ff03fafbbe7de0f0` (Stage 20.4 PASS)

## Scope confirmation

| Check | Result |
|---|---|
| WMS 核心盘点 | Yes |
| 复用 Stage 16 精细盘点 | Yes — `stocktake_orders` / `stocktake_items` |
| 复用 Stage 16.2 粗盘 | Yes — `StocktakeQuickService` |
| 复用 Stage 20.0 Aging | Yes — aging layers / days |
| 复用 Stage 20.1 ABC/XYZ | Yes — classification tables |
| 复用 Stage 20.4 Map/Heatmap | Yes — `count_variance` → real stocktake diffs |
| 库存差异修正只走 InventoryService | Required |
| 无 ERP / Carrier / Packing / 财务 / 采购 / 销售 | Confirmed |
| 不开始 Stage 20.6 | Confirmed |

## Existing capability audit (1–35)

| # | Area | Status | Notes |
|---|---|---|---|
| 1–2 | stocktake_orders / items | Ready | Migration 008; SoR for counts |
| 3–4 | quick / detailed | Ready | count_mode + quick entries/snapshot |
| 5–6 | count_mode / scope_payload | Ready | |
| 7–8 | snapshot qty / revision | Ready | ABA via expected qty + revision |
| 9–10 | ABA / conflict | Ready | StocktakeConcurrencyError |
| 11–12 | InventoryService.adjust + transactions | Ready | stocktake_adjustment path |
| 13 | Audit | Ready | via InventoryService |
| 14–16 | PDA / client_event_id / operator | Partial | mobile count + putaway pattern; extend |
| 17–20 | warehouse/zone/aisle/location | Ready | |
| 21–22 | ABC/XYZ / aging | Ready | Stage 20.1 / 20.0 |
| 23–24 | pick/putaway frequency | Partial | pick history + putaway tasks |
| 25 | historical count variance | Partial | stocktake_items.difference_quantity |
| 26–27 | location/capacity exceptions | Partial | map occupancy / exceptions |
| 28–29 | warehouse map / heatmap | Ready | Stage 20.4; count_variance stub |
| 30 | product value/cost | Limited | use available cost fields when present |
| 31–32 | count schedule/frequency | Missing | CycleCountPolicy |
| 33–35 | permissions / i18n / indexes | Extend | cycle-count.* roles |

## Design decision

**Append-only planning/governance layer** on top of existing stocktake ledger.  
Do **not** create a second count quantity ledger.  
`cycle_count_*` tables reference `stocktake_order_id` / `stocktake_item_id`.

## Gaps to close in 20.5

1. Policies, plans, plan items, tasks, assignments, reviews, approvals, events, exceptions, metrics  
2. Blind count Main-side data redaction  
3. Recount without overwriting first count  
4. Approval gate before InventoryService adjust  
5. Risk scoring + plan preview (no inventory mutation)  
6. Accuracy metrics formulas  
7. Real count variance heatmap  
8. cycle-count.* permissions + IPC + UI  
