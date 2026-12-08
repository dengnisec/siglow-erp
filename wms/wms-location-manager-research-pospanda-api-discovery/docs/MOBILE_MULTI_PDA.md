# Multi-PDA Mobile Count Jobs (Stage 16.4)

## 模型

| 表 | 作用 |
|----|------|
| `mobile_count_jobs` | 总任务 |
| `mobile_count_job_assignments` | 分区 assignment（稳定 UUID） |
| `mobile_count_job_uploads` | assignment ↔ 原始 upload 关联 |

状态：`DRAFT` → `PUBLISHED` → `IN_PROGRESS` / `PARTIALLY_RECEIVED` → `READY_FOR_REVIEW` → `COMPLETED`（或 `CANCELLED`）。

`jobSchemaVersion` = **1**。

## 分区

任务可拆成 A/B/C 区或货位范围（如 A01–A20）。每个 assignment 有 `assignment_uuid` + `revision`。

下发示例：

```json
{
  "jobId": "JOB-...",
  "assignmentId": "ASN-...",
  "jobName": "2026年7月仓库粗盘",
  "zoneName": "A区",
  "locationFrom": "A01",
  "locationTo": "A20",
  "revision": 1
}
```

## API

- `GET /api/mobile/count-jobs?deviceId=` — 设备可执行任务
- 桌面 IPC：创建 / 发布 / 列表 / 详情 / `canEnterReview`

## 合并规则

- **非重叠** assignment：最终产品粗盘数 = 各有效 assignment 数量**之和**，写入**一张** `stocktake_orders.count_mode=quick`
- **重叠** assignment：标记 `OVERLAP_REVIEW_REQUIRED`，**不自动完成**总任务
- **同 assignment 重复上传**：走 Idempotency-Key + revision
- **同 assignment 不同设备**：默认 `DEVICE_CONFLICT`（除非任务 `allow_multi_device`）

进入总审核前提：

1. 必需 assignment 全部已上传
2. 无未处理重叠冲突
3. 无阻塞性 revision/设备冲突

## 与 Stage 16.2

最终只生成**一张** quick 粗盘单（`source_type=mobile_quick_count`），保留：总任务 → assignment → 原始 upload → 条码/产品合并 → quick order 关联。

禁止：自动调正式库存、写 `inventory_transactions`、调用 `adjustInventoryToQuantity`。

## 避免重叠

创建任务时为各分区设置不交叉的 `locationFrom`/`locationTo` 或不同 `zoneName`。UI 会在重叠时标记。

## 冲突处理

1. 查看总任务摘要中的 conflicts
2. 决定：求和 / 保留一份 / 重新盘点
3. 冲突未处理前不能进入 `READY_FOR_REVIEW`
