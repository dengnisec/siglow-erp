# Mobile Count API (Stage 16.3 + 16.4)

SIGLOW WMS 局域网移动粗盘接口。安卓 QuickCount 上传接入现有 Stage 16.2 `StocktakeQuickService`，**不调整正式库存**。

## Schema 版本（相互独立）

| 协议 | 常量 | 值 |
|------|------|-----|
| 上传 | `mobileUploadSchemaVersion` | 1 |
| 目录 | `catalogSchemaVersion` | 1 |
| 配置二维码 | `configSchemaVersion` | 1 |
| 多 PDA 任务 | `jobSchemaVersion` | 1 |

## Base URL

```text
http://<LAN-IP>:8080
```

## Headers

| Header | 说明 |
|--------|------|
| `Authorization: Bearer <token>` | 推荐 |
| `X-API-Token: <token>` | 兼容备用 |
| `X-Device-ID: PDA-01` | 设备名 |
| `Idempotency-Key: <key>` | 幂等键；**每个 revision 必须使用新 key** |
| `Content-Type: application/json` | POST 必填 |

## GET /api/mobile/ping

```json
{
  "ok": true,
  "server": "SIGLOW-WMS",
  "version": "0.1.0",
  "apiVersion": "1",
  "serverTime": "ISO-8601",
  "timezone": "Europe/Rome",
  "features": {
    "quickCountUpload": true,
    "transactionUpload": true,
    "catalogSync": true,
    "configQr": true,
    "mobileJobs": true,
    "productLookup": true
  }
}
```

## POST /api/mobile/count-sessions

兼容安卓 v0.1.0（仅 `items`）与 16.4 字段：`sessionId`、`revision`、`jobId`、`assignmentId`、`assignmentRevision`、`catalogVersion`、`transactions`。

### 幂等规则（Stage 16.4 修正）

1. **相同 Idempotency-Key + 相同 payload hash** → `duplicate: true`，不写库
2. **相同 Idempotency-Key + 不同 payload hash** → 始终 `409 IDEMPOTENCY_CONFLICT`（**即使 revision 更高**）
3. **新 key + 更高 revision**，且粗盘仍为 `draft/counting` → 新建不可变 upload 行，更新同一 quick 单；历史 upload **不覆盖**
4. **更低 revision** → `409 STALE_REVISION`
5. **review / completed** → `409 SESSION_LOCKED`

会话识别：`device_id` + `mobile_session_id`（优先）或 `mobile_session_code` + `mobile_revision`。

warnings 示例：

```json
"warnings": [
  { "code": "LEGACY_CLIENT", "message": "客户端未上传稳定 sessionId" },
  { "code": "LEGACY_TRANSACTIONS", "message": "未上传流水明细…" }
]
```

## 目录 API

见 [MOBILE_CATALOG_SYNC.md](./MOBILE_CATALOG_SYNC.md)

- `GET /api/mobile/catalog/manifest`
- `GET /api/mobile/catalog/products`

## 多 PDA 任务

见 [MOBILE_MULTI_PDA.md](./MOBILE_MULTI_PDA.md)

- `GET /api/mobile/count-jobs?deviceId=`

## 配置二维码

见 [MOBILE_CONFIG_QR.md](./MOBILE_CONFIG_QR.md)

## 禁止

- 自动调整正式库存
- 写 `inventory_transactions`
- 覆盖历史 upload 记录
- 同一 Idempotency-Key 接受不同 payload
