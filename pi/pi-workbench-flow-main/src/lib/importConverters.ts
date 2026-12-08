import { uid } from '../db'
import type {
  DataSourceType,
  InventoryItem,
  OrderDemand,
  PILine,
  ProductMaster,
} from '../types'
import { resolveProductImage } from './productImage'

import { normalizeCurrency } from './exchangeRate'
import {
  normalizePILineMoney,
  roundUnitPrice,
} from './amountTotals'

export function mappedRowsToProducts(
  rows: Record<string, string | number>[],
  currency: string,
): ProductMaster[] {
  const importCurrency = normalizeCurrency(currency)
  return rows.map((r) => {
    const unitPriceRaw = r.unitPrice
    const unitPrice =
      unitPriceRaw !== undefined && unitPriceRaw !== '' ? Number(unitPriceRaw) : undefined
    return {
      id: uid('prod'),
      sku: String(r.sku ?? ''),
      productCode: String(r.productCode ?? ''),
      supplierProductNo: String(r.supplierProductNo ?? ''),
      productName: String(r.productName ?? ''),
      productImage: r.productImage ? String(r.productImage) : undefined,
      unitPrice:
        unitPrice !== undefined && Number.isFinite(unitPrice) ? roundUnitPrice(unitPrice) : undefined,
      currency: importCurrency,
      category: String(r.category ?? ''),
      unit: String(r.unit ?? ''),
      remark: String(r.remark ?? ''),
    }
  })
}

export function mappedRowsToInventory(rows: Record<string, string | number>[]): InventoryItem[] {
  return rows.map((r) => ({
    id: uid('inv'),
    sku: String(r.sku ?? ''),
    productCode: String(r.productCode ?? ''),
    productName: String(r.productName ?? ''),
    currentStock: Number(r.currentStock) || 0,
    availableStock: Number(r.availableStock) || 0,
    inboundStock: Number(r.inboundStock) || 0,
    updatedAt: new Date().toISOString(),
  }))
}

export function mappedRowsToDemands(
  rows: Record<string, string | number>[],
  currency: string,
): OrderDemand[] {
  const importCurrency = normalizeCurrency(currency)
  return rows.map((r) => ({
    id: uid('dem'),
    demandNo: String(r.demandNo ?? ''),
    sku: String(r.sku ?? ''),
    productCode: String(r.productCode ?? ''),
    supplierProductNo: String(r.supplierProductNo ?? ''),
    productName: String(r.productName ?? ''),
    requiredQty: Number(r.requiredQty) || 0,
    targetPrice: r.targetPrice ? roundUnitPrice(Number(r.targetPrice)) : undefined,
    currency: importCurrency,
    requiredDeliveryDate: String(r.requiredDeliveryDate ?? ''),
    priceTolerancePercent: Number(r.priceTolerancePercent) || 5,
    status: String(r.status ?? 'open'),
    remark: String(r.remark ?? ''),
  }))
}

export function mappedRowsToPILines(
  rows: Record<string, string | number>[],
  piId: string,
  currency: string,
  products?: ProductMaster[],
): PILine[] {
  const lineCurrency = normalizeCurrency(currency)
  return rows.map((r, i) => {
    const quantity = Number(r.quantity) || 0
    const { unitPrice, totalAmount } = normalizePILineMoney({
      quantity,
      unitPrice: Number(r.unitPrice) || 0,
    })
    const sku = String(r.sku ?? '')
    const productCode = String(r.productCode ?? '')
    let productImage = r.productImage ? String(r.productImage) : undefined
    if (!productImage && products?.length) {
      productImage = resolveProductImage(sku, productCode, products)
    }
    return {
      id: uid('pil'),
      piId,
      rowNo: Number(r.rowNo) || i + 1,
      productImage,
      sku: String(r.sku ?? ''),
      productCode: String(r.productCode ?? ''),
      supplierProductNo: String(r.supplierProductNo ?? ''),
      productName: String(r.productName ?? ''),
      quantity,
      unitPrice,
      totalAmount,
      currency: lineCurrency,
      deliveryDate: String(r.deliveryDate ?? ''),
      packingInfo: String(r.packingInfo ?? ''),
      remark: '',
      rawData: r as Record<string, unknown>,
      recognitionStatus: 'ok' as const,
    }
  })
}

export function getTargetFields(sourceType: DataSourceType): readonly string[] {
  switch (sourceType) {
    case 'product':
      return [
        'sku',
        'productCode',
        'supplierProductNo',
        'productName',
        'unitPrice',
        'category',
        'unit',
        'remark',
      ]
    case 'inventory':
      return ['sku', 'productCode', 'productName', 'currentStock', 'availableStock', 'inboundStock']
    case 'demand':
      return [
        'demandNo',
        'sku',
        'productCode',
        'productName',
        'requiredQty',
        'targetPrice',
        'requiredDeliveryDate',
        'priceTolerancePercent',
        'status',
        'remark',
      ]
    case 'pi':
      return [
        'sku',
        'productCode',
        'supplierProductNo',
        'productName',
        'productImage',
        'quantity',
        'unitPrice',
        'totalAmount',
        'deliveryDate',
        'packingInfo',
        'remark',
      ]
  }
}

export const FIELD_LABELS: Record<string, string> = {
  sku: 'SKU',
  productCode: '产品编号',
  supplierProductNo: '供应商编号',
  productName: '产品名称',
  productImage: '产品图片',
  category: '分类',
  unit: '单位',
  remark: '备注',
  currentStock: '现有库存',
  availableStock: '可用库存',
  inboundStock: '在途库存',
  demandNo: '需求单号',
  requiredQty: '需求数量',
  targetPrice: '目标价',
  currency: '币种',
  requiredDeliveryDate: '需求交期',
  priceTolerancePercent: '价格容差%',
  status: '状态',
  quantity: '数量',
  unitPrice: '单价',
  totalAmount: '总金额',
  deliveryDate: '交期',
  packingInfo: '箱规/装箱数',
  rowNo: '行号',
  barcode: 'Barcode',
  artNo: '货号 (Art No.)',
  cartons: '箱数',
  grossWeight: '毛重(KG)',
  netWeight: '净重(KG)',
  cbm: '体积(CBM)',
}
