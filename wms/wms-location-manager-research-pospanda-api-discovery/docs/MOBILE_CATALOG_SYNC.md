# Mobile Catalog Sync (Stage 16.4)

## 目标

向安卓 PDA 下发产品名称、SKU、主/附加条码与货位，支持离线显示；**未知条码仍可粗盘**。不下发采购价、成本、利润、客户/供应商敏感信息、正式库存数量。

## Schema

- `catalogSchemaVersion` = **1**

## API

### GET `/api/mobile/catalog/manifest`

```json
{
  "ok": true,
  "schemaVersion": 1,
  "catalogVersion": "内容hash前缀",
  "generatedAt": "ISO-8601",
  "productCount": 10000,
  "barcodeCount": 13000,
  "locationCount": 12000,
  "fullSyncRequired": false
}
```

### GET `/api/mobile/catalog/products`

查询参数：

| 参数 | 说明 |
|------|------|
| `mode` | `full`（默认）或 `incremental` |
| `since` | 增量：仅 `updated_at > since` 的产品 + tombstones |
| `cursor` | 分页游标（上一页最后一个 `productId`） |
| `limit` | 1–2000，默认 500 |

响应含 `products[]`、`tombstones[]`、`nextCursor`、`hasMore`、`catalogVersion`。

产品字段：`productId`、`sku`、`name`、`primaryBarcode`、`barcodes[]`、`locations[{locationCode,isPrimary}]`、`active`、`updatedAt`。

Tombstone：

```json
{
  "entityType": "barcode|product|location_binding",
  "entityId": "...",
  "deleted": true,
  "updatedAt": "..."
}
```

## 删除 / 停用

- `products.is_active = 0`：停用，增量仍下发 `active:false`
- 物理删除产品：写入 `catalog_tombstones`，安卓必须删除本地记录
- 条码删除 / 货位解绑：同样走 tombstone，**禁止安卓永久保留已删条码**

## 安卓本地（Stage 16.5 原子 generation）

表：
- `catalog_generation`（DOWNLOADING / VALIDATING / SWITCHING / ACTIVE / FAILED / ABANDONED）
- `catalog_products` / `catalog_barcodes` / `catalog_locations`（均含 `generation_id`）
- `catalog_sync_state.active_generation_id`

正式查询**只读** `active_generation_id`。

同步策略（全量 / 重新下载 / 增量统一）：

1. 创建 staging generation（正式目录不动）
2. 增量：先复制 active → staging，再写入变更与 tombstone
3. 分页全部写入 staging
4. 校验后**单事务**切换 `active_generation_id`
5. 失败：删除 staging 数据，active 与 `catalogVersion` 不变

「重新下载完整目录」**禁止**先清空正式目录。APP 启动时清理未完成 staging，永不误删 ACTIVE。

扫码展示：

| 本地结果 | UI | 是否可累计 |
|----------|-----|------------|
| 唯一匹配 | 名称/SKU/货位 | 是 |
| 未匹配 | 未知商品 | 是 |
| 歧义 | 多商品提示 | 是（保存原始条码） |
| 停用 | 已停用提示 | 是（默认） |

## 恢复失败同步

1. 保留现有目录继续盘点
2. 检查 WMS 服务与 Token
3. 重试增量；仍失败则「清除并重新同步」（会短暂清空，请在网络稳定时执行）
