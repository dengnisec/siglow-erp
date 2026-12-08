# Stage 21.0 Scope Check — Warehouse Reports & Management Analytics

## Baseline

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Prior Stage | 20.7 PASS |
| Start Commit | `701c9ffd4a21f9e7fc35838863c94f5ec68321ca` |
| Branch | `feature/warehouse-reports-21.0` |
| Roadmap read | `docs/SIGLOW_WMS_ROADMAP.md` + `.cursor/rules/siglow-wms-roadmap.mdc` |

## Mandatory scope statements

```text
属于 WMS 仓库报表与管理分析
复用现有正式模块和指标快照
不重新建立库存、库龄、ABC、拣货、盘点、补货计算逻辑
不修改正式库存
不自动执行任何业务动作
无 ERP
无 Carrier
无 Packing 扩展
无财务会计
无采购
无销售
不开始 Stage 21.1
```

## Roadmap §六 answers

| # | Question | Answer |
|---|----------|--------|
| 1 | 本阶段解决的仓库问题是什么？ | 统一仓库报表中心：库存日/月报、流水、库龄、ABC/周转、空间、上架、拣货、盘点、补货、运营预警与综合运营报表；支持 Preview、CSV/XLSX/PDF、保存筛选与 Report Run。 |
| 2 | 是否属于 WMS 核心功能？ | **是** — 仓库报表与管理分析（路线 Stage 21.0）。 |
| 3 | 是否与当前路线顺序一致？ | **是** — 20.7 PASS 后进入 21.0。 |
| 4 | 是否包含 ERP？ | **否** |
| 5 | 是否包含 Carrier？ | **否** |
| 6 | 是否包含财务？ | **否**（无总账/利润/发票；成本字段仅权限脱敏展示，不建财务）。 |
| 7 | 是否包含采购或销售？ | **否** |
| 8 | 是否修改库存？ | **否** — 报表只读；仅写 Report Definition / Saved Filter / Run / Snapshot / Export History / Preferences。 |
| 9 | 是否绕过 InventoryService？ | **否** — 不写入库存路径。 |
| 10 | 是否会影响已完成 Stage？ | 只读复用 20.0–20.7 正式表与导出/PDF 能力；不改业务状态与历史 Migration。 |
| 11 | 当前正确开发基线是什么？ | Stage 20.7 最终 HEAD `701c9ffd4a21f9e7fc35838863c94f5ec68321ca`。 |
| 12 | 是否从正确 Commit 创建分支？ | **是** — `feature/warehouse-reports-21.0` @ `701c9ff…`。 |
| 13 | 哪些功能明确不在本阶段？ | 财务总账、利润、发票、采购/销售报表、ERP/Carrier/客户报表、自动邮件/WhatsApp、外部 BI、自动执行补货/移库/盘点调整/出库/库存修正；**不开始 Stage 21.1**；不预做无限后台调度发送。 |
| 14 | 完成后是否停止等待验收？ | **是** |

## Hard-stop check

| Topic | In scope? |
|-------|-----------|
| ERP | No |
| Carrier / Tracking | No |
| Packing expansion | No |
| Finance / Invoice | No |
| Purchase / Sales / CRM | No |

**Verdict: PASS — proceed only after this Scope Check is accepted.**

## Next (after acceptance)

Per roadmap §七: Readiness Report → Legacy Reports Audit → Migration `043_warehouse_reports_core` → Registry / services / IPC / UI / tests / perf → Completion Report → stop.
