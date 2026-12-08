# SIGLOW WMS UI Language Rules

> **正式规范。** 新增与整改用户可见文案时必须遵守。  
> Cursor 规则：`.cursor/rules/siglow-wms-i18n.mdc`  
> 配套术语表：本文 §1；Error Code：§4；Translation key：§5。

---

## 0. 支持语言

SIGLOW WMS 用户界面正式支持：

```text
zh-CN
it-IT
```

存储键：`wms.language`（localStorage）。  
默认：已存偏好 → 否则系统 locale 为 `it*` 时用 `it-IT`，否则 `zh-CN`。

Fallback（**本 Phase 不改实现**）：

```text
当前语言找不到 key
  → fallback zh-CN
  → 仍没有 → 返回 key 字符串（开发环境 console.warn）
```

**显示 key 本身属于 i18n defect。** 新增功能提交前必须保证 zh-CN 与 it-IT 同时存在对应 leaf。

---

## 1. 统一术语表（WMS Terminology）

| Concept | 中文 | Italiano | 备注 |
| ------- | ---- | -------- | ---- |
| Warehouse | 仓库 | Magazzino | |
| Location | **货位** | **Ubicazione** | UI 禁止混用「库位」；禁止用 Posizione 表示货位 |
| Aisle | **通道** | **Corsia** | UI 禁止用 Corridoio 作为通道主术语 |
| Zone | 区 | Zona | |
| Level | 层 | Livello | |
| Position / Slot | **位** | **Posizione** | 仅指层/位结构中的「位」，≠ 货位 |
| Inventory / Stock | 库存 | Scorta | |
| Available Stock | 可用库存 | Scorta disponibile | |
| Inbound | 入库 | Entrata merce | |
| Putaway | 上架 | Stoccaggio | |
| Transfer | 移库 | Trasferimento | |
| Outbound | **出库** | **Uscita** | 勿与 Spedizione 混用 |
| Picking（操作） | **拣货** | **Prelievo** | 例：Avvia prelievo |
| Picking Area | 配货区 | **Area di picking** | 区域名可保留 picking |
| Storage Area | 仓储区 | Area di stoccaggio | |
| Shipment | **发货** | **Spedizione** | 例：Conferma spedizione |
| Stocktake | 盘点 | Conteggio inventario | |
| Cycle Count | 循环盘点 | Conteggio ciclico | |
| Replenishment | 补货 | Rifornimento | |
| Operator | 操作员 | Operatore | 少用「操作人」于新文案 |
| Quantity | 数量 | Quantità | |
| Status | 状态 | Stato | |
| Product | 产品 | Prodotto | |
| Barcode | 条码 | Barcode | 行业词可保留 Barcode |
| Reference | 货号 / Reference | Reference | |
| Pallet | 托盘 | Pallet | |
| Label | 标签 | Etichetta | |
| Print | 打印 | Stampa | |
| Import | 导入 | Importazione | |
| Export | 导出 | Esportazione | |

### 1.1 易混概念

| 对 | 正确区分 |
| -- | -------- |
| Ubicazione vs Posizione | 货位 vs 结构「位」 |
| Prelievo vs Area di picking | 拣货操作 vs 配货区 |
| Uscita vs Spedizione | 出库 vs 发货 |
| Corsia vs Corridoio | 统一 Corsia |

### 1.2 保留的行业标准术语（勿机械意语纯化）

```text
SKU  Reference  EAN  Barcode  LOT  FIFO  FEFO
ABC  XYZ  PDA  QR  CSV  PDF  API  HTTP
```

---

## 2. UI 语言硬性规则

所有**新增**用户可见字符串必须走 i18n（`t()` / `translate()` / `translateCode()`）。

禁止新增：

- 中文 hardcode（JSX / toast / confirm / Electron 用户文案）
- 意大利语 hardcode
- 英文 UI hardcode（`Save`、`Loading...`、`preview failed` 等）

允许英文用于：

```text
TypeScript / Database / IPC / API / Service / Repository
Enum / Status Code / Error Code / Test / Developer Log
```

但：**Enum / Status / Error Code 显示给用户前必须经过 translation。**

---

## 3. 架构：Service 不决定 UI 语言

```text
Service / Repository
  → 稳定 errorCode / status / data
IPC
  → { ok:false, error:{ code, message } }  （message 优先为 code）
Renderer
  → userFacingError / t('errors.codes.' + code)
  → 中文 / Italiano
```

禁止在 Service 中 `throw new ValidationError('库存不足')` 或英文散文作为最终 UI 文案（**新代码**）。  
历史散文 ValidationError 在后续 Phase 逐步迁移；**本 Phase 不批量改**。

---

## 4. Error Code 规范（面向未来）

### 4.1 目标 catalog

优先写入全局：

```text
errors.codes.<UPPER_SNAKE>
```

示例：

| Code | 中文 | Italiano |
| ---- | ---- | -------- |
| `INSUFFICIENT_STOCK` | 库存不足 | Scorta insufficiente |
| `PRODUCT_NOT_FOUND` | 产品不存在 | Prodotto non trovato |
| `LOCATION_NOT_FOUND` | 货位不存在 | Ubicazione non trovata |
| `INVALID_QUANTITY` | 数量无效 | Quantità non valida |
| `DUPLICATE_BARCODE` | 条码重复 | Barcode duplicato |
| `PRODUCT_NAME_REQUIRED` | 产品名称必填 | Nome prodotto obbligatorio |

### 4.2 兼容策略

- 旧模块已有 `picking.errors.*`、`inbound.errors.*` 等：**暂时保留**，`userFacingError` 继续查找。
- **不要**为兼容无限增加模块前缀；新 code 优先只加 `errors.codes.*`。
- `userFacingError` 扩展更多模块前缀属后续 Phase（如 putaway / replenishment / wave / aging / operations / reports）。

### 4.3 新代码禁止

```ts
// ❌
throw new ValidationError("Product name is required");
throw new ValidationError("库存不足");

// ✅
throw new ValidationError("PRODUCT_NAME_REQUIRED");
throw new ValidationError("INSUFFICIENT_STOCK");
```

---

## 5. Translation key 命名规范（新增）

新增 key 尽量：

```text
common.*
navigation.*          // 未来导航；现有 app.nav* 可保留
warehouse.*
locations.*
products.*
inventory.*
inbound.*
putaway.*
transfer.*
outbound.*
picking.*
replenishment.*
stocktake.*
labels.*
reports.*
settings.*
errors.*
validation.*
```

**禁止在未获批准的 Phase 中：**

- 批量 rename 现有 key  
- 删除 unused key（含动态 reports / status）  
- 合并 `common.refresh` 与各模块 `*.refresh`

旧 key 继续有效。

---

## 6. LocaleCatalog 类型安全（分析，Phase 1 不实施）

现状：`it-IT` 通过 `as unknown as LocaleCatalog` 挂到以 `zh-CN` 为结构源的类型。

| 方案 | 收益 | 风险 | Phase 1 |
| ---- | ---- | ---- | ------- |
| A. 运行时/测试断言 zh/it leaf key 集合相等 | 高、改动小 | 低 | **推荐后续加测**（`release:i18n-scan` 已有部分） |
| B. `satisfies` / 生成类型强制 it 结构 ≡ zh | 编译期安全 | 需对齐 4000+ key，噪音大 | **不在本 Phase 做** |
| C. 去掉 cast、手改 it 类型 | 无 | 必破 typecheck | 禁止 |

**结论：** Phase 1 **不**消灭 `as unknown as LocaleCatalog`。后续可用测试门禁保证对等，再考虑渐进类型化。

---

## 7. 与 Audit / Phase 对照

| 项 | Phase 1 |
| -- | ------- |
| 术语 + UI 语言规则文档 | 本文件 |
| 缺失 `shipment.backorderConfirm` / `backorderCreateOk` | 已补齐 locale |
| Electron 菜单 / `* failed` / ValidationError 批量 | **否** → 后续 Phase |
| Unused / common 合并 | **否** |

---

## 8. 修订记录

| 日期 | 说明 |
| ---- | ---- |
| 2026-08-20 | Phase 1：正式建立中意双语 UI / 术语 / error code / key 规范 |
