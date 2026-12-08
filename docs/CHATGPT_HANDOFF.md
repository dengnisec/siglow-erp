# ChatGPT 工程交接记录

## 本轮目标

将第一阶段三项目源码整合成果纳入分阶段 Git 交付机制。源码来自用户提供的 ZIP，保留原始 ZIP 备份；五步 PI 工作台与既有算法、WMS 成熟功能维持在其原项目中。

## 实际完成

- 建立 ERP、WMS、PI 的独立源码目录与云部署配置。
- WMS PDA 离线盘点上传进入持久化 outbox；恢复联网后自动发送、失败重试。
- ERP 新增 WMS 离线盘点收件接口，鉴权、结构校验、按上传 ID 幂等接收并保存审计证据。
- 为第一阶段建立测试报告与数据流图。

## 修改文件清单

第一阶段交付源码包包含本仓库的 `erp/`、`wms/`、`pi/` 与 `README-INTEGRATION.md`。主要新增/修改：

- ERP：`backend/integrations/models.py`、`backend/integrations/views.py`、`backend/integrations/migrations/0012_wmsofflineupload.py`、`backend/config/api_urls.py`、`backend/config/settings_cloud.py`、Docker/Nginx/Compose 配置、`docs/CLOUD_DEPLOYMENT.md`。
- WMS：`src/services/mobile/ErpCloudSyncService.ts`、`src/db/migrations/048_erp_cloud_sync_outbox.ts`、移动 API 服务、同步契约、测试与部署说明。
- PI：未改动；原五步流程、Excel 导入导出和计算算法保留。
- 交付文档：`docs/CHATGPT_HANDOFF.md`、`docs/TEST_REPORT.md`、`docs/DATA_FLOW_MAP.md`。

## 数据库和 API 变化

- ERP 新增 `WmsOfflineUpload`，迁移 `integrations.0012_wmsofflineupload`。
- ERP API：`POST /api/v1/integrations/wms/count-uploads/`。
- WMS SQLite 新增 `wms_cloud_sync_outbox`，本地上传可离线排队并幂等重试。
- ERP 只保存待复核盘点证据；本轮不会自动写入正式库存。

## 尚未完成

- PI 数据仍存于独立 Supabase，未同步到 ERP 的 PI/采购/海运数据表。
- WMS 收货、上架、移库、盘点调整、拣货、出库尚未写入 ERP 正式库存账。
- SKU/EAN/旧货号/供应商货号未建立统一正式映射。
- 公网云端未部署，多用户访问、网络断连重连真实端到端验收未执行。
- 未完成采购到发货和财务的统一闭环。

## 已知问题和风险

- Docker 在执行环境不可用，无法验证 Compose 启动。
- WMS 构建的主 JS bundle 约 1.1 MB，触发 Vite 大包提示。
- 安装依赖时的审计提示：WMS 50 项（3 项 critical），PI 45 项（4 项 critical）；本轮未升级依赖。
- 不可将收到盘点记录等同于库存过账或云端生产验证。

## Git 交付状态

- 原始 ZIP 不含 `.git` 元数据；三份源码已作为 `delivery/source-baseline` 的来源基线导入。
- 用户指定仓库：`https://github.com/dengnisec/siglow-erp`。阶段分支 `delivery/phase1-integration` 已推送。
- 阶段一 Draft PR #2：`https://github.com/dengnisec/siglow-erp/pull/2`，目标为来源基线分支；保持 Draft，未合并。
- 阶段二另有独立分支和 Draft PR #1，见后续阶段交接文档。`main/master` 均未修改。

## 下一轮建议

1. 等待用户审查并验收阶段一 Draft PR；未经验收不得合并或发布。
2. 用 ERP Product ID 建立精确商品标识映射，拒绝名称匹配。
3. 将 PI 的五类业务数据以稳定来源 ID 同步到 ERP，并联结正式采购/海运/收货单行。
4. 规划 WMS 库存事件 outbox 与 ERP 唯一库存账的幂等过账边界。
5. 为每一步建立真实数据库/API 测试，再进入云端验收。
