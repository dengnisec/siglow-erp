# Mobile Device Registry (Stage 16.6)

## 目标

在 WMS 移动盘点页维护轻量 **PDA 设备登记**（不是 MDM）：记录最近在线、APP 版本与启用状态，支持管理员禁用/启用，并在 ping 响应中协商版本。

## 数据模型（migration `016_mobile_device_registry`）

### `mobile_devices`

| 字段 | 说明 |
|------|------|
| `device_id` | UNIQUE，PDA 设备 ID |
| `device_name` | 可选显示名 |
| `last_app_version` / `last_android_version` | 最近上报版本 |
| `last_seen_at` | 最近 ping/上传 |
| `last_catalog_version` | 最近目录版本 |
| `last_upload_at` | 最近上传时间 |
| `current_assignment_id` | 可选当前 assignment |
| `token_ok` | Token 校验是否成功 |
| `status` | `ACTIVE` / `DISABLED` / `OUTDATED` / `NEEDS_ATTENTION` / `UNREGISTERED` |
| `allow_use` | 1=允许使用，禁用时为 0 |
| `notes` | 备注 |

### `mobile_device_audit`

禁用/启用、自动登记、状态变更等操作审计：`device_id`, `action`, `operator_name`, `note`, `created_at`。

## 行为

1. **首次 ping/上传**：自动软登记；无 `appVersion` 时可标记 `UNREGISTERED`（兼容 v0.1.x）。
2. **管理员禁用**：`status=DISABLED`，`allow_use=0`，写审计。
3. **禁用后 ping**：仍返回 HTTP 200，带 `deviceStatus: DISABLED` 与 warning；**不**强制断开。
4. **禁用后 claim**：拒绝，错误码 `DEVICE_DISABLED`。
5. **禁用后上传**：仍接收并落库（不丢弃本地数据），上传状态置为 `NEEDS_REVIEW`，响应 warning `DEVICE_DISABLED_REVIEW_REQUIRED`。
6. **重新启用**：恢复 `ACTIVE` / `allow_use=1`，写审计。
7. **版本低于推荐版**：`OUTDATED` + ping warning `APP_VERSION_OUTDATED`；旧版仍可上传（仅警告）。

## Ping 扩展字段

```json
{
  "minimumSupportedAppVersion": "0.1.0",
  "recommendedAppVersion": "0.2.0",
  "latestAppVersion": "0.2.0",
  "deviceStatus": "ACTIVE",
  "warnings": []
}
```

查询参数（可选）：`deviceId`, `appVersion`, `androidVersion`, `catalogVersion`；也可通过 `X-Device-ID` 传设备 ID。

版本比较使用语义化版本（非字符串排序）。

## IPC

- `wms:mobile:devices:list` → `mobileListDevices`
- `wms:mobile:device:set-status` → `mobileSetDeviceStatus({ deviceId, action: "disable"|"enable" })`

## 相关

- [MOBILE_COMPATIBILITY.md](./MOBILE_COMPATIBILITY.md)
- [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)
