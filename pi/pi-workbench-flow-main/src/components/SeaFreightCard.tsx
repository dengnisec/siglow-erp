import { Eye, FileSpreadsheet, Ship } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import type { InTransitStatus, PILine, SeaShipment, SeaShipmentLine, SkuAliasMapping, WarehouseArrivalStatus } from '../types'
import { formatMoney, formatDecimal, formatUnitPrice } from '../lib/amountTotals'
import { exportSeaFreightList } from '../lib/listExport'
import { seaShipmentLineMatchesSearchQuery, seaShipmentLinesMatchSearchQuery } from '../lib/shipmentSummary'
import { SkuAliasIndex } from '../lib/skuAlias'
import { IN_TRANSIT_STATUS_OPTIONS, WAREHOUSE_ARRIVAL_STATUS_OPTIONS } from '../lib/piLogistics'
import { IN_TRANSIT_STATUS_LABELS, WAREHOUSE_ARRIVAL_STATUS_LABELS, DEMAND_REMAINING_QTY_LABEL } from '../lib/labels'
import { ExportModeMenu } from './ExportModeMenu'
import { Modal } from './Modal'
import { ScrollableTable } from './ScrollableTable'

type SeaLineSortKey =
  | 'rowNo'
  | 'barcode'
  | 'artNo'
  | 'productName'
  | 'quantity'
  | 'unitPrice'
  | 'amount'
  | 'matchedPi'

type ShipmentListSortKey =
  | 'containerNo'
  | 'invoiceNo'
  | 'shipmentDate'
  | 'lineCount'
  | 'goodsTotalAmount'
  | 'freightCost'
  | 'inTransitStatus'
  | 'warehouseArrivalStatus'

const SEA_LINE_SORT_COLUMNS: { key: SeaLineSortKey; label: string }[] = [
  { key: 'rowNo', label: '行号' },
  { key: 'barcode', label: '产品编号' },
  { key: 'artNo', label: '货号' },
  { key: 'productName', label: '产品名称' },
  { key: 'quantity', label: '出货数量' },
  { key: 'unitPrice', label: '单价' },
  { key: 'amount', label: '金额' },
  { key: 'matchedPi', label: '匹配 PI' },
]

const SEA_LINE_NUMERIC_SORT_KEYS = new Set<SeaLineSortKey>(['rowNo', 'quantity', 'unitPrice', 'amount'])

const SHIPMENT_LIST_SORT_COLUMNS: { key: ShipmentListSortKey; label: string }[] = [
  { key: 'containerNo', label: '柜号' },
  { key: 'invoiceNo', label: '发票号' },
  { key: 'shipmentDate', label: '出货时间' },
  { key: 'lineCount', label: '明细行数' },
  { key: 'goodsTotalAmount', label: '货值合计' },
  { key: 'freightCost', label: '运费' },
  { key: 'inTransitStatus', label: '在途状态' },
  { key: 'warehouseArrivalStatus', label: '到仓状态' },
]

const SHIPMENT_LIST_NUMERIC_SORT_KEYS = new Set<ShipmentListSortKey>([
  'lineCount',
  'goodsTotalAmount',
  'freightCost',
])

function sortIndicator(active: boolean, asc: boolean): string {
  return active ? (asc ? ' ↑' : ' ↓') : ''
}

function matchedPiLabel(
  line: SeaShipmentLine,
  piLabelById: ReadonlyMap<string, string>,
): string {
  if (line.matchedPiIds.length === 0) return '未匹配'
  return line.matchedPiIds.map((id) => piLabelById.get(id) ?? id).join(' / ')
}

function compareSeaLines(
  a: SeaShipmentLine,
  b: SeaShipmentLine,
  key: SeaLineSortKey,
  asc: boolean,
  piLabelById: ReadonlyMap<string, string>,
): number {
  let cmp = 0

  if (key === 'matchedPi') {
    const aMatched = a.matchedPiIds.length > 0
    const bMatched = b.matchedPiIds.length > 0
    if (aMatched !== bMatched) cmp = aMatched ? -1 : 1
    else cmp = matchedPiLabel(a, piLabelById).localeCompare(matchedPiLabel(b, piLabelById), 'zh-CN')
  } else if (SEA_LINE_NUMERIC_SORT_KEYS.has(key)) {
    const av =
      key === 'rowNo'
        ? a.rowNo
        : key === 'quantity'
          ? a.quantity
          : key === 'unitPrice'
            ? a.unitPrice ?? 0
            : a.amount ?? 0
    const bv =
      key === 'rowNo'
        ? b.rowNo
        : key === 'quantity'
          ? b.quantity
          : key === 'unitPrice'
            ? b.unitPrice ?? 0
            : b.amount ?? 0
    cmp = av - bv
  } else {
    const av = String(a[key] ?? '')
    const bv = String(b[key] ?? '')
    cmp = av.localeCompare(bv, 'zh-CN')
  }

  if (cmp !== 0) return asc ? cmp : -cmp
  return asc ? a.rowNo - b.rowNo : b.rowNo - a.rowNo
}

function compareShipments(a: SeaShipment, b: SeaShipment, key: ShipmentListSortKey, asc: boolean): number {
  let cmp = 0

  if (SHIPMENT_LIST_NUMERIC_SORT_KEYS.has(key)) {
    const av =
      key === 'lineCount'
        ? a.lineCount ?? 0
        : key === 'goodsTotalAmount'
          ? a.goodsTotalAmount ?? 0
          : a.freightCost ?? 0
    const bv =
      key === 'lineCount'
        ? b.lineCount ?? 0
        : key === 'goodsTotalAmount'
          ? b.goodsTotalAmount ?? 0
          : b.freightCost ?? 0
    cmp = av - bv
  } else if (key === 'inTransitStatus') {
    cmp = (IN_TRANSIT_STATUS_LABELS[a.inTransitStatus ?? ''] ?? '').localeCompare(
      IN_TRANSIT_STATUS_LABELS[b.inTransitStatus ?? ''] ?? '',
      'zh-CN',
    )
  } else if (key === 'warehouseArrivalStatus') {
    cmp = (WAREHOUSE_ARRIVAL_STATUS_LABELS[a.warehouseArrivalStatus ?? ''] ?? '').localeCompare(
      WAREHOUSE_ARRIVAL_STATUS_LABELS[b.warehouseArrivalStatus ?? ''] ?? '',
      'zh-CN',
    )
  } else {
    cmp = String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'zh-CN')
  }

  if (cmp !== 0) return asc ? cmp : -cmp
  return asc
    ? a.shipmentDate.localeCompare(b.shipmentDate)
    : b.shipmentDate.localeCompare(a.shipmentDate)
}

function seaLineMatchesSearch(
  line: SeaShipmentLine,
  query: string,
  piLabelById: ReadonlyMap<string, string>,
  aliasIndex: SkuAliasIndex,
  piLineById: ReadonlyMap<string, PILine>,
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true

  if (seaShipmentLineMatchesSearchQuery(line, q, aliasIndex, piLineById)) return true

  const piLabel = matchedPiLabel(line, piLabelById).toLowerCase()
  return piLabel.includes(q)
}

interface SeaFreightCardProps {
  readOnly?: boolean
  onImportSeaFreight: () => void
  onImportSeaFreightExcel: () => void
}

export function SeaFreightCard({
  readOnly = false,
  onImportSeaFreight,
  onImportSeaFreightExcel,
}: SeaFreightCardProps) {
  const { seaShipments, seaShipmentLines, piHeaders, allPiLines, skuAliases } = useWorkbench()
  const [listOpen, setListOpen] = useState(false)
  const [detailShipment, setDetailShipment] = useState<SeaShipment | null>(null)
  const totalGoodsAmount = useMemo(
    () => seaShipments.reduce((sum, s) => sum + (s.goodsTotalAmount ?? 0), 0),
    [seaShipments],
  )
  const totalFreight = useMemo(
    () => seaShipments.reduce((sum, s) => sum + (s.freightCost ?? 0), 0),
    [seaShipments],
  )
  const summaryCurrency = seaShipments[0]?.currency ?? 'CNY'

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="space-y-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-800">海运出货</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-500">标准 INV&PL 导入 · 非标准文件可用 Excel 字段匹配</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!readOnly ? (
              <>
                <button type="button" onClick={onImportSeaFreight} className="card-btn bg-emerald-600 text-white hover:bg-emerald-700">
                  <FileSpreadsheet size={16} />
                  INV&PL 导入
                </button>
                <button
                  type="button"
                  onClick={onImportSeaFreightExcel}
                  className="card-btn border border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
                >
                  <FileSpreadsheet size={16} />
                  导入 Excel
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setDetailShipment(null)
                setListOpen(true)
              }}
              className="card-btn bg-slate-700 text-white hover:bg-slate-800"
            >
              <Eye size={16} />
              查看出货记录
            </button>
            <ExportModeMenu
              disabled={seaShipments.length === 0}
              onExport={(mode) => exportSeaFreightList(seaShipments, seaShipmentLines, piHeaders, mode)}
            />
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="flex items-center gap-2">
            <Ship size={22} className="text-sky-600" />
            <div className="text-3xl font-bold tabular-nums text-slate-700">{seaShipments.length}</div>
          </div>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
            {seaShipments.length > 0 ? (
              <>
                最近柜号 {seaShipments[0].containerNo} · {seaShipments[0].shipmentDate}
                {totalGoodsAmount > 0 && (
                  <> · 货值 {formatMoney(totalGoodsAmount, summaryCurrency)}</>
                )}
                {totalFreight > 0 && <> · 运费 {formatMoney(totalFreight, summaryCurrency)}</>}
              </>
            ) : (
              '导入 INV&PL 后自动匹配全部 PI 的 SKU/条码'
            )}
          </p>
        </div>
      </div>

      <SeaFreightListModal
        open={listOpen}
        readOnly={readOnly}
        shipments={seaShipments}
        seaShipmentLines={seaShipmentLines}
        allPiLines={allPiLines}
        skuAliases={skuAliases}
        onClose={() => setListOpen(false)}
        onSelect={(shipment) => {
          setListOpen(false)
          setDetailShipment(shipment)
        }}
      />

      {detailShipment && (
        <SeaFreightDetailModal
          open
          readOnly={readOnly}
          shipment={detailShipment}
          onClose={() => setDetailShipment(null)}
          onBack={() => {
            setDetailShipment(null)
            setListOpen(true)
          }}
        />
      )}
    </>
  )
}

function shipmentMatchesSearch(
  shipment: SeaShipment,
  lines: SeaShipmentLine[],
  q: string,
  aliasIndex: SkuAliasIndex,
  piLineById: ReadonlyMap<string, PILine>,
): boolean {
  if (
    shipment.containerNo.toLowerCase().includes(q) ||
    shipment.invoiceNo.toLowerCase().includes(q) ||
    shipment.shipmentDate.includes(q)
  ) {
    return true
  }
  return seaShipmentLinesMatchSearchQuery(lines, q, aliasIndex, piLineById)
}

function SeaFreightListModal({
  open,
  readOnly = false,
  shipments,
  seaShipmentLines,
  allPiLines,
  skuAliases,
  onClose,
  onSelect,
}: {
  open: boolean
  readOnly?: boolean
  shipments: SeaShipment[]
  seaShipmentLines: SeaShipmentLine[]
  allPiLines: PILine[]
  skuAliases: SkuAliasMapping[]
  onClose: () => void
  onSelect: (shipment: SeaShipment) => void
}) {
  const { updateSeaShipmentLogistics } = useWorkbench()
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<ShipmentListSortKey>('shipmentDate')
  const [sortAsc, setSortAsc] = useState(false)
  const [savingId, setSavingId] = useState<string | null>(null)

  const aliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])
  const piLineById = useMemo(() => new Map(allPiLines.map((line) => [line.id, line])), [allPiLines])

  const updateStatus = async (
    shipment: SeaShipment,
    patch: Partial<Pick<SeaShipment, 'inTransitStatus' | 'warehouseArrivalStatus'>>,
  ) => {
    if (readOnly || savingId) return
    setSavingId(shipment.id)
    try {
      const result = await updateSeaShipmentLogistics(shipment.id, patch)
      if (result.demandDeducted > 0) {
        window.alert(`已更新到仓状态，并从${DEMAND_REMAINING_QTY_LABEL}扣减 ${result.demandDeducted} 件`)
      }
    } finally {
      setSavingId(null)
    }
  }

  const linesByShipmentId = useMemo(() => {
    const map = new Map<string, SeaShipmentLine[]>()
    for (const line of seaShipmentLines) {
      const list = map.get(line.shipmentId) ?? []
      list.push(line)
      map.set(line.shipmentId, list)
    }
    return map
  }, [seaShipmentLines])

  const filtered = useMemo(() => {
    if (!search.trim()) return shipments
    const q = search.toLowerCase()
    return shipments.filter((s) =>
      shipmentMatchesSearch(s, linesByShipmentId.get(s.id) ?? [], q, aliasIndex, piLineById),
    )
  }, [shipments, search, linesByShipmentId, aliasIndex, piLineById])

  const sorted = useMemo(
    () => [...filtered].sort((a, b) => compareShipments(a, b, sortKey, sortAsc)),
    [filtered, sortKey, sortAsc],
  )

  const toggleSort = (key: ShipmentListSortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else {
      setSortKey(key)
      setSortAsc(key === 'shipmentDate' ? false : true)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="海运出货记录" wide>
      <div className="mb-4">
        <input
          type="search"
          placeholder="搜索柜号 / 发票号 / 出货日期 / SKU / 产品编号..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      {shipments.length === 0 ? (
        <p className="py-12 text-center text-slate-400">暂无出货记录，请使用「标准 INV&PL 导入」</p>
      ) : (
        <ScrollableTable maxHeightClass="max-h-[60vh]">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
              <tr>
                {SHIPMENT_LIST_SORT_COLUMNS.map(({ key, label }) => (
                  <th key={key} className="px-3 py-2 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort(key)}
                      className="inline-flex items-center gap-0.5 hover:text-indigo-700"
                    >
                      {label}
                      {sortIndicator(sortKey === key, sortAsc)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    无匹配结果
                  </td>
                </tr>
              ) : (
                sorted.map((shipment) => (
                <tr key={shipment.id} className="border-t border-slate-100 hover:bg-slate-50/80">
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => onSelect(shipment)}
                      className="font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                    >
                      {shipment.containerNo}
                    </button>
                  </td>
                  <td className="px-3 py-2">{shipment.invoiceNo}</td>
                  <td className="px-3 py-2 tabular-nums">{shipment.shipmentDate}</td>
                  <td className="px-3 py-2 tabular-nums text-slate-600">
                    {shipment.lineCount ?? '—'}
                  </td>
                  <td className="px-3 py-2 tabular-nums font-medium text-slate-800">
                    {(shipment.goodsTotalAmount ?? 0) > 0
                      ? formatMoney(shipment.goodsTotalAmount!, shipment.currency ?? 'CNY')
                      : '—'}
                  </td>
                  <td className="px-3 py-2 tabular-nums text-slate-700">
                    {(shipment.freightCost ?? 0) > 0
                      ? formatMoney(shipment.freightCost!, shipment.freightCurrency ?? shipment.currency ?? 'CNY')
                      : '—'}
                  </td>
                  <td className="px-3 py-2">
                    <select
                      value={shipment.inTransitStatus ?? ''}
                      disabled={readOnly || savingId === shipment.id}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const inTransitStatus = e.target.value as InTransitStatus
                        void updateStatus(shipment, {
                          inTransitStatus,
                          ...(inTransitStatus === 'delivered'
                            ? { warehouseArrivalStatus: 'arrived' as WarehouseArrivalStatus }
                            : {}),
                        })
                      }}
                      className="max-w-[7.5rem] rounded border border-slate-300 bg-white px-2 py-1 text-sm disabled:bg-slate-100"
                    >
                      {IN_TRANSIT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value || 'empty'} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      value={shipment.warehouseArrivalStatus ?? ''}
                      disabled={readOnly || savingId === shipment.id}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        void updateStatus(shipment, {
                          warehouseArrivalStatus: e.target.value as WarehouseArrivalStatus,
                        })
                      }
                      className="max-w-[7.5rem] rounded border border-slate-300 bg-white px-2 py-1 text-sm disabled:bg-slate-100"
                    >
                      {WAREHOUSE_ARRIVAL_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value || 'empty'} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
                ))
              )}
            </tbody>
          </table>
        </ScrollableTable>
      )}

      <p className="mt-3 text-xs text-slate-500">
        共 {sorted.length} 条出货记录{search.trim() ? ` / 总计 ${shipments.length} 条` : ''} · 点击表头可排序
        {!readOnly ? ' · 可直接修改在途/到仓状态' : ''}
      </p>
    </Modal>
  )
}

function SeaFreightDetailModal({
  open,
  readOnly = false,
  shipment,
  onClose,
  onBack,
}: {
  open: boolean
  readOnly?: boolean
  shipment: SeaShipment
  onClose: () => void
  onBack: () => void
}) {
  const { piHeaders, getSeaShipmentLines, updateSeaShipmentLogistics, allPiLines, skuAliases } = useWorkbench()
  const [lines, setLines] = useState<SeaShipmentLine[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SeaLineSortKey>('rowNo')
  const [sortAsc, setSortAsc] = useState(true)
  const [form, setForm] = useState<{
    shipmentDate: string
    inTransitStatus: InTransitStatus
    warehouseArrivalStatus: WarehouseArrivalStatus
    expectedArrivalDate: string
    warehouseArrivalDate: string
    freightCost: string
    freightCurrency: string
    remark: string
  }>({
    shipmentDate: shipment.shipmentDate,
    inTransitStatus: shipment.inTransitStatus ?? '',
    warehouseArrivalStatus: shipment.warehouseArrivalStatus ?? '',
    expectedArrivalDate: shipment.expectedArrivalDate ?? '',
    warehouseArrivalDate: shipment.warehouseArrivalDate ?? '',
    freightCost: shipment.freightCost != null ? String(shipment.freightCost) : '',
    freightCurrency: shipment.freightCurrency ?? shipment.currency ?? 'CNY',
    remark: shipment.remark ?? '',
  })

  useEffect(() => {
    setForm({
      shipmentDate: shipment.shipmentDate,
      inTransitStatus: shipment.inTransitStatus ?? '',
      warehouseArrivalStatus: shipment.warehouseArrivalStatus ?? '',
      expectedArrivalDate: shipment.expectedArrivalDate ?? '',
      warehouseArrivalDate: shipment.warehouseArrivalDate ?? '',
      freightCost: shipment.freightCost != null ? String(shipment.freightCost) : '',
      freightCurrency: shipment.freightCurrency ?? shipment.currency ?? 'CNY',
      remark: shipment.remark ?? '',
    })
  }, [shipment])

  useEffect(() => {
    setSearch('')
    setSortKey('rowNo')
    setSortAsc(true)
  }, [shipment.id])

  useEffect(() => {
    setLoading(true)
    void getSeaShipmentLines(shipment.id)
      .then(setLines)
      .finally(() => setLoading(false))
  }, [shipment.id, getSeaShipmentLines])

  const matchedCount = lines.filter((l) => l.matchedPiLineIds.length > 0).length
  const piLabelById = useMemo(() => new Map(piHeaders.map((h) => [h.id, h.piNo || h.fileName])), [piHeaders])
  const aliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])
  const piLineById = useMemo(() => new Map(allPiLines.map((line) => [line.id, line])), [allPiLines])

  const filteredLines = useMemo(() => {
    if (!search.trim()) return lines
    return lines.filter((line) => seaLineMatchesSearch(line, search, piLabelById, aliasIndex, piLineById))
  }, [lines, search, piLabelById, aliasIndex, piLineById])

  const sortedLines = useMemo(
    () => [...filteredLines].sort((a, b) => compareSeaLines(a, b, sortKey, sortAsc, piLabelById)),
    [filteredLines, sortKey, sortAsc, piLabelById],
  )

  const toggleLineSort = (key: SeaLineSortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else {
      setSortKey(key)
      setSortAsc(key === 'quantity' || key === 'amount' || key === 'unitPrice' ? false : true)
    }
  }

  const saveLogistics = async () => {
    setSaving(true)
    try {
      const result = await updateSeaShipmentLogistics(shipment.id, {
        shipmentDate: form.shipmentDate,
        inTransitStatus: form.inTransitStatus as SeaShipment['inTransitStatus'],
        warehouseArrivalStatus: form.warehouseArrivalStatus as SeaShipment['warehouseArrivalStatus'],
        expectedArrivalDate: form.expectedArrivalDate || undefined,
        warehouseArrivalDate:
          form.warehouseArrivalStatus === 'arrived' ? form.warehouseArrivalDate || undefined : undefined,
        freightCost: form.freightCost.trim() ? Number(form.freightCost) : undefined,
        freightCurrency: form.freightCurrency.trim() || undefined,
        remark: form.remark || undefined,
      })
      const demandMsg =
        result.demandDeducted > 0
          ? `\n已从${DEMAND_REMAINING_QTY_LABEL}扣减 ${result.demandDeducted} 件（柜到仓自动满足）`
          : form.warehouseArrivalStatus === 'arrived'
            ? '\n到仓状态已更新（无匹配需求或未扣减）'
            : ''
      window.alert(`柜号状态已更新，并同步到关联 PI${demandMsg}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`海运出货 · ${shipment.containerNo}`} wide>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-slate-600">
          发票号：<span className="font-medium text-slate-800">{shipment.invoiceNo}</span>
          <span className="mx-2 text-slate-300">|</span>
          文件：{shipment.fileName}
        </div>
        <button type="button" onClick={onBack} className="text-sm text-indigo-600 hover:underline">
          返回出货列表
        </button>
      </div>

      <div className="mb-4 rounded-lg border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-slate-700">
        货值合计：
        <span className="font-semibold text-slate-900">
          {(shipment.goodsTotalAmount ?? 0) > 0
            ? formatMoney(shipment.goodsTotalAmount!, shipment.currency ?? 'CNY')
            : '—'}
        </span>
        {(shipment.freightCost ?? 0) > 0 && (
          <>
            <span className="mx-2 text-slate-300">|</span>
            含运费 {formatMoney(shipment.freightCost!, shipment.freightCurrency ?? shipment.currency ?? 'CNY')}
          </>
        )}
      </div>

      <div className="mb-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">出货时间</span>
          <input
            type="date"
            value={form.shipmentDate}
            onChange={(e) => setForm((prev) => ({ ...prev, shipmentDate: e.target.value }))}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">预计到仓</span>
          <input
            type="date"
            value={form.expectedArrivalDate}
            onChange={(e) => setForm((prev) => ({ ...prev, expectedArrivalDate: e.target.value }))}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">在途状态</span>
          <select
            value={form.inTransitStatus}
            onChange={(e) => {
              const inTransitStatus = e.target.value as InTransitStatus
              setForm((prev) => ({
                ...prev,
                inTransitStatus,
                ...(inTransitStatus === 'delivered'
                  ? {
                      warehouseArrivalStatus: 'arrived' as WarehouseArrivalStatus,
                      warehouseArrivalDate:
                        prev.warehouseArrivalDate || new Date().toISOString().slice(0, 10),
                    }
                  : {}),
              }))
            }}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          >
            {IN_TRANSIT_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value || 'empty'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">到仓状态</span>
          <select
            value={form.warehouseArrivalStatus}
            onChange={(e) => {
              const warehouseArrivalStatus = e.target.value as WarehouseArrivalStatus
              setForm((prev) => ({
                ...prev,
                warehouseArrivalStatus,
                warehouseArrivalDate:
                  warehouseArrivalStatus === 'arrived' && !prev.warehouseArrivalDate
                    ? new Date().toISOString().slice(0, 10)
                    : prev.warehouseArrivalDate,
              }))
            }}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          >
            {WAREHOUSE_ARRIVAL_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value || 'empty'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {form.warehouseArrivalStatus === 'arrived' && (
          <label className="block text-sm">
            <span className="mb-1 block text-slate-600">到仓日期</span>
            <input
              type="date"
              value={form.warehouseArrivalDate}
              onChange={(e) => setForm((prev) => ({ ...prev, warehouseArrivalDate: e.target.value }))}
              disabled={readOnly}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
            />
          </label>
        )}
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">运费</span>
          <input
            type="number"
            min={0}
            step={0.01}
            value={form.freightCost}
            onChange={(e) => setForm((prev) => ({ ...prev, freightCost: e.target.value }))}
            disabled={readOnly}
            placeholder="0.00"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">运费币种</span>
          <input
            type="text"
            value={form.freightCurrency}
            onChange={(e) => setForm((prev) => ({ ...prev, freightCurrency: e.target.value.toUpperCase() }))}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          />
        </label>
        <label className="block text-sm md:col-span-2">
          <span className="mb-1 block text-slate-600">备注</span>
          <input
            type="text"
            value={form.remark}
            onChange={(e) => setForm((prev) => ({ ...prev, remark: e.target.value }))}
            disabled={readOnly}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
          />
        </label>
        {!readOnly ? (
        <div className="md:col-span-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveLogistics()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {saving ? '保存中…' : '保存柜号状态并同步 PI'}
          </button>
        </div>
        ) : null}
      </div>

      {loading ? (
        <p className="py-8 text-center text-slate-400">加载明细…</p>
      ) : (
        <>
          <div className="mb-3">
            <input
              type="search"
              placeholder="搜索产品编号 / 货号 / SKU / 产品名称 / 匹配 PI…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <ScrollableTable maxHeightClass="max-h-[50vh]">
            <table className="min-w-full text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
                <tr>
                  {SEA_LINE_SORT_COLUMNS.map(({ key, label }) => (
                    <th key={key} className="px-3 py-2 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleLineSort(key)}
                        className="inline-flex items-center gap-0.5 hover:text-indigo-700"
                      >
                        {label}
                        {sortIndicator(sortKey === key, sortAsc)}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-400">
                      暂无明细行（可能因重复导入时数据关联错误）。请重新导入该柜号的 INV&PL 文件即可恢复。
                    </td>
                  </tr>
                ) : sortedLines.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-400">
                      无匹配结果
                    </td>
                  </tr>
                ) : (
                  sortedLines.map((line) => (
                  <tr
                    key={line.id}
                    className={`border-t border-slate-100 ${line.matchedPiLineIds.length === 0 ? 'bg-amber-50/60' : ''}`}
                  >
                    <td className="px-3 py-2 tabular-nums text-slate-500">{line.rowNo}</td>
                    <td className="px-3 py-2 font-medium">{line.barcode || '—'}</td>
                    <td className="px-3 py-2">{line.artNo || '—'}</td>
                    <td className="max-w-[200px] truncate px-3 py-2" title={line.productName}>
                      {line.productName || '—'}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{line.quantity}</td>
                    <td className="px-3 py-2 tabular-nums">{line.unitPrice != null ? formatUnitPrice(line.unitPrice) : '—'}</td>
                    <td className="px-3 py-2 tabular-nums">{line.amount != null ? formatDecimal(line.amount) : '—'}</td>
                    <td className="px-3 py-2">
                      {matchedPiLabel(line, piLabelById)}
                    </td>
                  </tr>
                  ))
                )}
              </tbody>
            </table>
          </ScrollableTable>
        </>
      )}

      <p className="mt-3 text-xs text-slate-500">
        共 {sortedLines.length} 行
        {search.trim() ? ` / 本柜 ${lines.length} 行` : ''}
        · 已匹配 PI {matchedCount} 行 · 未匹配 {lines.length - matchedCount} 行 · 点击表头可排序
      </p>
    </Modal>
  )
}
