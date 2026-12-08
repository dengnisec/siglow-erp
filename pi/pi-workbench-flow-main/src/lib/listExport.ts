import type { ExchangeRateSettings, OrderDemand, PIHeader, PILine, SeaShipment, SeaShipmentLine } from '../types'
import { piLineAmount, primaryCurrency, sumPILineAmounts } from './amountTotals'
import { IN_TRANSIT_STATUS_LABELS, WAREHOUSE_ARRIVAL_STATUS_LABELS, DEMAND_REMAINING_QTY_LABEL } from './labels'

export type ListExportMode = 'list' | 'detail'

function exportStamp(): string {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
}

async function downloadExcel(
  fileName: string,
  sheets: { name: string; headers: string[]; rows: Record<string, unknown>[] }[],
) {
  const { exportToExcel } = await import('./excel')
  exportToExcel(fileName, sheets)
}

const DEMAND_HEADERS = [
  '需求单号',
  'SKU',
  '产品编号',
  '供应商编号',
  '产品名称',
  DEMAND_REMAINING_QTY_LABEL,
  '目标价',
  '币种',
  '需求交期',
  '价格容差%',
  '状态',
  '备注',
]

function demandToRow(d: OrderDemand): Record<string, unknown> {
  return {
    需求单号: d.demandNo,
    SKU: d.sku,
    产品编号: d.productCode,
    供应商编号: d.supplierProductNo,
    产品名称: d.productName,
    [DEMAND_REMAINING_QTY_LABEL]: d.requiredQty,
    目标价: d.targetPrice ?? '',
    币种: d.currency,
    需求交期: d.requiredDeliveryDate ?? '',
    '价格容差%': d.priceTolerancePercent,
    状态: d.status,
    备注: d.remark ?? '',
  }
}

export async function exportDemandsList(demands: OrderDemand[]): Promise<void> {
  if (demands.length === 0) return
  await downloadExcel(`下单需求列表_${exportStamp()}.xlsx`, [
    {
      name: '下单需求',
      headers: DEMAND_HEADERS,
      rows: demands.map(demandToRow),
    },
  ])
}

const PI_LINE_HEADERS = [
  'PI编号',
  '供应商',
  'PI日期',
  '行号',
  'SKU',
  '产品编号',
  '供应商编号',
  '产品名称',
  '数量',
  '单价',
  '总金额',
  '币种',
  '交期',
  '备注',
]

const PI_HEADER_LIST_HEADERS = [
  'PI编号',
  'PI日期',
  '供应商',
  '明细行数',
  '总金额',
  '币种',
  '出货柜号',
  '发货时间',
  '在途状态',
  '到仓状态',
  '文件名',
  '备注',
]

function buildPIHeaderListRows(
  piHeaders: PIHeader[],
  allPiLines: PILine[],
  rates?: ExchangeRateSettings,
): Record<string, unknown>[] {
  const linesByPiId = new Map<string, PILine[]>()
  for (const line of allPiLines) {
    const bucket = linesByPiId.get(line.piId) ?? []
    bucket.push(line)
    linesByPiId.set(line.piId, bucket)
  }

  return [...piHeaders]
    .sort((a, b) => {
      const aLabel = a.piNo?.trim() || a.fileName || a.id
      const bLabel = b.piNo?.trim() || b.fileName || b.id
      return aLabel.localeCompare(bLabel, 'zh-CN')
    })
    .map((header) => {
      const rows = linesByPiId.get(header.id) ?? []
      const totalAmount = sumPILineAmounts(rows, rates)
      const currency = primaryCurrency([header.currency, ...rows.map((r) => r.currency)], 'CNY')
      return {
        PI编号: header.piNo?.trim() || header.fileName || '未命名 PI',
        PI日期: header.piDate ?? '',
        供应商: header.supplierName ?? '',
        明细行数: rows.length,
        总金额: totalAmount > 0 ? totalAmount : '',
        币种: currency,
        出货柜号: header.containerNo ?? '',
        发货时间: header.shipmentDate ?? '',
        在途状态: header.inTransitStatus
          ? IN_TRANSIT_STATUS_LABELS[header.inTransitStatus] ?? header.inTransitStatus
          : '',
        到仓状态: header.warehouseArrivalStatus
          ? WAREHOUSE_ARRIVAL_STATUS_LABELS[header.warehouseArrivalStatus] ?? header.warehouseArrivalStatus
          : '',
        文件名: header.fileName ?? '',
        备注: header.remark ?? '',
      }
    })
}

function buildPILineDetailRows(piHeaders: PIHeader[], allPiLines: PILine[]): Record<string, unknown>[] {
  const headerById = new Map(piHeaders.map((h) => [h.id, h]))
  return allPiLines
    .map((line) => {
      const header = headerById.get(line.piId)
      return {
        行号: line.rowNo,
        line,
        header,
        piLabel: header?.piNo?.trim() || header?.fileName || '未命名 PI',
      }
    })
    .sort((a, b) => {
      const piCmp = a.piLabel.localeCompare(b.piLabel, 'zh-CN')
      if (piCmp !== 0) return piCmp
      return a.line.rowNo - b.line.rowNo
    })
    .map(({ line, header, piLabel }) => ({
      PI编号: piLabel,
      供应商: header?.supplierName ?? '',
      PI日期: header?.piDate ?? '',
      行号: line.rowNo,
      SKU: line.sku,
      产品编号: line.productCode,
      供应商编号: line.supplierProductNo,
      产品名称: line.productName,
      数量: line.quantity,
      单价: line.unitPrice,
      总金额: piLineAmount(line),
      币种: line.currency || header?.currency || '',
      交期: line.deliveryDate ?? '',
      备注: line.remark ?? '',
    }))
}

export async function exportPIList(
  piHeaders: PIHeader[],
  allPiLines: PILine[],
  mode: ListExportMode = 'detail',
  rates?: ExchangeRateSettings,
): Promise<void> {
  if (mode === 'list') {
    if (piHeaders.length === 0) return
    await downloadExcel(`PI数据列表_${exportStamp()}.xlsx`, [
      {
        name: 'PI列表',
        headers: PI_HEADER_LIST_HEADERS,
        rows: buildPIHeaderListRows(piHeaders, allPiLines, rates),
      },
    ])
    return
  }

  if (allPiLines.length === 0) return
  await downloadExcel(`PI数据明细_${exportStamp()}.xlsx`, [
    {
      name: 'PI明细',
      headers: PI_LINE_HEADERS,
      rows: buildPILineDetailRows(piHeaders, allPiLines),
    },
  ])
}

const SEA_SHIPMENT_HEADERS = [
  '柜号',
  '发票号',
  '出货日期',
  '在途状态',
  '到仓状态',
  '预计到仓',
  '实际到仓',
  '货值合计',
  '货值币种',
  '运费',
  '运费币种',
  '明细行数',
  '文件名',
  '备注',
]

const SEA_LINE_HEADERS = [
  '柜号',
  '发票号',
  '出货日期',
  '行号',
  '产品编号',
  '货号',
  '产品名称',
  '出货数量',
  '单价',
  '金额',
  '匹配PI',
]

function buildSeaShipmentListRows(shipments: SeaShipment[]): Record<string, unknown>[] {
  return shipments.map((s) => ({
    柜号: s.containerNo,
    发票号: s.invoiceNo,
    出货日期: s.shipmentDate,
    在途状态: s.inTransitStatus ? IN_TRANSIT_STATUS_LABELS[s.inTransitStatus] ?? s.inTransitStatus : '',
    到仓状态: s.warehouseArrivalStatus
      ? WAREHOUSE_ARRIVAL_STATUS_LABELS[s.warehouseArrivalStatus] ?? s.warehouseArrivalStatus
      : '',
    预计到仓: s.expectedArrivalDate ?? '',
    实际到仓: s.warehouseArrivalDate ?? '',
    货值合计: s.goodsTotalAmount ?? '',
    货值币种: s.currency ?? '',
    运费: s.freightCost ?? '',
    运费币种: s.freightCurrency ?? '',
    明细行数: s.lineCount ?? '',
    文件名: s.fileName,
    备注: s.remark ?? '',
  }))
}

function buildSeaLineDetailRows(
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
  piHeaders: PIHeader[],
): Record<string, unknown>[] {
  const shipmentById = new Map(shipments.map((s) => [s.id, s]))
  const piLabelById = new Map(piHeaders.map((h) => [h.id, h.piNo?.trim() || h.fileName || h.id]))

  return lines
    .map((line) => ({ line, shipment: shipmentById.get(line.shipmentId) }))
    .filter((item): item is { line: SeaShipmentLine; shipment: SeaShipment } => Boolean(item.shipment))
    .sort((a, b) => {
      const containerCmp = a.shipment.containerNo.localeCompare(b.shipment.containerNo, 'zh-CN')
      if (containerCmp !== 0) return containerCmp
      return a.line.rowNo - b.line.rowNo
    })
    .map(({ line, shipment }) => ({
      柜号: shipment.containerNo,
      发票号: shipment.invoiceNo,
      出货日期: shipment.shipmentDate,
      行号: line.rowNo,
      产品编号: line.barcode,
      货号: line.artNo,
      产品名称: line.productName,
      出货数量: line.quantity,
      单价: line.unitPrice ?? '',
      金额: line.amount ?? '',
      匹配PI: [...new Set(line.matchedPiIds.map((id) => piLabelById.get(id) ?? id))].join(', '),
    }))
}

export async function exportSeaFreightList(
  shipments: SeaShipment[],
  lines: SeaShipmentLine[],
  piHeaders: PIHeader[],
  mode: ListExportMode = 'detail',
): Promise<void> {
  if (mode === 'list') {
    if (shipments.length === 0) return
    await downloadExcel(`海运出货列表_${exportStamp()}.xlsx`, [
      {
        name: '出货柜',
        headers: SEA_SHIPMENT_HEADERS,
        rows: buildSeaShipmentListRows(shipments),
      },
    ])
    return
  }

  if (lines.length === 0) return
  await downloadExcel(`海运出货明细_${exportStamp()}.xlsx`, [
    {
      name: '出货明细',
      headers: SEA_LINE_HEADERS,
      rows: buildSeaLineDetailRows(shipments, lines, piHeaders),
    },
  ])
}
