import type {
  OrderDemand,
  PIHeader,
  PILine,
  ProductMaster,
  SeaShipment,
  SeaShipmentLine,
} from '../types'

export interface PIWorkbenchERPMappings {
  productIds: Record<string, number>
  supplierIds: Record<string, number>
  purchaseOrderLineIds: Record<string, number>
  inboundShipmentIds: Record<string, number>
  inboundShipmentLineIds: Record<string, number>
  erpProductIds: Record<string, number>
}

export interface PIWorkbenchERPRecord {
  entity: 'product' | 'demand' | 'pi' | 'pi_line' | 'sea_shipment' | 'sea_line'
  sourceId: string
  parentId?: string
  erpProductId?: number
  erpSupplierId?: number
  erpPurchaseOrderLineId?: number
  erpInboundShipmentId?: number
  erpInboundShipmentLineId?: number
  matchedPiLineIds?: string[]
  data: Record<string, unknown>
}

export function buildPIWorkbenchERPRecords(input: {
  demands: OrderDemand[]
  products: ProductMaster[]
  piHeaders: PIHeader[]
  piLines: PILine[]
  seaShipments: SeaShipment[]
  seaLines: SeaShipmentLine[]
  mappings: PIWorkbenchERPMappings
}): PIWorkbenchERPRecord[] {
  const { mappings } = input
  const requiredId = (map: Record<string, number>, sourceId: string, label: string) => {
    const id = map[sourceId]
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`Missing explicit ERP ${label} mapping for source ID ${sourceId}`)
    }
    return id
  }
  const optionalId = (map: Record<string, number>, sourceId: string, label: string) => {
    const id = map[sourceId]
    if (id === undefined) return undefined
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`Invalid ERP ${label} mapping for source ID ${sourceId}`)
    }
    return id
  }

  return [
    ...input.products.map((product) => ({
      entity: 'product' as const,
      sourceId: product.id,
      erpProductId: requiredId(mappings.erpProductIds, product.id, 'product ID'),
      data: { ...product },
    })),
    ...input.demands.map((demand) => ({
      entity: 'demand' as const,
      sourceId: demand.id,
      erpProductId: requiredId(mappings.productIds, demand.id, 'product ID'),
      data: { ...demand },
    })),
    ...input.piHeaders.map((pi) => ({
      entity: 'pi' as const,
      sourceId: pi.id,
      erpSupplierId: requiredId(mappings.supplierIds, pi.id, 'supplier ID'),
      data: { ...pi },
    })),
    ...input.piLines.map((line) => ({
      entity: 'pi_line' as const,
      sourceId: line.id,
      parentId: line.piId,
      erpProductId: requiredId(mappings.productIds, line.id, 'product ID'),
      ...(optionalId(mappings.purchaseOrderLineIds, line.id, 'purchase order line ID')
        ? { erpPurchaseOrderLineId: optionalId(mappings.purchaseOrderLineIds, line.id, 'purchase order line ID')! }
        : {}),
      data: { ...line },
    })),
    ...input.seaShipments.map((shipment) => ({
      entity: 'sea_shipment' as const,
      sourceId: shipment.id,
      ...(optionalId(mappings.inboundShipmentIds, shipment.id, 'inbound shipment ID')
        ? { erpInboundShipmentId: optionalId(mappings.inboundShipmentIds, shipment.id, 'inbound shipment ID')! }
        : {}),
      data: { ...shipment },
    })),
    ...input.seaLines.map((line) => ({
      entity: 'sea_line' as const,
      sourceId: line.id,
      parentId: line.shipmentId,
      erpProductId: requiredId(mappings.productIds, line.id, 'product ID'),
      ...(optionalId(mappings.inboundShipmentLineIds, line.id, 'inbound shipment line ID')
        ? { erpInboundShipmentLineId: optionalId(mappings.inboundShipmentLineIds, line.id, 'inbound shipment line ID')! }
        : {}),
      matchedPiLineIds: [...line.matchedPiLineIds],
      data: { ...line },
    })),
  ]
}

export async function syncPIWorkbenchToERP(
  options: {
    apiBaseUrl: string
    token: string
    records: PIWorkbenchERPRecord[]
    fetcher?: typeof fetch
  },
): Promise<{ results: Array<{ entity: string; sourceId: string; erpRecordId: number; created: boolean; changed: boolean }> }> {
  const baseUrl = options.apiBaseUrl.trim().replace(/\/+$/, '')
  if (!baseUrl || !options.token.trim()) throw new Error('ERP API 地址和访问令牌不能为空')
  const fetcher = options.fetcher ?? fetch
  const response = await fetcher(`${baseUrl}/api/v1/integrations/pi/workbench-sync/`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${options.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ records: options.records }),
  })
  const body = await response.json() as { results?: unknown; detail?: string }
  if (!response.ok) throw new Error(body.detail ?? `ERP sync failed (${response.status})`)
  return body as { results: Array<{ entity: string; sourceId: string; erpRecordId: number; created: boolean; changed: boolean }> }
}
