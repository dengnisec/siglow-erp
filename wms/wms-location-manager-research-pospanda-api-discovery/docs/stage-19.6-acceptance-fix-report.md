# Stage 19.6 验收修复报告

## Identity

| 项 | 值 |
|---|---|
| 项目路径 | `D:\CursorProjects\wms-location-manager` |
| 分支 | `feature/dynamic-reallocation-19.6` |
| 修复前 Commit | `641e0f0dd257d2ed176ef5d9c13b51c77b7c0c10` |
| 修复后功能 Commit | `fdbf270e0f7c647ce89785b6438d62e13a4adf14` |
| 最终 HEAD | `fdbf270e0f7c647ce89785b6438d62e13a4adf14` |
| 工作区 | 干净（含 hash 记录 tip） |

## 修复一：Wave Short → Reallocation Request

### 接线位置
`WavePickingExecutionService.reportShort`  
在写入 short / scan / exception 后，对每个 short 的 `wave_item` 调用：

```text
DynamicReallocationService.createRequest({ sourceType: "wave_shortage", ... })
```

### Request 幂等键
- DB unique open request per `wave_item_id`（migration `ux_reallocation_requests_one_open_per_wave_item`）
- Service：同 `wave_item_id` 且 status ∈ open/searching/candidate_ready/awaiting_decision/approved/partially_approved → 返回已有 Request
- Client event replay：`(device_id, client_event_id)` 短路，不重复加 short

### 关联字段
`wave_id` / `wave_item_id` / `outbound_order_id` / `outbound_order_line_id` / `original_allocation_id` / `original_reservation_id` / `product_id` / `original_batch_no` / Main 聚合的 `required_recovery_quantity`

### Wave Recovery Task / Patch 规则
- Apply 时若 Wave `completed` / `completed_with_shortage` / `cancelled` → `wave_completed_before_patch`
- `conflict` → `execution_patch_conflict`；`stale` → `wave_stale`
- 主路线无未完成 Stop 时：`patch_kind = recovery_task_created`（追加 Stop/Item，不覆盖历史）
- 主路线仍有未完成 Stop：`wave_stop_added`
- 仅追加发生 Short 的订单的补拣 Stop/Item；其他订单不变
- 原 Short Event / Scan / Wave Item / Route 历史保留；`recovered_quantity` 累加

## 修复二：隔离旧 AllocationService.reallocate

### 所有调用方
| 调用方 | 路径 |
|---|---|
| `AllocationService.prePickingReallocate` | 正式入口（新增） |
| `AllocationService.reallocate` | deprecated 别名 → `prePickingReallocate` |
| `AllocationService.recalculate` | → `prePickingReallocate` |
| IPC `wms:allocation:reallocate` | `electron/ipc/allocationHandlers.ts` → `prePickingReallocate` |
| UI | `OutboundOrderCorePage` → `allocationRecalculate`（预拣） |
| 测试 | `allocationConcurrency` 等预拣场景 |

### 新增 Guard
1. `assertPrePickingReallocateAllowed` — Wave 成员 / Picking 已开始 / picked / short / scan → 写 `audit_anomalies` + `legacy_reallocation_bypass_attempt`
2. `assertNotLegacyReallocationBypass` — 扩展禁用来源（含 `short_pick_recovery` / `wave_short_recovery`），可选写 anomaly
3. `recordLegacyReallocationBypassAttempt` — Stage 18.2 append-only anomaly

执行中恢复必须走：`DynamicReallocationService` → `ReallocationDecisionService` → `ExecutionPatchService`

## 新增测试

`tests/waveReallocationAcceptance.test.ts`：
- Wave Short 自动创建 Request
- 重复 Wave Short / createRequest 100 次幂等
- 只影响对应订单
- Wave Recovery Task 正确建立
- Wave completed 后拒绝 Patch
- Replacement Reservation 不超卖（active ≤ on_hand）
- 未开始 Picking 旧入口可用
- Picking 已开始 / picked / short / wave 拒绝
- 绕过写 Audit Anomaly

## 门禁

| 项 | 结果 |
|---|---|
| 测试 | **788** passed / **86** files |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| build | PASS |

## 库存边界

| 项 | 结果 |
|---|---|
| on_hand | 未修改 |
| inventory revision | 未修改 |
| inventory_transactions | 无新增 |
| shipped_quantity | 未增加 |
| Shipment | 未完成 |
| Stage 19.7 | 未开始 |
