# Mobile Config QR (Stage 16.4+) / Assignment QR (Stage 16.5)

本文区分两类二维码，避免把**连接配置**与**任务领取**混用。

---

## A. 配置二维码（Config QR）

**用途：** 把 PDA 连到 WMS 局域网 API（host / port / 可选 token）。

```json
{
  "type": "siglow-quickcount-config",
  "schemaVersion": 1,
  "serverUrl": "http://192.168.1.100:8080",
  "apiVersion": 1,
  "serverName": "SIGLOW-WMS",
  "token": "仅用户明确选择包含时出现",
  "generatedAt": "2026-07-19T22:00:00.000Z"
}
```

| 项 | 值 |
|----|-----|
| `type` | `siglow-quickcount-config` |
| schema | **1**（独立于 upload/catalog/job schema） |
| Token | 默认**不包含**；含 Token 时 UI 必须警告 |

### WMS 操作

1. 打开 **移动粗盘**
2. 启动局域网服务并确认 LAN URL
3. （可选）勾选「二维码包含 Token」——仅受控环境
4. 显示 / 复制 JSON / 下载 PNG / 打印

### 安卓导入

1. 扫码头楔入 JSON  
2. 剪贴板粘贴  
3. 可选摄像头扫码（QuickCount ≥ 0.1.3）  
4. 手工填写主机/端口/Token  

解析后预览，**用户确认才保存**。

---

## B. 任务领取二维码（Assignment / Claim QR）

**用途：** 领取某一 job 分区（含 claim token），**不是**替换服务器配置的主路径（payload 可含 `serverUrl` 供校验）。

```json
{
  "type": "siglow-quickcount-assignment",
  "schemaVersion": 1,
  "serverUrl": "http://192.168.1.100:8080",
  "jobId": "...",
  "assignmentId": "...",
  "claimToken": "...",
  "jobName": "...",
  "zoneName": "A",
  "expiresAt": "..."
}
```

| 项 | 值 |
|----|-----|
| `type` | `siglow-quickcount-assignment`（以实现为准） |
| 安全 | claim token 一次性/可过期；日志脱敏 |

详见 [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)。

### 安卓导入（≥ 0.1.3）

设置页「任务领取」：楔入 / 剪贴板 / 可选摄像头 → 预览 → 确认 claim → 创建本地会话。

---

## 对比

| | Config QR | Assignment QR |
|--|-----------|-----------------|
| 目的 | 连上 WMS | 领取分区任务 |
| Token 种类 | API Token（可选） | Claim token |
| 何时扫 | 首次配对 / 换机 | 每次新分区 |
| 能否互相替代 | 否 | 否 |

## 安全

- 含 API Token 的纸质/屏幕码等同口令泄露面  
- Claim QR 过期或撤销后立即失效  
- 日志只记录脱敏 JSON  

## 相关文档

- [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)
- [MOBILE_COUNT_WINDOWS_SETUP.md](./MOBILE_COUNT_WINDOWS_SETUP.md)
- [MOBILE_COMPATIBILITY.md](./MOBILE_COMPATIBILITY.md)
