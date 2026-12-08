type FieldKind = 'text' | 'text?' | 'num' | 'num?' | 'int' | 'bool' | 'json' | 'texts' | 'ts'

interface Field {
  camel: string
  snake: string
  kind: FieldKind
}

function field(camel: string, snake: string, kind: FieldKind): Field {
  return { camel, snake, kind }
}

function asNumber(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function rowFromDb<T>(row: Record<string, unknown>, fields: Field[]): T {
  const out: Record<string, unknown> = {}
  for (const item of fields) {
    const raw = row[item.snake]
    switch (item.kind) {
      case 'text':
        out[item.camel] = raw == null ? '' : String(raw)
        break
      case 'text?':
        out[item.camel] = raw == null || raw === '' ? undefined : String(raw)
        break
      case 'num':
        out[item.camel] = asNumber(raw) ?? 0
        break
      case 'num?':
        out[item.camel] = asNumber(raw)
        break
      case 'int':
        out[item.camel] = Math.trunc(asNumber(raw) ?? 0)
        break
      case 'bool':
        out[item.camel] = raw === true
        break
      case 'json':
        out[item.camel] = raw == null ? undefined : raw
        break
      case 'texts':
        out[item.camel] = Array.isArray(raw) ? raw.map(String) : []
        break
      case 'ts':
        out[item.camel] = raw == null ? '' : String(raw)
        break
      default:
        break
    }
  }
  return out as T
}

export function rowToDb(record: object, fields: Field[]): Record<string, unknown> {
  const source = record as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const item of fields) {
    if (!Object.prototype.hasOwnProperty.call(source, item.camel)) continue
    const value = source[item.camel]
    if (item.snake === 'updated_at' || item.snake === 'updated_by') continue
    if (value === undefined) {
      out[item.snake] = null
      continue
    }
    out[item.snake] = value
  }
  return out
}

const id = field('id', 'id', 'text')

export const productFields = [
  id,
  field('sku', 'sku', 'text'),
  field('productCode', 'product_code', 'text'),
  field('supplierProductNo', 'supplier_product_no', 'text'),
  field('productName', 'product_name', 'text'),
  field('productImage', 'product_image', 'text?'),
  field('unitPrice', 'unit_price', 'num?'),
  field('currency', 'currency', 'text'),
  field('category', 'category', 'text?'),
  field('unit', 'unit', 'text?'),
  field('remark', 'remark', 'text?'),
]

export const inventoryFields = [
  id,
  field('sku', 'sku', 'text'),
  field('productCode', 'product_code', 'text'),
  field('productName', 'product_name', 'text'),
  field('currentStock', 'current_stock', 'num'),
  field('availableStock', 'available_stock', 'num'),
  field('inboundStock', 'inbound_stock', 'num'),
  field('updatedAt', 'updated_at', 'ts'),
]

export const demandFields = [
  id,
  field('demandNo', 'demand_no', 'text'),
  field('sku', 'sku', 'text'),
  field('productCode', 'product_code', 'text'),
  field('supplierProductNo', 'supplier_product_no', 'text'),
  field('productName', 'product_name', 'text'),
  field('requiredQty', 'required_qty', 'num'),
  field('targetPrice', 'target_price', 'num?'),
  field('currency', 'currency', 'text'),
  field('requiredDeliveryDate', 'required_delivery_date', 'text?'),
  field('priceTolerancePercent', 'price_tolerance_percent', 'num'),
  field('status', 'status', 'text'),
  field('remark', 'remark', 'text?'),
]

export const piHeaderFields = [
  id,
  field('piNo', 'pi_no', 'text'),
  field('supplierName', 'supplier_name', 'text'),
  field('piDate', 'pi_date', 'text'),
  field('currency', 'currency', 'text'),
  field('sourceType', 'source_type', 'text'),
  field('fileName', 'file_name', 'text'),
  field('importedAt', 'imported_at', 'ts'),
  field('remark', 'remark', 'text?'),
  field('inTransitStatus', 'in_transit_status', 'text?'),
  field('warehouseArrivalStatus', 'warehouse_arrival_status', 'text?'),
  field('expectedArrivalDate', 'expected_arrival_date', 'text?'),
  field('warehouseArrivalDate', 'warehouse_arrival_date', 'text?'),
  field('shipmentDate', 'shipment_date', 'text?'),
  field('containerNo', 'container_no', 'text?'),
]

export const piLineFields = [
  id,
  field('piId', 'pi_id', 'text'),
  field('rowNo', 'row_no', 'int'),
  field('productImage', 'product_image', 'text?'),
  field('sku', 'sku', 'text'),
  field('productCode', 'product_code', 'text'),
  field('supplierProductNo', 'supplier_product_no', 'text'),
  field('productName', 'product_name', 'text'),
  field('quantity', 'quantity', 'num'),
  field('unitPrice', 'unit_price', 'num'),
  field('totalAmount', 'total_amount', 'num'),
  field('currency', 'currency', 'text'),
  field('deliveryDate', 'delivery_date', 'text?'),
  field('packingInfo', 'packing_info', 'text?'),
  field('remark', 'remark', 'text?'),
  field('processMeta', 'process_meta', 'json'),
  field('rawData', 'raw_data', 'json'),
  field('recognitionStatus', 'recognition_status', 'text'),
  field('userConfirmed', 'user_confirmed', 'bool'),
  field('sourceFileRef', 'source_file_ref', 'text?'),
]

export const seaShipmentFields = [
  id,
  field('invoiceNo', 'invoice_no', 'text'),
  field('containerNo', 'container_no', 'text'),
  field('shipmentDate', 'shipment_date', 'text'),
  field('fileName', 'file_name', 'text'),
  field('importedAt', 'imported_at', 'ts'),
  field('inTransitStatus', 'in_transit_status', 'text?'),
  field('warehouseArrivalStatus', 'warehouse_arrival_status', 'text?'),
  field('expectedArrivalDate', 'expected_arrival_date', 'text?'),
  field('warehouseArrivalDate', 'warehouse_arrival_date', 'text?'),
  field('remark', 'remark', 'text?'),
  field('goodsTotalAmount', 'goods_total_amount', 'num?'),
  field('currency', 'currency', 'text?'),
  field('freightCost', 'freight_cost', 'num?'),
  field('freightCurrency', 'freight_currency', 'text?'),
  field('lineCount', 'line_count', 'num?'),
  field('demandSettledBySku', 'demand_settled_by_sku', 'json'),
  field('demandSettledAt', 'demand_settled_at', 'text?'),
]

export const seaLineFields = [
  id,
  field('shipmentId', 'shipment_id', 'text'),
  field('rowNo', 'row_no', 'int'),
  field('barcode', 'barcode', 'text'),
  field('artNo', 'art_no', 'text'),
  field('productName', 'product_name', 'text'),
  field('quantity', 'quantity', 'num'),
  field('unitPrice', 'unit_price', 'num?'),
  field('amount', 'amount', 'num?'),
  field('cartons', 'cartons', 'num?'),
  field('grossWeight', 'gross_weight', 'num?'),
  field('netWeight', 'net_weight', 'num?'),
  field('cbm', 'cbm', 'num?'),
  field('matchedPiLineIds', 'matched_pi_line_ids', 'texts'),
  field('matchedPiIds', 'matched_pi_ids', 'texts'),
  field('matchConfidence', 'match_confidence', 'text?'),
  field('candidatePiLineIds', 'candidate_pi_line_ids', 'texts'),
  field('matchWarnings', 'match_warnings', 'texts'),
]

export const mappingFields = [
  id,
  field('supplierName', 'supplier_name', 'text'),
  field('supplierProductNo', 'supplier_product_no', 'text'),
  field('piProductName', 'pi_product_name', 'text'),
  field('mappedSku', 'mapped_sku', 'text'),
  field('mappedProductCode', 'mapped_product_code', 'text'),
  field('confirmedAt', 'confirmed_at', 'ts'),
]

export const skuAliasFields = [
  id,
  field('oldSku', 'old_sku', 'text'),
  field('oldProductCode', 'old_product_code', 'text'),
  field('newSku', 'new_sku', 'text'),
  field('newProductCode', 'new_product_code', 'text'),
  field('remark', 'remark', 'text?'),
  field('createdAt', 'created_at', 'ts'),
  field('updatedAt', 'updated_at', 'ts'),
]

export const templateFields = [
  id,
  field('supplierName', 'supplier_name', 'text'),
  field('sourceType', 'source_type', 'text'),
  field('columnMappingJson', 'column_mapping_json', 'json'),
  field('createdAt', 'created_at', 'ts'),
  field('updatedAt', 'updated_at', 'ts'),
]

export const exchangeFields = [
  id,
  field('baseCurrency', 'base_currency', 'text'),
  field('rates', 'rates', 'json'),
  field('updatedAt', 'updated_at', 'ts'),
]

export const currencyFields = [
  id,
  field('presetCurrencies', 'preset_currencies', 'texts'),
  field('defaultProductCurrency', 'default_product_currency', 'text'),
  field('defaultPICurrency', 'default_pi_currency', 'text'),
  field('defaultDemandCurrency', 'default_demand_currency', 'text'),
  field('productPriceTolerancePercent', 'product_price_tolerance_percent', 'num'),
  field('updatedAt', 'updated_at', 'ts'),
]

const WHERE_COLUMNS: Record<string, string> = {
  piId: 'pi_id',
  shipmentId: 'shipment_id',
  id: 'id',
}

export function whereColumn(fieldName: string): string {
  const column = WHERE_COLUMNS[fieldName]
  if (!column) throw new Error(`Unsupported filter field: ${fieldName}`)
  return column
}
