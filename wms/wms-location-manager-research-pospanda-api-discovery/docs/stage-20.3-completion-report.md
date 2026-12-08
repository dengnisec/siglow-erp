# Stage 20.3 Completion Report — Smart Picking Optimization 2.0

## Identity

| Field | Value |
|-------|--------|
| 项目路径 | `D:\CursorProjects\wms-location-manager` |
| 分支 | `feature/smart-picking-20.3` |
| 起始 Commit | `0d2495c059bba73eee3b152be04677f3c85aaf2b` |
| 功能 Commit | `5f174fb7706ad05247d03e40d26c5ea28bbab038` |
| 最终 HEAD | `50c61d851252ea350218a48224d57ff253541fbb` |
| 工作区 | clean |

## Stage Scope Check

| Check | Result |
|-------|--------|
| 属于 WMS 核心拣货优化 | PASS |
| 复用 Allocation / Reservation / Routing / Wave | PASS |
| 处理 Stage 20.0 Aging Layer 逐层分配遗留 | PASS |
| 不做 ERP | PASS |
| 不做 Carrier | PASS |
| 不做 Packing 扩展 | PASS |
| 不做采购 / 销售 / 财务 | PASS |
| 不修改正式发货语义 | PASS（扣减仍仅 Shipment Confirmation） |
| 不开始 Stage 20.4 | PASS |

## Smart Picking Readiness Report

见 `docs/stage-20.3-smart-picking-readiness.md`。

## Legacy Picking Audit

见 `docs/stage-20.3-legacy-picking-audit.md`。

正式入口：`PickingOptimizationService` → `AllocationService.commitLayerBoundPlan` → Reservation（`aging_layer_id`）→ `RoutingService` / `PickingTaskService`。

## Migration

`037_smart_picking_optimization`（append-only）

- `inventory_reservations.aging_layer_id` / `outbound_allocations.aging_layer_id`
- `picking_policies` / `picking_policy_versions`
- `picking_optimization_runs` / `picking_plan_candidates` / `picking_plan_results` / `picking_plan_lines`
- `picking_score_breakdowns` / `picking_strategy_comparisons`
- `picking_congestion_snapshots` / `picking_operator_load_snapshots`
- `picking_optimization_events` / `picking_optimization_exceptions`

## Deliverables

| Topic | Status |
|-------|--------|
| Picking Policy + Policy Version | Yes（append-only） |
| Optimization Run | Yes（preview / commit / compare） |
| Plan Candidate Top-N | Yes（策略变体，通常 3） |
| Plan Result / Plan Line | Yes |
| Score Breakdown | Yes |
| Strategy Comparison | Yes |
| Congestion Snapshot | estimated |
| Operator Load Snapshot | advisory |
| Aging Layer Allocation | Yes — 候选精确到层 |
| Aging Layer Reservation | Yes — 绑定 `aging_layer_id` |
| FIFO / FEFO | Yes — 按层排序 |
| 整箱优先 | Yes — 仅可靠 `units_per_carton` |
| 少拆零 / 少库位 / 少批次 / 碎片化 | scored |
| 距离模型 | estimated，标注 `distance_quality` |
| 路线算法 | LOCATION_SEQUENCE + NN reorder |
| 订单优先级 | 正式字段 `outbound_orders.priority` |
| Wave 优化 | IPC 多订单 Preview/Commit 包装 |
| Preview | 不写 Reservation / Allocation / on_hand |
| Commit | Allocation + 层 Reservation + Route + Picking Task；不扣 on_hand |
| Snapshot / input_hash | Yes — 库存/层/订单变化过期 |
| Payload Hash / 幂等 | `client_event_id` |
| 部分分配 | policy-gated |
| 短拣 / 动态重分配 | release 层 Reservation 后 recommit |
| 人工覆盖 | overrideReason + 备选计划 |
| Legacy Guard | Yes |
| UI 智能拣货 / Prelievo intelligente | Yes |
| PDA UI | 整箱/零拣/received/expiry/原因 |
| Dashboard | Yes |
| 策略配置 | Yes |
| IPC / API `wms:smart-picking:*` | Yes |
| 权限 | Main `assertSmartPickingPermission` |
| Electron Security | Renderer 不提交可信可用量/评分/优先级 |
| 国际化 | zh-CN / it-IT |

## Boundary confirmations

| Question | Answer |
|----------|--------|
| 是否真正按 Aging Layer 分配 | **Yes** |
| 是否修改 on_hand（Preview/Commit） | **No** |
| 是否新增库存扣减 Transaction（Preview/Commit） | **No** |
| 是否修改 shipped_quantity | **No** |
| 是否绕过 Reservation | **No** |
| 是否绕过 Allocation | **No** |
| Shipment 消耗对应层 | **Yes**（`preferredLayerIds`） |
| 是否包含 ERP | **No** |
| 是否包含 Carrier | **No** |
| 是否包含 Packing 扩展 | **No** |
| 是否开始 Stage 20.4 | **No** |

## Tests / gates

| Gate | Result |
|------|--------|
| `tests/smartPicking.test.ts` | 16 passed |
| full `npm test` | 91 files / **867** tests PASS |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS（037 applied） |
| build | PASS |
| 自动测试数量 | 867 |

## Git Hash

| Role | Hash |
|------|------|
| Stage 20.2 baseline / 起始 | `0d2495c059bba73eee3b152be04677f3c85aaf2b` |
| 功能 Commit | `5f174fb7706ad05247d03e40d26c5ea28bbab038` |
| 最终 HEAD | `50c61d851252ea350218a48224d57ff253541fbb` |

## Concurrency / Performance

- 同层竞争：硬校验层可用量，禁止超卖
- Commit 100 次重放：`client_event_id` 幂等
- Preview 后库存变化：Snapshot 过期拒绝 Commit
- 大规模 p95：未跑专用 perf harness；功能验收不阻塞（已知限制）

## Known limits

- 距离质量多为 **estimated**，不得标为 exact
- Wave 为多订单 Preview/Commit 包装；容器级均衡仍复用既有 Wave 服务
- 拥堵评分为 **estimated**（非 RTLS）
- 百万级数据 p95 需后续 perf 报告

## Manual acceptance

对照 Stage 简报 §四十：Preview Top-3、FIFO/FEFO 层级、整箱、硬过滤、Commit 绑定层、Snapshot 过期、幂等、部分分配、Shipment 消费对应层、短拣释放、超卖阻断、中意文、Preview/Commit 不改 on_hand、无 ERP/Carrier/Packing、未开始 20.4。
