# PI 流程工作台 — 完整业务与技术逻辑说明

> **版本：** 3.0.10  
> **用途：** 交给 ChatGPT / 其他 AI 或同事做需求对照、缺口分析与改造方案。  
> **代码路径：** `d:\AI\CURSOR\pi-workbench flow codex - 副本`

---

## 一、给 ChatGPT 的分析任务（请先读本节）

请对照 **第二节「用户已表达的业务诉求」**，检查 **第三节～第十节** 的实现是否满足，并输出：

1. **已满足** / **部分满足** / **未满足** 清单（逐条对应第二节）
2. **仍存在的风险或边界**（别名误匹配、多需求重复、海运按 SKU 不按 PI 拆量等）
3. **若要改代码，应改哪些文件、改什么**（引用第四节文件地图）

---

## 二、用户已表达的业务诉求（需求清单）

以下来自产品负责人的多轮对话，是「想要的行为」的权威描述。

### 2.1 状态跟踪表（核心）

| # | 诉求 | 期望行为 |
|---|------|----------|
| T1 | **只关注未完成** | 已到仓的货已在 ERP 库存里，跟踪表**不展示已到仓批次明细**；整行若 PI 够、船运够、无到港关注则**从默认列表消失** |
| T2 | **一行一产品** | 同一 SKU/条码的多个 PI **合并为一行**，PI 编号纵向列出，不按 PI 拆多行 |
| T3 | **多 PI 数量合计** | `PI 总量` = 该行所有 PI 明细数量之和（例：3576+24+1200=4800） |
| T4 | **船运不足算法** | `船运不足` = PI 总量 −（**已到仓** + **在途未到仓**）；已到仓计入覆盖量但不展示明细 |
| T5 | **在途展示** | 「分批发运」「预计到港」只显示**未到仓**的柜；全部到仓显示「均已到仓」 |
| T6 | **不要错误柜号** | 某条码不应出现**不属于该条码/该 PI 行**的海运柜（例：8053291560977 不应出现仅属 26XL010 的 TEMU6923443） |
| T7 | **不要重复累加数量** | 同一柜对该 SKU 只应显示**真实出运数量**（例：TEMU7257418 对该条码应为 1200，不是 4296） |
| T8 | **PI 不能漏** | 同一产品所有 PI 都要出现在一行上（例：25XL067、25XL107、25XL144 都要显示，不能漏 25XL107） |
| T9 | **ETA 来源** | 预计到港用**海运单填写的 ETA**，不用 PI 头上的旧日期当 fallback |
| T10 | **有 PI 无船运** | 有 PI 但完全未出运 → 显示「船运不足 / 有 PI 未出运」 |
| T11 | **清关/在途关注** | 清关中、在途中、即将到港、已到港期 → 保留在「到港需关注」 |
| T12 | **筛选器** | 去掉供应商筛选（曾出现无法清空、被当前 PI 供应商锁死的问题） |

### 2.2 其他流程诉求（会话中提及）

| # | 诉求 |
|---|------|
| O1 | 多 PI 导入后自动切到「全部 PI」视图 |
| O2 | 标准 CI / 海运导入、金额合计等（已在导入层实现，非跟踪表核心） |
| O3 | 性能：跟踪页重算应懒加载，不拖慢其他步骤 |

### 2.3 典型验收用例（8053291560977）

**数据：**

- PI：25XL067(3576)、25XL107(24)、25XL144(1200) → 合计 **4800**
- 海运：TEMU7257418 **1200**（属该条码）；TEMU6923443 属其他 PI/条码时不应出现

**修复后期望：**

| 字段 | 期望值 |
|------|--------|
| PI 列 | 25XL067、25XL107、25XL144 |
| PI 总量 | 4800 |
| 在途 | 1200（1 或 2 柜，以实际海运为准，但不能虚高） |
| TEMU7257418 数量 | 1200 |
| TEMU6923443 | 不显示 |
| 满足情况 | 船运缺 3600（若仅 1200 在途） |

---

## 三、应用是什么

**PI 流程工作台**（Electron 桌面 + React 网页）：管理外贸补货流程

```
基础数据 → 下单需求 → PI 管理 → 海运出运 → 状态跟踪
```

- **数据存本地**：IndexedDB（Dexie），表名 `PIWorkbenchFlowDB`
- **数据目录**：`文档\PI流程工作台\数据`（开发版 `npm run dev:desktop` 与安装版共用；可用环境变量 `PI_FLOW_USER_DATA` 指定其它目录）
- **无后端**：Excel 导入/导出、可选坚果云同步 JSON
- **角色**：admin 全权限；domestic 可改 PI/海运；overseas 可改需求

---

## 四、文件地图（改功能时先看这里）

| 想改什么 | 主要文件 |
|----------|----------|
| 跟踪表 UI、列、文案 | `src/components/StatusSummaryTable.tsx` |
| 是否显示某行、船运不足、到港关注 | `src/lib/fulfillmentTracking.ts` |
| 需求/PI 行怎么生成、合并 | `src/lib/statusCalculation.ts` |
| 海运怎么挂到汇总行、数量怎么算 | `src/lib/shipmentSummary.ts` |
| 海运导入时怎么匹配 PI | `src/lib/seaFreightCore.ts` |
| PI 行匹配需求 | `src/lib/matching.ts` |
| 货号别名 | `src/lib/skuAlias.ts`、`src/components/SkuAliasPanel.tsx` |
| 全局状态与计算管道 | `src/store/WorkbenchContext.tsx` |
| 筛选栏 | `src/components/FilterBar.tsx` |
| 全部 PI / 当前 PI | `src/components/StatusScopeToggle.tsx` |
| 到仓扣减需求 | `src/lib/demandSettlement.ts` |
| 导出 Excel | `src/lib/export.ts` |
| 数据类型定义 | `src/types/index.ts` |
| 数据库表 | `src/db/index.ts` |

---

## 五、数据模型摘要

### 5.1 核心实体

```
ProductMaster     产品主数据（SKU、货号、图、单价）
OrderDemand       下单需求（需求号、SKU、剩余需求 requiredQty、目标价、交期）
PIHeader          PI 单头（PI 号、供应商、物流状态）
PILine            PI 明细行（SKU、数量、单价、交期、流程字段）
SeaShipment       海运柜（柜号、发票号、出货日、ETA、到仓状态）
SeaShipmentLine   海运明细（条码、货号、数量、matchedPiLineIds[]）
SkuAliasMapping   老货号 ↔ 新货号（需求老码、PI/海运新码）
```

### 5.2 计算产物：`StatusSummaryRow`

跟踪表每一行是**算出来的**，不直接存库：

```typescript
{
  id, demandId?, piLineIds[], sku, productCode, productName,
  requiredQty?, piTotalQty, piNos[], supplierNames[],
  quantityStatus, priceStatus, deliveryStatus, matchStatus, finalStatus,
  exceptionTags[],
  // 海运附加（enrich 后）：
  shipmentBreakdown?: [{ containerNo, quantity, shipmentDate, invoiceNo,
                         expectedArrivalDate, warehouseArrivalStatus, ... }],
  shippedQtyTotal?, expectedArrivalDate?, ...
}
```

---

## 六、状态跟踪：完整计算管道

**仅在用户打开「状态跟踪」步骤时计算**（`statusSummaryActive === true`，性能优化）。

```
WorkbenchContext.statusSummary useMemo:

  ① matchPILineToDemands(each PILine)     → lineMatches Map
  ② scopedPiLines = statusScope==='all' ? allPiLines : currentPiLines
  ③ computeStatusSummary(...)             → 原始多行（需求行 + PI-only 行）
  ④ consolidateStatusRowsBySku(...)       → 同条码合并为一行
  ⑤ enrichStatusRowsWithShipments(...)    → 挂海运 breakdown
  ⑥ computeExceptionStats(...)            → 异常标签统计
```

### 6.1 步骤 ③ `computeStatusSummary`

**A. 需求行（每个 OrderDemand 一行）**

1. `collectSkuLinesForDemand`：用货号别名扩展，找**所有** key 相交的 PI 行
2. 若需求有条码（10 位以上数字），`filterPiLinesByBarcode` **只保留同条码 PI 行**
3. `piTotalQty` = 上述 PI 行数量之和（不是只算手动匹配的那条）
4. 比价、交期、异常标签、匹配状态
5. `piNos` = 关联 PI 编号去重列表

**B. PI-only 行（未匹配需求的 PI）**

1. 排除：已 manual 绑定需求的行；或与任意需求 key 相交的行（`piLineIdsMatchingAnyDemand`）
2. 按 `canonicalProductKey` 分组（**优先 EAN 条码**，否则别名 key）
3. 每组一行，`pi_new` 状态

### 6.2 步骤 ④ `consolidateStatusRowsBySku`

- **只合并 EAN/条码完全相同**（`sku` 或 `productCode` 中 10 位以上数字）的行
- 无条码的行不合并，保持独立
- 合并时：`piLineIds` 并集 + 按条码过滤；`piTotalQty` 按 PI 行去重累加；`requiredQty` 按 demandId 去重相加
- **清空** shipment 字段（下一步重算）

> **历史问题：** 曾用「别名交集并查集」合并，会把 8053291560977 与 8053291560953 误并，导致 PI 总量 5352、船运虚高。已改为仅条码相同才合并。

### 6.3 步骤 ⑤ `enrichStatusRowsWithShipments`

对每行调用 `shipmentBreakdownForSku`：

**候选海运行收集（`collectCandidateLines`）：**

1. 若有 `piLineIds`：**只**从 `linesByPiLineId` 取关联行（**不再**用整张 `piIds` 撒网）
2. `shipmentLineMatchesProduct`：有 piLineIds 时**必须** `matchedPiLineIds` 与该行 piLineIds 相交
3. 海运行 `barcode` 必须与本行产品条码一致（`seaLineMatchesRowBarcode`）
4. 无 piLineIds 时才退回 productKey 索引

**按柜聚合数量：**

- 同一 `shipmentId` 下，符合条件的 `SeaShipmentLine.quantity` 求和 → 一个 `ShipmentBreakdownItem`
- `expectedArrivalDate` 取海运单 ETA，**不回退 PI 头**

**行级过滤：**

- `filterRowPiLineIds`：海运匹配前再按条码过滤 `row.piLineIds`

> **历史问题：** 曾同时用 piIds + 松散货号匹配，导致别柜、别 PI 的行被计入，TEMU7257418 显示 4296。已收紧。

---

## 七、跟踪表展示与筛选逻辑

### 7.1 `fulfillmentTracking.ts` 核心公式

```text
已到仓数量 arrivedShippedQtyOf     = breakdown 中 warehouseArrivalStatus 为 arrived/已到仓 的 quantity 之和
在途数量   activeShippedQtyOf       = breakdown 中未到仓批次的 quantity 之和
已覆盖     coveredShippedQtyOf       = arrived + active

船运不足   isShipShort               = 有 PI 且 (无海运 或 covered < target)
                                    target = piTotalQty > 0 ? piTotalQty : requiredQty

船运缺多少 shipShortQty              = target - covered

仍需跟踪   rowNeedsTracking          = 有需求无 PI
                                    OR PI 不足需求
                                    OR isShipShort
                                    OR rowHasEtaAttention（仅看未到仓批次）
```

**默认「全部」筛选：** `applyFulfillmentFilter('all')` → 只保留 `rowNeedsTracking === true` 的行。

### 7.2 UI 组件 `StatusSummaryTable.tsx`

| 列 | 数据来源 |
|----|----------|
| 产品 | row.sku, productCode, productName, productImage |
| PI | row.piNos[]（仅 statusScope=all） |
| 需求→PI→船运 | rowHasDemand / rowHasPi / rowHasActiveShipment |
| 数量满足 | QtyBar：PI vs 剩余需求；船运(在途) vs PI 总量 |
| 分批发运 | `pendingShipmentBatches(row)` — 不含已到仓 |
| 预计到港 | 同上批次的 ETA + 告警徽章 |
| 满足情况 | piMeetsDemand、shipShortQty、船运满足等 |

分页：50 行/页。概览卡片点击切换 fulfillment filter。

### 7.3 其他筛选

- `FilterBar`：全文、PI 号、SKU、货号、品名、finalStatus、exceptionTag（**已无 supplier 字段**）
- `StatusScopeToggle`：`current` 只看当前 PI 明细；`all` 看全部 PI 并显示 PI 列

---

## 八、匹配与别名（影响跟踪准确性的基础）

### 8.1 PI 行 ↔ 需求 `matching.ts`

优先级（高→低）：

1. SKU 精确匹配 → 自动确认
2. 产品编号匹配 → 自动确认
3. 货号别名匹配 → 自动确认
4. 供应商货号 G 列
5. 历史手工映射（`SupplierProductMapping`）
6. 模糊候选（需人工）

手工绑定存 `sessionStorage`：`pi-workbench-flow-manualBindings`

### 8.2 货号别名 `skuAlias.ts`

- 需求侧老码 ↔ PI/海运侧新码，**双向**扩展
- `SkuAliasIndex.expand(a,b,c)` 返回所有等价 key
- **风险：** 若别名把 906097、956097、不同条码绑在一起，海运导入和（旧版）合并会误匹配  
- **缓解：** 跟踪合并与海运展示已改为**条码优先**；别名仍影响导入匹配，需在「货号别名」面板维护正确

### 8.3 海运导入匹配 `seaFreightCore.ts`

`matchSeaFreightLinesToPI`：

- 海运行：barcode、artNo、别名扩展、条码**后 6 位**
- PI 行：sku、productCode、supplierProductNo 别名扩展
- 任意 key 相交 → `matchedPiLineIds` / `matchedPiIds` 写入 `SeaShipmentLine`

---

## 九、其他业务流程（简表）

### 9.1 需求导入

- 标准清单：`listDemandImport.ts` — C 列货号、G 列供应商货号、数量累加
- `mergeDemandsBySku`：同 SKU 展示合并（数量相加）

### 9.2 PI 导入

- 多 sheet / 多 PI 号分组 → `PIHeader` + `PILine[]`
- 同学号重复行可合并：`piImportDuplicates.ts`
- 多 PI 导入后 `statusScope` 自动切 `all`

### 9.3 海运导入

- 解析 INV&PL → `SeaShipment` + `SeaShipmentLine[]`
- 同柜号再导入 → **替换**旧柜，恢复再结算需求
- 若标记已到仓 → `settleDemandsFromShipmentLines` 扣减需求数量

### 9.4 到仓与需求扣减 `demandSettlement.ts`

- 柜到仓时按海运行匹配需求（别名 + 条码后 6 位）
- 从 `requiredQty` 扣减，记入 `demandSettledBySku`；界面统一称 **剩余需求**（非原始下单量）
- 跟踪表里已到仓批次：不展示明细，但 `arrivedShippedQtyOf` 仍计入覆盖

---

## 十、已知设计取舍与未做能力

|  topic | 说明 |
|--------|------|
| 海运不按 PI 拆量 | 同一 SKU 在同一柜的数量是 SKU 合计，不会按 PI 号分摊到 25XL067/25XL107 |
| 多需求同条码 | 合并后 `requiredQty` 相加；若重复录入需求会偏大 |
| 无条码产品 | 不参与 `consolidateStatusRowsBySku`，可能仍多行 |
| 异常标签 UI | 状态跟踪页可按异常标签筛选（数量随当前跟踪列表统计） |
| 库存表 | 后端预留（图片匹配/catalog），暂无导入界面；「全部清空」仍会清除 |
| `shipMeetsDemand` | 用 `shippedQtyOf`（含已到仓），跟踪主逻辑用 `coveredShippedQtyOf` |
| 数据库 | 纯本地 IndexedDB；路径见第三节；同步为 JSON 包合并 |

---

## 十一、版本修复记录

### v3.0.10

#### 修复
- 船运缺统一为方案 B：PI 总量 −（已到仓 + 在途）；8053630050169 缺口 3000，8053291560977 仍 3600。
- 开发版与安装版共用「文档 → PI流程工作台 → 数据」；旧 Roaming 目录首次启动自动迁移。

#### 新增
- 状态跟踪页异常标签筛选芯片（未出 PI、数量不足、价格异常等，可点击筛选）。

#### 优化
- 筛选无结果时区分「无数据 / 筛空」，支持一键清除筛选。
- 需求列表与跟踪表统一「剩余需求」文案（海运到仓扣减后）；录入时仍为「下单数量」。
- 清空数据移除未开放的单独「库存」项，避免误操作。

### v3.0.9

#### 修复
- 修复状态跟踪表「船运缺」显示逻辑，改为按 PI 总量 −（已到仓 + 未到仓在途）计算（方案 B）。
- 已到仓批次不展示明细，但仍计入覆盖量；隐藏批次不再把「船运缺」算大。
- 加固同条码多 PI 合并逻辑，避免 PI 漏显示和重复累计。
- 加固海运挂柜逻辑，避免错误柜号挂到不属于该 SKU 的行。
- 修复 8053630050169 船运缺：已到仓 2000 + 在途 3000 → 缺口 3000（非 5000）。
- 开发版与安装版统一使用「文档 → PI流程工作台 → 数据」，避免测试时看不到正式数据；旧开发目录（Roaming）在首次启动时自动迁移。

#### 新增
- PI 列表弹窗支持按产品搜索后显示每个 PI 内的数量、单价和金额。
- 新增 PI 间产品价格差异自动识别。
- 新增价格差异明细 Tab，可按产品查看不同 PI 的价格、数量、金额和差异百分比。
- 新增价格差异 Excel 一键导出。
- 价格差异明细支持长品名省略显示、hover 查看完整名称、产品列宽手动调整。

#### 优化
- PI 列表价格异常提示更清晰。
- 价格差异明细界面按固定列宽展示，避免长品名挤乱价格信息。
- 清理调试日志和临时 TEST 文案。

### v3.0.8（会话内）

便于 ChatGPT 判断「当前代码是否已包含修复」：

1. **已到仓不展示明细**，`pendingShipmentBatches` 过滤
2. **rowNeedsTracking** 隐藏已完结 SKU
3. **同条码 PI 合并一行** + PI 列多行显示
4. **consolidateStatusRowsBySku** 从别名并查集改为 **仅相同 EAN 条码**
5. **海运匹配收紧**：去掉 enrich 时 `piIds` 全单撒网；piLineIds 严格相交 + 海运行条码校验
6. **需求行 PI 收集** 按需求条码过滤
7. **rowHasEtaAttention** 只检查未到仓批次
8. **FilterBar** 移除 supplier 筛选

---

## 十二、架构图

```mermaid
flowchart TB
  subgraph UI["五步 UI"]
    S1[基础数据]
    S2[下单需求]
    S3[PI管理]
    S4[海运出运]
    S5[状态跟踪]
  end

  subgraph DB["Dexie IndexedDB"]
    T1[(demands)]
    T2[(piHeaders/piLines)]
    T3[(seaShipments/lines)]
    T4[(skuAliases)]
  end

  subgraph Pipeline["跟踪计算管道（仅步骤5激活）"]
    M[matchPILineToDemands]
    C[computeStatusSummary]
    K[consolidateStatusRowsBySku]
    E[enrichStatusRowsWithShipments]
    F[fulfillmentTracking 筛选]
  end

  S2 --> T1
  S3 --> T2
  S4 --> T3
  T1 & T2 & T3 & T4 --> M --> C --> K --> E --> F --> S5
```

---

## 十三、给 ChatGPT 的修改建议模板

分析完后可按此格式输出改造单：

```markdown
### 需求 T6/T7 未完全满足
- 根因：...
- 建议修改：`src/lib/shipmentSummary.ts` 中 `collectCandidateLines` ...
- 验收：8053291560977 仅显示 TEMU7257418=1200，无 TEMU6923443

### 测试用例
1. 导入需求/PI/海运样例 ...
2. 打开状态跟踪 → 全部 PI
3. 搜索 560977 → 断言 ...
```

---

## 十四、关键代码入口（便于全文搜索）

| 符号 | 文件 |
|------|------|
| `rowNeedsTracking` | `src/lib/fulfillmentTracking.ts` |
| `consolidateStatusRowsBySku` | `src/lib/statusCalculation.ts` |
| `shipmentBreakdownForSku` | `src/lib/shipmentSummary.ts` |
| `computeStatusSummary` | `src/lib/statusCalculation.ts` |
| `statusSummary` useMemo | `src/store/WorkbenchContext.tsx`（搜 `statusSummaryActive`） |
| `StatusSummaryTable` | `src/components/StatusSummaryTable.tsx` |

---

*文档生成自代码库 v3.0.9，与仓库内源文件一致时为准。*
