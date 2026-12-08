# Stage 20.6 Completion Report — Picking-Face Replenishment

## Baseline / Git

| Field | Value |
|-------|-------|
| 项目路径 | `D:\CursorProjects\wms-location-manager` |
| 分支 | `feature/replenishment-20.6` |
| 起始 Commit | `b55e97ab83fdf0a2cc4716d6e4c1ff072f9d7108` |
| 功能 Commit | `10a300d66e27b5ca3eba75981a0b52b72f9cc4de` |
| 最终 HEAD | `97196c1ad9e0767aeb4f76352a825c01ceed1a6d` |
| Ancestor gate | `7bbc1889…` ⊆ HEAD baseline — SUCCESS |
| 工作区 | clean |

## Stage Scope Check

```text
属于 WMS 核心补货
复用现有库存、移库、Allocation、Reservation、Picking 和 Wave
复用 Stage 20.1 ABC / Velocity
复用 Stage 20.2 Smart Putaway
复用 Stage 20.3 Smart Picking
复用 Stage 20.4 Warehouse Map
复用 Stage 20.5 Cycle Count 风险数据
正式移库只走 InventoryService.transferInventory
无 ERP
无 Carrier
无 Packing 扩展
无财务
无采购
无销售
不开始 Stage 20.7
```

## Deliverables

| Area | Detail |
|------|--------|
| Migration | `040_replenishment_core` |
| Policy | Versioned `replenishment_policies` |
| Picking-Face Profile | `replenishment_location_profiles` (min/max/safety/target/case) |
| Run / Suggestion / Task / Item | Preview → Commit → PDA execute |
| Source Candidate | Top-N scored (FIFO/FEFO, batch, case, distance, …) |
| Replenishment Allocation | Source hold (not order reservation) |
| Capacity Reservation | Target lease; included in LocationCapacityService occupancy |
| Event / Exception / Metric | Tables + dashboard/metrics APIs |
| Triggers | MIN_MAX, SAFETY_STOCK, ORDER_DRIVEN, WAVE_DRIVEN, SHORT_PICK_RECOVERY, MANUAL, SCHEDULED_REVIEW |
| Gap calc | Main-only projected_available / need |
| FIFO/FEFO | Candidate scoring + `transferInventory({ agingStrategy })` |
| Preview | No stock move |
| Commit | Holds + capacity lease; no transfer |
| Execute | `ReplenishmentExecutionService` → `InventoryService.transferInventory` |
| Heatmap | `replenishment_need`, `replenishment_frequency`, `replenishment_delay` |
| UI | 补货管理 / Rifornimento ubicazioni di prelievo |
| IPC | `wms:replenishment:*` |
| Permissions | `replenishment.*` Main-enforced |
| Legacy Guard | `replenishment_legacy_bypass_attempt` |

## Gates

| Gate | Result |
|------|--------|
| Tests | **95 files / 916 tests / 0 failed / 0 skipped** |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS (`040_replenishment_core`) |
| build | PASS |

## Perf (sample file SQLite)

See `docs/stage-20.6-replenishment-perf.json` (2k products/locations, 400 profiles):

- Dashboard ~1ms, Preview ~169ms, Commit 400 tasks ~234ms  
- Full 100k/1M: `REPL_PERF_FULL=1 npx tsx scripts/perf-replenishment-20.6.ts`

## Boundary confirmations

| Question | Answer |
|----------|--------|
| 是否直接修改库存 | No (execute only via InventoryService) |
| 是否绕过 InventoryService | No |
| 仓库总库存是否守恒 | Yes (transfer out/in) |
| 是否消费 Reservation | No |
| 是否修改 shipped_quantity | No |
| 是否覆盖 Allocation | No |
| 是否覆盖 Picking | No |
| 是否包含 ERP / Carrier / Packing | No |
| 是否开始 Stage 20.7 | No |

## Known limits

- Location roles: pick-face=`picking`, reserve/bulk≈`storage` (no separate reserve/bulk enums yet)
- Wave block strategy recorded; does not rewrite Wave engine semantics
- Perf report uses scaled sample by default; full-scale optional

## Docs

- `docs/STAGE_20_6_REPLENISHMENT_READINESS.md`
- `docs/STAGE_20_6_LEGACY_REPLENISHMENT_AUDIT.md`
- `docs/stage-20.6-replenishment-perf.md`
