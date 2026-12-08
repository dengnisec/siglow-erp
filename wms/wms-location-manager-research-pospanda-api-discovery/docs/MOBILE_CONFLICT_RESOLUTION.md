# Mobile Conflict Resolution (Stage 16.5)

## 目标

多 PDA 上传同一任务后，检测分区重叠、重复上传、数量分歧等冲突，并在进入粗盘审核前要求人工处理。

## 数据模型（migration 015）

- `mobile_count_conflicts` — 冲突主表（`OPEN` / `RESOLVED`）
- `mobile_count_conflict_audit` — 处理审计

## 冲突类型（示例）

| 类型 | 含义 |
|------|------|
| 分区重叠 / 多设备同区 | 多个 assignment 或设备覆盖同一 overlap_group |
| 同 assignment 多次上传 | 修订冲突 |
| 数量分歧 | 同条码不同数量 |
| MANUAL_REOPEN_CONFLICT | 人工重新打开 |

完整枚举见 `MobileConflictService` / `CONFLICT_TYPES`。

## 检测与门禁

- `MobileConflictService.detect(jobId)` 扫描并 upsert `OPEN` 行
- `MobileCountJobService.canEnterReview(jobId)`：
  - 若有 `OPEN` 冲突 → `OPEN_CONFLICTS`（**阻断完成/进入审核**）
  - 若有非 `UPLOADED`/`CANCELLED` 分区 → `ASSIGNMENT_PENDING:...`（警告未齐）

生产就绪面板会汇总全库 `OPEN` 冲突数与未完成分区数。

## 解决策略（WMS UI 冲突中心）

| 操作 | 说明 |
|------|------|
| 接受 A / 接受 B | 保留一侧上传 |
| 求和 | **危险**：仅当两机盘点不同实物；UI 二次确认 |
| 排除末次上传 | 丢掉最近一次 |
| 保持待处理 | 暂不结案 |

IPC：`mobileListConflicts` / `mobileResolveConflict`。

## 合并计划

`mobileConflictMergePlan.ts` 根据 resolution 生成上传纳入/排除集合，供后续审核/粗盘单引用。

## 相关文档

- [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)
- [MOBILE_MULTI_PDA.md](./MOBILE_MULTI_PDA.md)
- [MOBILE_PRODUCTION_CHECKLIST.md](./MOBILE_PRODUCTION_CHECKLIST.md)
