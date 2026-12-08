# Mobile Assignment Claim (Stage 16.5)

## 目标

把多 PDA 分区任务从「口头分配」变为可扫码领取（claim）：一台设备用一次性 claim token 绑定 `assignment`，避免两台 PDA 误领同一分区。

## 数据模型（migration 014）

`mobile_count_job_assignments` 新增：

| 字段 | 说明 |
|------|------|
| `claim_token` | 一次性领取令牌 |
| `claim_token_expires_at` | 过期时间 |
| `claim_token_one_time` | 是否一次性 |
| `claim_token_revoked_at` | 撤销时间 |
| `claimed_device_id` / `claimed_operator` / `claimed_at` | 领取方 |
| `claim_id` | 领取会话 ID |
| lease / sync / release 字段 | 租约与释放 |

审计表：`mobile_assignment_claim_audit`。

## WMS 操作

1. 创建并发布移动盘点任务
2. 为分区签发 claim token（IPC：`mobileIssueClaimToken`）
3. 生成 **任务二维码**（`type: siglow-quickcount-assignment`，见 [MOBILE_CONFIG_QR.md](./MOBILE_CONFIG_QR.md)）
4. 需要时可撤销 token 或释放 assignment（`mobileRevokeClaimToken` / `mobileReleaseAssignment`）

## HTTP API

```http
POST /api/mobile/jobs/{jobId}/assignments/{assignmentId}/claim
Authorization: Bearer <apiToken>
Content-Type: application/json

{
  "claimToken": "...",
  "deviceId": "PDA-01",
  "operatorName": "ops",
  "appVersion": "0.1.3"
}
```

成功后 assignment 状态进入已领取/进行中；重复领取同一 device 可幂等返回；其它设备领取会失败。

## 安卓（QuickCount ≥ 0.1.3）

设置页支持：

1. 扫码头楔入 / 剪贴板 / **可选摄像头** 导入任务 QR
2. 预览 job / zone / 过期时间
3. 确认后调用 claim，并创建带 `jobId` / `assignmentId` / `claimId` 的本地盘点会话

## 安全

- claim token 与 API Token 不同；日志必须脱敏
- 默认短有效期 + 一次性
- 撤销后旧 QR 立即失效

## 相关文档

- [MOBILE_CONFIG_QR.md](./MOBILE_CONFIG_QR.md) — 配置 QR vs 任务 QR
- [MOBILE_MULTI_PDA.md](./MOBILE_MULTI_PDA.md) — 多 PDA 任务模型
- [MOBILE_CONFLICT_RESOLUTION.md](./MOBILE_CONFLICT_RESOLUTION.md) — 冲突
