# Mobile Backup & Restore (Stage 16.5)

## 现状

WMS **没有**独立的全库自动备份服务。权威数据在桌面端 SQLite 数据库文件中。生产环境请按操作系统/运维流程定期复制整个 DB 文件，并确认下列移动相关表存在。

生产就绪面板（IPC `mobileReadiness`）会返回 `mobileTablesPresent` 列表，便于核对迁移是否完整。

## 必须纳入备份的移动相关表

| 表名 | 用途 |
|------|------|
| `mobile_count_uploads` | PDA 上传主记录 |
| `mobile_count_upload_items` | 上传条码明细 |
| `mobile_count_upload_transactions` | 上传流水 |
| `mobile_barcode_resolutions` | 人工条码解析 |
| `catalog_tombstones` | 目录删除墓碑（增量同步） |
| `catalog_sync_meta` | 目录变更元数据 |
| `mobile_count_jobs` | 多 PDA 任务 |
| `mobile_count_job_assignments` | 分区分配 + claim 字段 |
| `mobile_count_job_uploads` | 任务↔上传关联 |
| `mobile_assignment_claim_audit` | claim 审计（014） |
| `mobile_count_conflicts` | 冲突主表（015） |
| `mobile_count_conflict_audit` | 冲突处理审计（015） |

相关设置键在 `app_settings`（前缀 `mobile_api.`），也应随主库一并备份。

## 备份建议

1. **停写窗口**（可选）：暂停移动服务后再复制 DB，减少半写入风险  
2. 复制整个 SQLite 文件（含 `-wal`/`-shm` 若启用 WAL）  
3. 异地保留至少一份  
4. 恢复前用只读副本验证 `PRAGMA integrity_check`  

## 恢复后检查

1. 启动 WMS，打开移动粗盘 → 生产就绪面板  
2. 确认 `mobileTablesPresent` 含上表全部（视迁移版本）  
3. 重启移动服务，用 PDA ping  
4. 若有进行中任务：核对开放冲突与未完成分区  

## 安卓侧

PDA 本地未上传会话可在设置中导出 JSON 备份（QuickCount 0.1.3+）。上传成功后以 WMS 为准。

## 相关文档

- [MOBILE_PRODUCTION_CHECKLIST.md](./MOBILE_PRODUCTION_CHECKLIST.md)
- [MOBILE_CATALOG_SYNC.md](./MOBILE_CATALOG_SYNC.md)
