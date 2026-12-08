import type {
  InTransitStatus,
  PIHeader,
  PILine,
  SeaShipment,
  SeaShipmentLine,
  WarehouseArrivalStatus,
} from '../types'
import {
  IN_TRANSIT_STATUS_LABELS,
  WAREHOUSE_ARRIVAL_STATUS_LABELS,
} from './labels'

export interface PiHeaderLogisticsSnapshot {
  piNo: string
  supplierName: string
  inTransitStatus?: string
  warehouseArrivalStatus?: string
  expectedArrivalDate?: string
  warehouseArrivalDate?: string
  shipmentDate?: string
  containerNo?: string
}

export function piHeaderToLogisticsSnapshot(header: PIHeader): PiHeaderLogisticsSnapshot {
  return {
    piNo: header.piNo,
    supplierName: header.supplierName,
    inTransitStatus: header.inTransitStatus,
    warehouseArrivalStatus: header.warehouseArrivalStatus,
    expectedArrivalDate: header.expectedArrivalDate,
    warehouseArrivalDate: header.warehouseArrivalDate,
    shipmentDate: header.shipmentDate,
    containerNo: header.containerNo,
  }
}

function uniqueNonEmpty(values: (string | undefined)[]): string[] {
  return [...new Set(values.map((v) => v?.trim()).filter((v): v is string => Boolean(v)))]
}

function joinUnique(values: (string | undefined)[]): string | undefined {
  const unique = uniqueNonEmpty(values)
  return unique.length ? unique.join(' / ') : undefined
}

function joinUniqueLabels(values: (string | undefined)[], labels: Record<string, string>): string | undefined {
  const unique = uniqueNonEmpty(values)
  if (!unique.length) return undefined
  return unique.map((v) => labels[v] ?? v).join(' / ')
}

export function aggregateLogisticsFromLines(
  lines: PILine[],
  piHeaderById?: Map<string, PiHeaderLogisticsSnapshot>,
) {
  if (!piHeaderById || lines.length === 0) {
    return {
      inTransitStatus: undefined,
      warehouseArrivalStatus: undefined,
      expectedArrivalDate: undefined,
      warehouseArrivalDate: undefined,
      shipmentDate: undefined,
      containerNo: undefined,
    }
  }

  const headers = [...new Set(lines.map((l) => l.piId))]
    .map((id) => piHeaderById.get(id))
    .filter((h): h is PiHeaderLogisticsSnapshot => Boolean(h))

  return {
    inTransitStatus: joinUniqueLabels(
      headers.map((h) => h.inTransitStatus),
      IN_TRANSIT_STATUS_LABELS,
    ),
    warehouseArrivalStatus: joinUniqueLabels(
      headers.map((h) => h.warehouseArrivalStatus),
      WAREHOUSE_ARRIVAL_STATUS_LABELS,
    ),
    expectedArrivalDate: joinUnique(headers.map((h) => h.expectedArrivalDate)),
    warehouseArrivalDate: joinUnique(headers.map((h) => h.warehouseArrivalDate)),
    shipmentDate: joinUnique(headers.map((h) => h.shipmentDate)),
    containerNo: joinUnique(headers.map((h) => h.containerNo)),
  }
}

export const IN_TRANSIT_STATUS_OPTIONS = [
  { value: '', label: '未设置' },
  { value: 'not_shipped', label: '未发货' },
  { value: 'shipped', label: '已发货' },
  { value: 'in_transit', label: '在途中' },
  { value: 'customs', label: '清关中' },
  { value: 'delivered', label: '已送达' },
] as const

export const WAREHOUSE_ARRIVAL_STATUS_OPTIONS = [
  { value: '', label: '未设置' },
  { value: 'pending', label: '待到仓' },
  { value: 'partial', label: '部分到仓' },
  { value: 'arrived', label: '已到仓' },
] as const

export type PiLogisticsPatch = Pick<
  PIHeader,
  | 'shipmentDate'
  | 'containerNo'
  | 'inTransitStatus'
  | 'warehouseArrivalStatus'
  | 'expectedArrivalDate'
  | 'warehouseArrivalDate'
>

function pickLatestNonEmptyStatus<T extends InTransitStatus | WarehouseArrivalStatus>(
  shipments: SeaShipment[],
  field: 'inTransitStatus' | 'warehouseArrivalStatus',
): T | undefined {
  const sorted = [...shipments].sort(
    (a, b) => new Date(b.importedAt).getTime() - new Date(a.importedAt).getTime(),
  )
  for (const shipment of sorted) {
    const value = shipment[field]
    if (value !== undefined && value !== '') return value as T
  }
  return undefined
}

/** 根据剩余海运出货记录汇总 PI 头上的物流字段；无关联出货时返回空值以清除匹配 */
export function aggregatePiLogisticsFromShipments(
  piId: string,
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
): PiLogisticsPatch {
  const shipmentById = new Map(shipments.map((shipment) => [shipment.id, shipment]))
  const related = new Map<string, SeaShipment>()

  for (const line of lines) {
    if (!line.matchedPiIds?.includes(piId)) continue
    const shipment = shipmentById.get(line.shipmentId)
    if (shipment) related.set(shipment.id, shipment)
  }

  const list = [...related.values()]
  if (list.length === 0) {
    return {
      shipmentDate: undefined,
      containerNo: undefined,
      inTransitStatus: undefined,
      warehouseArrivalStatus: undefined,
      expectedArrivalDate: undefined,
      warehouseArrivalDate: undefined,
    }
  }

  return {
    containerNo: joinUnique(list.map((shipment) => shipment.containerNo)),
    shipmentDate: joinUnique(list.map((shipment) => shipment.shipmentDate)),
    inTransitStatus: pickLatestNonEmptyStatus(list, 'inTransitStatus'),
    warehouseArrivalStatus: pickLatestNonEmptyStatus(list, 'warehouseArrivalStatus'),
    expectedArrivalDate: joinUnique(list.map((shipment) => shipment.expectedArrivalDate)),
    warehouseArrivalDate: joinUnique(
      list
        .filter((shipment) => shipment.warehouseArrivalStatus === 'arrived')
        .map((shipment) => shipment.warehouseArrivalDate || shipment.shipmentDate),
    ),
  }
}

export function piHeaderHasSeaFreightLogistics(header: PIHeader): boolean {
  return Boolean(
    header.containerNo?.trim() ||
      header.shipmentDate?.trim() ||
      header.inTransitStatus ||
      header.warehouseArrivalStatus ||
      header.expectedArrivalDate?.trim() ||
      header.warehouseArrivalDate?.trim(),
  )
}

export function collectPiIdsFromSeaShipmentLines(lines: SeaShipmentLine[]): string[] {
  return [...new Set(lines.flatMap((line) => line.matchedPiIds).filter(Boolean))]
}
