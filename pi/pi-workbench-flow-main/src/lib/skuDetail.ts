import type {
  InventoryItem,
  OrderDemand,
  PIHeader,
  PILine,
  ProductMaster,
  StatusSummaryRow,
} from '../types'
import { findProductBySkuOrCode, resolvePILineImage } from './productImage'
import { productKeysMatch, SkuAliasIndex, EMPTY_SKU_ALIAS_INDEX } from './skuAlias'
import { IN_TRANSIT_STATUS_LABELS, WAREHOUSE_ARRIVAL_STATUS_LABELS } from './labels'

export interface SkuPiSourceLine {
  lineId: string
  piId: string
  piNo: string
  supplierName: string
  piDate: string
  rowNo: number
  productName: string
  quantity: number
  unitPrice: number
  totalAmount: number
  currency: string
  deliveryDate?: string
  packingInfo?: string
  remark?: string
  productImage?: string
  inTransitStatus?: string
  warehouseArrivalStatus?: string
  expectedArrivalDate?: string
  shipmentDate?: string
}

export interface SkuDetail {
  sku: string
  productCode: string
  productName: string
  supplierProductNo: string
  productImage?: string
  productUnitPrice?: number
  productCurrency?: string
  demands: OrderDemand[]
  piSources: SkuPiSourceLine[]
  inventory?: InventoryItem
  piTotalQty: number
  requiredQty: number
  summaryRow?: StatusSummaryRow
}

export function buildSkuDetail(
  sku: string,
  productCode: string,
  context: {
    allPiLines: PILine[]
    piHeaders: PIHeader[]
    demands: OrderDemand[]
    products: ProductMaster[]
    inventory: InventoryItem[]
    summaryRow?: StatusSummaryRow
    aliasIndex?: SkuAliasIndex
  },
): SkuDetail {
  const headerById = new Map(context.piHeaders.map((header) => [header.id, header]))
  const product = findProductBySkuOrCode(sku, productCode, context.products)
  const aliasIndex = context.aliasIndex ?? EMPTY_SKU_ALIAS_INDEX

  const piSources: SkuPiSourceLine[] = context.allPiLines
    .filter((line) => productKeysMatch({ sku, productCode }, line, aliasIndex))
    .map((line) => {
      const header = headerById.get(line.piId)
      return {
        lineId: line.id,
        piId: line.piId,
        piNo: header?.piNo ?? '—',
        supplierName: header?.supplierName ?? '—',
        piDate: header?.piDate ?? '—',
        rowNo: line.rowNo,
        productName: line.productName,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        totalAmount: line.totalAmount,
        currency: line.currency || header?.currency || 'USD',
        deliveryDate: line.deliveryDate,
        packingInfo: line.packingInfo,
        remark: line.remark,
        productImage: resolvePILineImage(line, context.products),
        inTransitStatus: header?.inTransitStatus
          ? IN_TRANSIT_STATUS_LABELS[header.inTransitStatus] ?? header.inTransitStatus
          : undefined,
        warehouseArrivalStatus: header?.warehouseArrivalStatus
          ? WAREHOUSE_ARRIVAL_STATUS_LABELS[header.warehouseArrivalStatus] ?? header.warehouseArrivalStatus
          : undefined,
        expectedArrivalDate: header?.expectedArrivalDate,
        shipmentDate: header?.shipmentDate,
      }
    })
    .sort((a, b) => a.piNo.localeCompare(b.piNo) || a.rowNo - b.rowNo)

  const matchedDemands = context.demands.filter((demand) =>
    productKeysMatch({ sku, productCode }, demand, aliasIndex),
  )
  const matchedInventory = context.inventory.find((item) =>
    productKeysMatch({ sku, productCode }, item, aliasIndex),
  )

  const piTotalQty = piSources.reduce((sum, line) => sum + line.quantity, 0)
  const requiredQty =
    context.summaryRow?.requiredQty ??
    matchedDemands.reduce((sum, demand) => sum + demand.requiredQty, 0)

  const displayName =
    context.summaryRow?.productName ||
    piSources[0]?.productName ||
    matchedDemands[0]?.productName ||
    product?.productName ||
    ''

  return {
    sku: sku || product?.sku || '',
    productCode: productCode || product?.productCode || '',
    productName: displayName,
    supplierProductNo: context.summaryRow?.supplierProductNo || product?.supplierProductNo || '',
    productImage:
      context.summaryRow?.productImage ||
      piSources.find((line) => line.productImage)?.productImage ||
      product?.productImage,
    productUnitPrice: product?.unitPrice,
    productCurrency: product?.currency,
    demands: matchedDemands,
    piSources,
    inventory: matchedInventory,
    piTotalQty,
    requiredQty,
    summaryRow: context.summaryRow,
  }
}
