# Stage 20.2 Completion Report — Smart Putaway & Location Recommendation

## Identity

| Field | Value |
|-------|-------|
| 项目路径 | `D:\CursorProjects\wms-location-manager` |
| 分支 | `feature/smart-putaway-20.2` |
| 起始 Commit | `0c52e7d3b0a8aaa08fb667f4d34f2897b7130ee5` |
| 功能 Commit | `e42286415187993540c90149b21d9c7c875960ee` |
| 最终 HEAD | `8b27cde813ae10238b1ede2b40200449d137e032` |
| 工作区 | clean |
| Migration | `036_smart_putaway_core` |

## Stage Scope Check

- 属于 WMS 核心：**是**（上架 / 库位推荐）
- 只做上架和库位推荐：**是**
- 不做 ERP / Carrier / Packing 扩展 / 财务 / 采购 / 销售：**是**
- 不修改 Allocation / Picking：**是**
- 不开始 Stage 20.3：**是**

## Architecture

```
PutawayTaskService → PutawayRecommendationService (preview, hard filter + score)
                   → PutawayExecutionService → InventoryService.transferInventory
```

推荐阶段只读；正式上架仅经 `InventoryService.transferInventory`。

## Deliverables

| Area | Status |
|------|--------|
| Putaway Policy / Task / Task Item | ✅ |
| Capacity Profile (location columns) | ✅ |
| Compatibility hard filters | ✅ |
| Recommendation Run / Candidates / Recommendations | ✅ |
| Override + Events + Exceptions | ✅ |
| Soft capacity lease (not stock) | ✅ |
| Client event idempotency | ✅ |
| UI 智能上架 / Stoccaggio intelligente | ✅ |
| PDA step UI + zh/it | ✅ |
| IPC `wms:putaway:*` | ✅ |
| Permissions | ✅ |
| Legacy bypass → Audit Anomaly | ✅ |

## Gates

| Gate | Result |
|------|--------|
| Automatic tests | 851 passed / 90 files |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS (036 applied) |
| build | (see commit) |

## Boundaries confirmed

| Check | Result |
|-------|--------|
| 直接修改库存 | **否**（仅 transfer） |
| 绕过 InventoryService | **否** |
| 库存总量守恒 | **是**（来源↔目标） |
| 修改 Reservation | **否** |
| 修改 shipped_quantity | **否** |
| 修改 Allocation | **否** |
| 修改 Picking | **否** |
| ERP / Carrier / Packing | **否** |
| Stage 20.3 | **未开始** |

## Known limits

- 拣货距离为可解释近似（`estimated`），非完整路径图精确距离
- 入库完成仍可直接写入最终库位；本阶段新增独立 Putaway Task 流程，不改写历史入库 complete 语义
- 大规模性能（100k locations）未跑专用 perf harness；单元路径已覆盖硬过滤/评分/执行/幂等/并发容量

## Docs

- `docs/stage-20.2-smart-putaway-readiness.md`
- `docs/stage-20.2-legacy-putaway-audit.md`
- `docs/stage-20.2-completion-report.md` (this file)
