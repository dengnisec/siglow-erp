# 移动粗盘 Windows 设置

## 启用服务

1. 打开 SIGLOW WMS 桌面端
2. 进入 **移动粗盘**
3. 查看顶部 **生产就绪检查**（ok / warn / block）
4. 勾选「启用移动端服务」
5. 监听地址选 **局域网 0.0.0.0**（扫码枪才能访问）
6. 设置端口（默认 8080）
7. **生成强 API Token（长度 ≥ 16）并启用强制校验** — 空 Token + `0.0.0.0` 为阻断项
8. 选择默认仓库
9. 点击「保存并重启服务」

页面会显示：

```text
服务器地址：http://192.168.x.x:8080
```

以及目录版本、开放冲突数、未完成分区数等就绪信息。

## 查询电脑局域网 IP

- 设置页自动列出非回环 IPv4
- 或 PowerShell：`Get-NetIPAddress -AddressFamily IPv4`

## Windows 防火墙放行（需管理员手动执行）

**不要自动改防火墙。** 就绪面板只显示提示。可参考：

```powershell
New-NetFirewallRule -DisplayName "SIGLOW WMS Mobile API" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

将 `8080` 换成实际端口。

## 配置安卓扫码枪

### 方式 A：配置二维码（推荐）

1. WMS 移动粗盘页 → 显示**配置**二维码（默认不含 Token）
2. 安卓 QuickCount → 设置 → 扫码头 / 剪贴板 / 可选摄像头导入
3. 确认预览后保存 → 测试连接

详见 [MOBILE_CONFIG_QR.md](./MOBILE_CONFIG_QR.md)（配置 QR ≠ 任务 QR）。

### 方式 B：手工填写

1. QuickCount → 设置
2. WMS 服务器地址填电脑 IP（可带 `http://`）
3. 端口与 WMS 一致
4. API Token 与电脑一致（若启用）
5. 设备名称建议唯一，如 `PDA-01`
6. 点「测试连接」

### 方式 C：任务领取（Stage 16.5，APP ≥ 0.1.3）

1. WMS 为分区签发 claim 并生成**任务**二维码
2. PDA 设置页导入任务 QR → 确认领取
3. 自动创建带 assignment 的盘点会话

见 [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)。

## 测试 ping

```bash
curl -H "Authorization: Bearer <token>" http://192.168.1.100:8080/api/mobile/ping
```

## 常见失败原因

- 电脑与 PDA 不在同一局域网 / Wi-Fi AP 隔离
- 仍监听 `127.0.0.1`
- 防火墙未放行
- Token 为空或不一致（尤其 LAN 监听）
- 端口被占用
- VPN / 多网卡选错 IP
- 移动服务未启用
- APP 版本过旧（claim / 原子目录需 0.1.3+）

## 上线核对

完整清单：[MOBILE_PRODUCTION_CHECKLIST.md](./MOBILE_PRODUCTION_CHECKLIST.md)
