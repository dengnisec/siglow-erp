# Mobile Production Checklist (Stage 16.5)

上线前在 WMS **移动粗盘** 页查看「生产就绪检查」面板，或按下表人工核对。

## 状态含义

| 级别 | 含义 |
|------|------|
| **ok** | 可生产使用 |
| **warn** | 可用但有风险，建议修复 |
| **block** | 阻断：局域网开放无 Token、服务异常、开放冲突等 |

## 检查项

1. **服务启用且运行** — 启用移动端服务并「保存并重启」
2. **监听地址** — PDA 场景选 `0.0.0.0`；`127.0.0.1` 仅为本机调试（warn）
3. **端口** — 默认 8080，确认未被占用；与防火墙规则一致
4. **Token**
   - 空 Token + 监听 `0.0.0.0` → **block**
   - 长度 &lt; 16 → **warn**
   - 长度 ≥ 16 → **ok**
   - 「强制校验 Token」开启时 Token 不可为空
5. **默认仓库** — 建议已选择（否则创建任务可能失败）
6. **目录版本** — 面板显示 `catalogVersion` 与 `last_mutation_at`（若有）
7. **开放冲突** — 任何 `OPEN` 冲突 → **block** 完成审核；先到冲突中心处理
8. **未完成分区** — 非 UPLOADED 分区 → **warn**；齐套后再审
9. **防火墙** — 仅提示，**绝不自动改 Windows 防火墙**。见 [MOBILE_COUNT_WINDOWS_SETUP.md](./MOBILE_COUNT_WINDOWS_SETUP.md)
10. **安卓版本** — QuickCount ≥ **0.1.3**（claim / 相机 / 原子目录）。见 [MOBILE_COMPATIBILITY.md](./MOBILE_COMPATIBILITY.md)
11. **备份** — 确认移动相关表已纳入备份策略。见 [MOBILE_BACKUP_RESTORE.md](./MOBILE_BACKUP_RESTORE.md)

## 建议上线顺序

1. 生成强 Token（≥16）并启用强制校验  
2. 监听 LAN，手动放行防火墙端口  
3. 配置 QR 配对一台 PDA，ping 成功  
4. 全量同步目录  
5. 发布小任务，claim → 盘点 → 上传  
6. 确认无开放冲突后再进入审核  

## 相关文档

- [MOBILE_ASSIGNMENT_CLAIM.md](./MOBILE_ASSIGNMENT_CLAIM.md)
- [MOBILE_CONFLICT_RESOLUTION.md](./MOBILE_CONFLICT_RESOLUTION.md)
- [MOBILE_CONFIG_QR.md](./MOBILE_CONFIG_QR.md)
- [MOBILE_BACKUP_RESTORE.md](./MOBILE_BACKUP_RESTORE.md)
