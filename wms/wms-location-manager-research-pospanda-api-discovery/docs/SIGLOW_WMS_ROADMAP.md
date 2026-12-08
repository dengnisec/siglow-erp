# SIGLOW WMS 固定开发路线与防跑偏规则

> **强制：** 每次开始任何 Stage / 功能开发前，必须先完整阅读本文件。  
> Cursor 规则：`.cursor/rules/siglow-wms-roadmap.mdc`（`alwaysApply: true`）

---

## 一、系统定位

本项目是：

```text
Warehouse Management System
仓库管理系统
```

核心负责：

```text
商品
仓库
库区
库位
库存
批次
入库
上架
移库
分配
拣货
盘点
补货
出库
库存分析
仓库效率分析
```

本项目当前不是：

```text
ERP
财务系统
采购系统
销售系统
运输管理系统
承运商系统
客户管理系统
发票系统
```

---

## 二、当前正式开发基线

正式主线回到：

```text
Stage 19.7 最终 Commit：
cb4f206a95aa5064d8f699958007092df2a34e24
```

该版本已经完成：

```text
正式出库
Shipment Confirmation
库存扣减
Reservation 消费
Inventory Transaction
部分发货
Legacy Complete Guard
```

以下阶段暂时不进入正式主线：

```text
Stage 19.8 ERP Shipment Writeback
Stage 19.9 Packing
Stage 19.10 Carrier Integration
```

这些分支可以保留，但不得继续作为后续开发基线。

| 阶段 | 分支（保留） | 是否主线基线 |
|------|--------------|--------------|
| 19.8 | `feature/erp-shipment-writeback-19.8` | 否 |
| 19.9 | `feature/packing-handover-19.9` | 否 |
| 20.0 | `feature/inventory-aging-20.0` | 当前阶段功能分支（从 19.7 创建） |

---

## 三、已经完成的核心能力

### 1. 仓库基础

```text
仓库 / 库区 / 库位 / 产品 / 批次 / 库存关系 / 库存流水
标签打印 / 商品导入 / 初始库存 / 库位搜索 / 扫码枪
审计 / 多语言 / Electron IPC 安全
```

### 2. 库存控制

```text
InventoryService 唯一库存写入口
库存修正 / 冲销 / 审计 / revision / 事务
禁止直接修改库存
```

### 3. 出库分配

```text
Allocation / Reservation / FIFO / FEFO
候选库存 / 预览 / 提交 / 重新分配 / 短拣恢复 / 动态重新分配
```

### 4. 拣货

```text
单订单拣货 / PDA / 扫码 / Wave / Batch / Cluster
路线 / 最近邻 / Dijkstra / 短拣 / 恢复任务
```

### 5. 正式发货

```text
Shipment Draft / Preview / Confirmation
部分发货 / 库存扣减 / Reservation 消费 / 幂等 / 并发保护
```

---

## 四、后续正式开发顺序

**未经用户明确同意，不得自行改变顺序。不得连续自行进入下一 Stage。**

| Stage | 主题 | 分支示例 |
|-------|------|----------|
| 20.0 | 库存库龄与呆滞库存分析 | `feature/inventory-aging-20.0` |
| 20.1 | ABC 分类与库存周转分析 | `feature/abc-turnover-20.1` |
| 20.2 | 智能上架与库位推荐 | `feature/smart-putaway-20.2` |
| 20.3 | 智能拣货优化 2.0 | `feature/smart-picking-20.3` |
| 20.4 | 仓库库位地图与热力图 | `feature/warehouse-map-20.4` |
| 20.5 | 循环盘点与智能盘点计划 | `feature/cycle-counting-20.5` |
| 20.6 | 拣货位补货与补货任务 | `feature/replenishment-20.6` |
| 20.7 | 库存预警与仓库运营看板 | （用户指定分支名） |
| 21.0 | 报表与管理分析 | （用户指定分支名） |

### Stage 20.0：库存库龄与呆滞库存分析

目标：建立真实库存库龄基础。

必须支持：库存来源日期、多次入库库存层、剩余数量、最老/最新库存、加权平均库龄、库龄区间、长期未动、呆滞、临期、过期。

核心：`Inventory Aging Layer`、来源追踪、出库扣层、历史重建、分布、规则、Dashboard、SKU/批次/库位明细。

默认区间：0–30 / 31–60 / 61–90 / 91–180 / 181–365 / 365+。

不允许：ERP、Carrier、Packing 扩展、自动报废/促销/采购、直接改库存。

### Stage 20.1：ABC 分类与库存周转分析

ABC 按数量/频次/金额/库存价值/综合评分；周转次数/天数；动销/缺货/滞销率；SKU 等级、库位分布、趋势、高低库存销量异常、补货与库位等级建议。

### Stage 20.2：智能上架与库位推荐

推荐依据：尺寸重量、容量、ABC、出库频率、同品/同批、FIFO/保质期、拣货距离、库区属性、危险/易碎、高频近拣、重下轻上等。

必须：推荐原因、候选排名、容量校验、冲突提示、人工覆盖+原因、批量建议、扫码确认。

禁止：自动写入错误库位、绕过容量、Renderer 自决推荐、无理由覆盖。

### Stage 20.3：智能拣货优化 2.0

在 Allocation / Routing / Wave 上增强：整箱优先、少拆零/少批次/少库位、同巷道、紧急插单、拥堵避让、任务平衡、PDA 动态分配、补货缺口、策略对比、成本评分。

输出：方案、距离/时间、库位数/批次数/拆零、原因、对比。

### Stage 20.4：仓库库位地图与热力图

地图：库区/巷道/货架/层/库位占用与容量、空/异常/冻结、高频与呆滞。

热力图：出库/入库/价值/库龄/拥堵/盘点差异/容量。

操作：点库位看库存、搜 SKU、批次/库龄/移动/盘点/拣货频率。

### Stage 20.5：循环盘点与智能盘点计划

全盘/抽盘/循环/盲盘/复盘/差异确认与审批/修正/历史。

智能规则：ABC 频次、高价值/高差异/长期未盘/高流动/异常/负库存风险优先。周期可配置。

接入：QuickCount PDA、扫码、离线、差异上传、复盘、主管审批、InventoryService、Audit。

### Stage 20.6：拣货位补货与补货任务

最低/最高/安全库存、触发点、固定/订单/Wave/紧急/批量补货。

推荐：同 SKU、同批、FEFO/FIFO、最近储存、整箱、少拆零/少移动。

流程：需求 → 建议 → 主管确认 → 任务 → PDA 扫源/品/量/目标 → InventoryService 移库 → 完成。

### Stage 20.7：库存预警与仓库运营看板

预警：低库存/缺货/过高/库龄/呆滞/临期过期/超容/负库存/Reservation/Aging/盘点差异/未盘点/补货延迟/拣货超时等。

运营指标：入出上架拣货效率、完成率、短拣率、盘点/库存准确率、人均拣货、距离、利用率、周转率。

### Stage 21.0：报表与管理分析

库存日/月报、库龄/呆滞/ABC/盘点差异/拣货效率/库位利用率/流水/异常；Excel/CSV/PDF/打印；按仓/日期/SKU/品牌/分类筛选。

---

## 五、暂缓功能（仅用户明确要求后可做）

### ERP

```text
ERP Shipment Writeback / Outbox / Adapter / Ack / Reconciliation
ERP库存同步 / 订单同步 / 发票 / 财务 / 采购
```

### Carrier

```text
BRT/GLS/DHL/UPS/SDA API、Tracking、Carrier Label、Manifest
实时运价、物流轨迹、签收
```

### Packing

复杂装箱、包材计费、承运商面单、包装自动化/称重/量方硬件。  
Stage 19.9 保留独立分支，不进当前主线。

### 非 WMS

```text
CRM、客户门户扩展、财务、发票、采购审批、销售、营销、商城、独立站、AI视频
```

---

## 六、每个 Stage 开发前必须输出：Stage Scope Check

必须回答：

1. 本阶段解决的仓库问题是什么？
2. 是否属于 WMS 核心功能？
3. 是否与当前路线顺序一致？
4. 是否包含 ERP？
5. 是否包含 Carrier？
6. 是否包含财务？
7. 是否包含采购或销售？
8. 是否修改库存？
9. 是否绕过 InventoryService？
10. 是否会影响已完成 Stage？
11. 当前正确开发基线是什么？
12. 是否从正确 Commit 创建分支？
13. 哪些功能明确不在本阶段？
14. 完成后是否停止等待验收？

出现以下内容必须停止（除非用户明确要求）：

```text
ERP / Carrier / Invoice / Finance / CRM / Payment / Tracking / Transport
未经授权的 Packing 扩展
```

---

## 七、每个 Stage 强制流程

```text
1. 确认正式基线 Commit
2. 确认工作区干净
3. 创建独立 Feature 分支
4. 输出 Readiness Report
5. 输出 Legacy Audit
6. 确认 Scope（Stage Scope Check）
7. 创建 Append-only Migration
8. 开发 Domain Model
9. 开发 Service
10. 开发 Main IPC / API
11. 开发权限
12. 开发 Audit
13. 开发 UI
14. 开发中意双语
15. 开发自动测试
16. 做并发测试
17. 做性能测试
18. 运行全量回归
19. Commit
20. 输出 Completion Report
21. 停止
22. 等待验收
```

---

## 八、Git 规则

```text
从指定正式基线创建分支
一个 Stage 一个 Feature 分支
工作区保持干净
Migration 不得修改历史文件
不得混入下一阶段功能
不得顺手做无关重构
不得混入 ERP / Carrier / 财务功能
```

---

## 九、库存写入原则

所有库存变化必须经过 `InventoryService`。

禁止：直接 UPDATE inventory、Renderer 改库存、绕过 InventoryService、删流水、覆盖历史交易、静默修正。

库存变化必须具备：before / delta / after / revision / transaction / operator / reason / source / timestamp / audit。

---

## 十、智能功能原则

必须：可解释、可预览、可配置、可人工覆盖、有覆盖原因、有历史、可关闭、不直接破坏库存。

禁止：黑盒自动执行、无原因推荐、自动改库存/移货/报废/采购/删数据。

每次推荐显示：结果、原因、评分、候选、风险、人工选择。

---

## 十一、UI 原则

中文 + 意大利文、大按钮、少输入、支持扫码、适合 PDA/桌面、状态清晰、异常醒目、权限不可绕过。

---

## 十二、验收报告必须包含

```text
项目路径 / 分支 / 起始 Commit / 功能 Commit / 最终 HEAD / 工作区状态
Stage Scope Check / Readiness / Legacy Audit
Migration / 模型 / 服务 / IPC / 权限 / Audit / UI / 中意双语
并发 / 性能 / 测试数量
typecheck / lint / migrate:check / build
手工验收 / 已知限制
是否修改库存 / 是否绕过 InventoryService
是否包含 ERP / Carrier / 财务 / 下一阶段功能
下一阶段是否未开始
```

---

## 十三、验收 PASS 条件

功能属当前 Stage、无跨阶段、无 ERP/Carrier/财务、无无关重构、库存路径正确、Main 强制权限、Renderer 不可信、幂等/并发/Audit 正确、中意双语完整、全量测试 + typecheck + lint + migrate:check + build 通过、工作区干净、下一阶段未开始。

---

## 十四、固定路线总览

```text
当前正式基线：Stage 19.7 (cb4f206…)
下一阶段：Stage 20.0 库龄与呆滞库存
然后：20.1 → 20.2 → 20.3 → 20.4 → 20.5 → 20.6 → 20.7 → 21.0
暂缓：ERP / Carrier / 物流轨迹 / 财务 / 发票 / 采购 / 销售 / CRM
```

---

## 十五、永久总指令

```text
本项目是 SIGLOW WMS，不是 ERP、TMS、CRM 或财务系统。
开发必须围绕仓库、库存、库位、入库、上架、拣货、盘点、补货、出库和库存分析。
未经用户明确批准，禁止开发：
ERP / Carrier / Tracking / Invoice / Finance / CRM / Purchase / Sales / Transport / Payment
必须严格按照用户指定的 Stage 顺序开发。
每个 Stage 完成后必须停止，输出完整报告并等待验收。
不得自行进入下一阶段。
不得为了“系统完整”而增加用户没有要求的功能。
不得因为已有技术基础，就擅自扩展 ERP、Carrier、Packing 或外部系统集成。
只做当前 Stage 明确范围内的内容。
每次开发前必须先读取本路线文件。
```
