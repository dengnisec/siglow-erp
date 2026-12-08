# Mobile Compatibility

## 安卓版本能力

| 能力 | v0.1.0 | v0.1.1 (意语) | v0.1.2 (16.4) | v0.1.3 (16.5) | v0.2.0 (16.6) |
|------|--------|---------------|---------------|---------------|---------------|
| Ping / Upload items | ✅ | ✅ | ✅ | ✅ | ✅ |
| Idempotency-Key | sessionCode | sessionCode | `{code}-r{rev}` | `{code}-r{rev}` | `{code}-r{rev}` |
| 稳定 sessionId (UUID) | ❌ | ❌ | ✅ | ✅ | ✅ |
| 配置二维码导入 | ❌ | ❌ | ✅（剪贴板/楔入） | ✅ + 可选相机 | ✅ |
| 任务领取 / claim QR | ❌ | ❌ | ❌ | ✅ | ✅ |
| 产品目录同步 | ❌ | ❌ | ✅ | ✅ 原子 staging | ✅ |
| 扫码显示品名/SKU/货位 | ❌ | ❌ | ✅ | ✅ | ✅ |
| jobId / assignment 上传 | ❌ | ❌ | ✅（可选） | ✅ + claimId | ✅ |
| 未上传会话 JSON 备份 | ❌ | ❌ | ❌ | ✅ | ✅ + 恢复 |
| Ping 版本协商 / 设备状态 | ❌ | ❌ | ❌ | ❌ | ✅ |
| 中意双语 UI | ❌ | ✅ | ✅ | ✅ | ✅ |

## WMS Stage

| Stage | Commit 主题 |
|-------|-------------|
| 16.2 | quick count |
| 16.3 | mobile LAN upload |
| 16.4 | 幂等修复 + 配置 QR + 目录 + 多 PDA + 产品选择器 |
| 16.5 | assignment claim + 冲突中心 + 墓碑/原子目录 + 生产就绪 |
| 16.6 | 正式签名基线 v0.2.0 + 设备登记 + ping 版本协商 |

## 版本协商（WMS ping）

WMS 在 `/api/mobile/ping` 返回：

- `minimumSupportedAppVersion`: **0.1.0**（仍接受上传）
- `recommendedAppVersion` / `latestAppVersion`: **0.2.0**
- `deviceStatus` + `warnings`（如 `APP_VERSION_OUTDATED`、`DEVICE_DISABLED`）

低于推荐版只警告，不强制删除 PDA 本地数据。禁用设备禁止 claim，上传进入人工审核（见 [MOBILE_DEVICE_REGISTRY.md](./MOBILE_DEVICE_REGISTRY.md)）。

## 向后兼容

- v0.1.0 用 `sessionCode` 作幂等键、无 `items` 仍可上传为独立粗盘
- 无 `catalogVersion` / `transactions` / `jobId` 不拒绝
- 无 `sessionId` 时返回 `LEGACY_CLIENT` warning，仍按 `sessionCode` 识别
- 无 claim 的客户端仍可手工填写 job/assignment 字段（若 UI 暴露）；推荐升级到 0.2.0
- 无 `appVersion` 的旧客户端仍可 ping/上传；首次连接自动软登记设备

## 已知限制

- 工业扫码头仍是主路径；摄像头扫码为可选辅助
- 多 PDA 重叠分区需人工审核，不自动求和（见冲突中心）
- 目录全量重同步使用原子 staging：旧目录在新目录校验成功前保留
- Windows 防火墙须管理员**手动**放行，应用不会自动修改
- Debug 签名 APK 与正式签名 v0.2.0 无法覆盖安装，需备份后卸载再装（见 Android 升级文档）

## 相关文档

- [MOBILE_DEVICE_REGISTRY.md](./MOBILE_DEVICE_REGISTRY.md)
- [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)
- [MOBILE_CONFLICT_RESOLUTION.md](./MOBILE_CONFLICT_RESOLUTION.md)
- [MOBILE_PRODUCTION_CHECKLIST.md](./MOBILE_PRODUCTION_CHECKLIST.md)
- [MOBILE_CATALOG_SYNC.md](./MOBILE_CATALOG_SYNC.md)
