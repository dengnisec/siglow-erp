export type DataSourceType = 'product' | 'inventory' | 'demand' | 'pi'
export type SourceType = 'excel' | 'image' | 'manual'
export type StatusScope = 'current' | 'all'

/** PI 在途状态 */
export type InTransitStatus = '' | 'not_shipped' | 'shipped' | 'in_transit' | 'customs' | 'delivered'

/** PI 到仓状态 */
export type WarehouseArrivalStatus = '' | 'pending' | 'partial' | 'arrived'

/** 汇率设置（1 外币 = rates[外币] 基准币） */
export interface ExchangeRateSettings {
  baseCurrency: string
  rates: Record<string, number>
  updatedAt: string
}

/** 系统预留货币单位与导入默认币种 */
export interface CurrencySettings {
  presetCurrencies: string[]
  defaultProductCurrency: string
  defaultPICurrency: string
  defaultDemandCurrency: string
  /** PI 单价 vs 产品明细单价对比容差（%） */
  productPriceTolerancePercent: number
  updatedAt: string
}

export interface ProductMaster {
  id: string
  sku: string
  productCode: string
  supplierProductNo: string
  productName: string
  productImage?: string
  unitPrice?: number
  currency?: string
  category?: string
  unit?: string
  remark?: string
}

export interface InventoryItem {
  id: string
  sku: string
  productCode: string
  productName: string
  currentStock: number
  availableStock: number
  inboundStock: number
  updatedAt: string
}

export interface OrderDemand {
  id: string
  demandNo: string
  sku: string
  productCode: string
  /** 需求清单 G 列供应商编号 */
  supplierProductNo: string
  productName: string
  requiredQty: number
  targetPrice?: number
  currency: string
  requiredDeliveryDate?: string
  priceTolerancePercent: number
  status: string
  remark?: string
}

export interface PIHeader {
  id: string
  piNo: string
  supplierName: string
  piDate: string
  currency: string
  sourceType: SourceType
  fileName: string
  importedAt: string
  remark?: string
  /** 在途状态 */
  inTransitStatus?: InTransitStatus
  /** 到仓状态 */
  warehouseArrivalStatus?: WarehouseArrivalStatus
  /** 预计到仓时间 */
  expectedArrivalDate?: string
  /** 实际到仓日期 */
  warehouseArrivalDate?: string
  /** 发货时间 */
  shipmentDate?: string
  /** 出货柜号 */
  containerNo?: string
}

export interface SeaShipment {
  id: string
  invoiceNo: string
  containerNo: string
  shipmentDate: string
  fileName: string
  importedAt: string
  /** 在途状态 */
  inTransitStatus?: InTransitStatus
  /** 到仓状态 */
  warehouseArrivalStatus?: WarehouseArrivalStatus
  /** 预计到仓时间 */
  expectedArrivalDate?: string
  /** 实际到仓日期（到仓状态为已到仓时） */
  warehouseArrivalDate?: string
  remark?: string
  goodsTotalAmount?: number
  /** 货值币种 */
  currency?: string
  /** 运费 */
  freightCost?: number
  /** 运费币种 */
  freightCurrency?: string
  /** 明细行数（导入时写入） */
  lineCount?: number
  /** 已到仓时从需求扣减的数量（按 SKU 键汇总） */
  demandSettledBySku?: Record<string, number>
  /** 需求扣减完成时间 */
  demandSettledAt?: string
}

/** 海运行与 PI 的匹配置信度（弱匹配不参与跟踪覆盖计算） */
export type SeaShipmentMatchConfidence =
  | 'exact_barcode'
  | 'alias'
  | 'suffix_candidate'
  | 'manual'
  | 'none'

export interface SeaShipmentLine {
  id: string
  shipmentId: string
  rowNo: number
  barcode: string
  artNo: string
  productName: string
  quantity: number
  unitPrice?: number
  amount?: number
  cartons?: number
  grossWeight?: number
  netWeight?: number
  cbm?: number
  matchedPiLineIds: string[]
  matchedPiIds: string[]
  /** 确认写入 matchedPiLineIds 的匹配强度 */
  matchConfidence?: SeaShipmentMatchConfidence
  /** 弱匹配候选 PI 行（未写入 matchedPiLineIds） */
  candidatePiLineIds?: string[]
  matchWarnings?: string[]
}

export interface PiProcessLineMeta {
  /** SKU（原 SIGLOW 物料号，写入 PI 行 sku 参与匹配） */
  siglowMaterialNo?: string
  /** 产品编号（原 XGY 物料号，写入 PI 行 productCode 参与匹配） */
  xgyMaterialNo?: string
  /** 自制 / 外购 */
  makeOrBuy?: string
  /** 下单日期 */
  orderDate?: string
  /** 计划号 / 采购合同号 */
  planOrContractNo?: string
  /** 彩盒刀版完成时间 */
  boxDieCutAt?: string
  /** 包装终稿实际完成时间 */
  packagingFinalAt?: string
  /** 供应商回稿时间 */
  supplierDraftAt?: string
  /** 回稿确认时间 */
  draftConfirmedAt?: string
  /** 订单确认交期 */
  confirmedDeliveryDate?: string
  /** 订单实际交期 */
  actualDeliveryDate?: string
  /** 大货样提供时间 */
  bulkSampleAt?: string
}

export interface PILine {
  id: string
  piId: string
  rowNo: number
  productImage?: string
  sku: string
  productCode: string
  supplierProductNo: string
  productName: string
  quantity: number
  unitPrice: number
  totalAmount: number
  currency: string
  deliveryDate?: string
  packingInfo?: string
  remark?: string
  /** PI 全流程跟踪字段（流程版） */
  processMeta?: PiProcessLineMeta
  rawData?: Record<string, unknown>
  recognitionStatus: 'ok' | 'warning' | 'error' | 'manual'
  /** 用户已在原始数据预览中确认该行 */
  userConfirmed?: boolean
  sourceFileRef?: string
}

export type MatchMethod = 'sku' | 'productCode' | 'history' | 'manual' | 'candidate' | 'none'
export type QuantityStatus = 'confirmed' | 'partial' | 'over' | 'not_in_pi' | 'pi_new' | 'pending'
export type PriceStatus = 'normal' | 'abnormal' | 'display_only' | 'missing'
export type DeliveryStatus = 'normal' | 'abnormal' | 'missing' | 'display_only'
export type MatchStatus = 'matched' | 'pending' | 'manual_confirmed' | 'history_bound' | 'no_match'
export type FinalStatus =
  | 'pending_match'
  | 'info_missing'
  | 'not_in_pi'
  | 'partial'
  | 'price_abnormal'
  | 'delivery_abnormal'
  | 'over'
  | 'pi_new'
  | 'confirmed'

export interface PIMatch {
  id: string
  piLineId?: string
  demandLineId?: string
  matchMethod: MatchMethod
  confidence: number
  isUserConfirmed: boolean
  quantityStatus: QuantityStatus
  priceStatus: PriceStatus
  deliveryStatus: DeliveryStatus
  matchStatus: MatchStatus
  finalStatus: FinalStatus
  exceptionTags: string[]
  piTotalQty?: number
  qtyDiff?: number
  priceDiffPercent?: number
}

export interface SupplierProductMapping {
  id: string
  supplierName: string
  supplierProductNo: string
  piProductName: string
  mappedSku: string
  mappedProductCode: string
  confirmedAt: string
}

/** 新老货号对照：老货号在需求中，新货号在 PI 与海运中，匹配时视为同一产品 */
export interface SkuAliasMapping {
  id: string
  /** 老 SKU / EAN（可选，与 oldProductCode 至少填一项） */
  oldSku: string
  /** 老产品编号 / 货号 / Barcode（可选） */
  oldProductCode: string
  /** 新 SKU / EAN */
  newSku: string
  /** 新产品编号 / 货号 / Barcode */
  newProductCode: string
  remark?: string
  createdAt: string
  updatedAt: string
}

export interface ImportTemplate {
  id: string
  supplierName: string
  sourceType: DataSourceType
  columnMappingJson: Record<string, string>
  createdAt: string
  updatedAt: string
}

export interface ExceptionItem {
  id: string
  piId: string
  piLineId?: string
  demandLineId?: string
  exceptionType: string
  severity: 'high' | 'medium' | 'low'
  description: string
  suggestion?: string
  isResolved: boolean
  resolveRemark?: string
}

/** 单柜 / 单批次发货数量 */
export interface ShipmentBreakdownItem {
  containerNo: string
  shipmentDate?: string
  invoiceNo?: string
  quantity: number
  expectedArrivalDate?: string
  warehouseArrivalStatus?: string
  /** 实际到仓日期 */
  warehouseArrivalDate?: string
  inTransitStatus?: string
  /** 弱匹配海运，仅展示提示，不计入覆盖量 */
  needsConfirmation?: boolean
  matchConfidence?: SeaShipmentMatchConfidence
}

export interface StatusSummaryRow {
  id: string
  demandId?: string
  piLineIds: string[]
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  requiredQty?: number
  piTotalQty: number
  qtyDiff: number
  targetPrice?: number
  piUnitPrice?: number
  priceDiffPercent?: number
  requiredDeliveryDate?: string
  piDeliveryDate?: string
  quantityStatus: QuantityStatus
  priceStatus: PriceStatus
  deliveryStatus: DeliveryStatus
  matchStatus: MatchStatus
  finalStatus: FinalStatus
  exceptionTags: string[]
  matchMethod: MatchMethod
  isResolved: boolean
  productImage?: string
  /** 关联的 PI 编号（跨 PI 合并视图） */
  piNos?: string[]
  /** 关联 PI 的供应商（去重） */
  supplierNames?: string[]
  /** 在途状态（关联 PI 汇总） */
  inTransitStatus?: string
  /** 到仓状态（关联 PI 汇总） */
  warehouseArrivalStatus?: string
  /** 预计到仓时间（关联 PI 汇总） */
  expectedArrivalDate?: string
  /** 实际到仓日期（已到仓时） */
  warehouseArrivalDate?: string
  /** 发货时间（关联 PI 汇总） */
  shipmentDate?: string
  /** 出货柜号（关联 PI 汇总） */
  containerNo?: string
  /** 本行发货数量（单柜） */
  shippedQty?: number
  /** 该 SKU 全部柜合计发货数量 */
  shippedQtyTotal?: number
  /** 分柜发货明细（多批次出运） */
  shipmentBreakdown?: ShipmentBreakdownItem[]
  /** 目标价币种 */
  targetCurrency?: string
  /** PI 单价币种 */
  piCurrency?: string
  /** 换算到目标价币种后的 PI 单价 */
  piUnitPriceConverted?: number
  /** 是否使用了汇率换算 */
  priceConverted?: boolean
  /** 目标价是否来自产品明细（无需求目标价时的回退） */
  targetPriceFromProduct?: boolean
}

export interface ImportPreviewRow {
  [key: string]: string | number | boolean | undefined
  _rowIndex: number
  _uncertain?: boolean
  _sheetName?: string
  _segmentNo?: string
  _piNo?: string
}

export interface ImportSession {
  sourceType: DataSourceType
  fileType: 'excel' | 'image'
  fileName: string
  rawHeaders: string[]
  previewRows: ImportPreviewRow[]
  columnMapping: Record<string, string>
  images?: string[]
}

export const PI_LINE_FIELDS = [
  'rowNo',
  'sku',
  'productCode',
  'supplierProductNo',
  'productName',
  'quantity',
  'unitPrice',
  'totalAmount',
  'currency',
  'deliveryDate',
  'packingInfo',
  'remark',
] as const

export const PRODUCT_FIELDS = [
  'sku',
  'productCode',
  'supplierProductNo',
  'productName',
  'category',
  'unit',
  'remark',
] as const

export const INVENTORY_FIELDS = [
  'sku',
  'productCode',
  'productName',
  'currentStock',
  'availableStock',
  'inboundStock',
] as const

export const DEMAND_FIELDS = [
  'demandNo',
  'sku',
  'productCode',
  'productName',
  'requiredQty',
  'targetPrice',
  'currency',
  'requiredDeliveryDate',
  'priceTolerancePercent',
  'status',
  'remark',
] as const
