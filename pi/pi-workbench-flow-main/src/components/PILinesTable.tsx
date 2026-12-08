import { useEffect, useMemo, useState } from 'react'
import { Check, CheckCheck, Edit2, ImageIcon, Trash2 } from 'lucide-react'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { useWorkbench } from '../store/WorkbenchContext'
import { findProductBySku } from '../lib/piProductPriceCompare'
import { Modal } from './Modal'
import { Btn, SectionCard } from './DataCard'
import { ImagePreview } from './ImagePreview'
import { ScrollableTable } from './ScrollableTable'
import { PIUnitPriceCell } from './PIUnitPriceCell'
import { resolvePILineImage } from '../lib/productImage'
import { persistProductImage } from '../lib/sharedImageClient'
import { normalizeSharedImageRef } from '../lib/sharedImage'
import { formatMoney, formatDecimal, piLineAmount, sumPILineAmounts } from '../lib/amountTotals'
import type { PILine } from '../types'

interface PILinesTableProps {
  onImportExcel: () => void
  onImportImage: () => void
  embedded?: boolean
  hideImportActions?: boolean
  readOnly?: boolean
  initialPiFilter?: PiViewFilter
  initialSearch?: string
}

type ConfirmFilter = 'all' | 'pending' | 'confirmed' | 'warning' | 'error'

type PiViewFilter = 'current' | 'all' | string

type PILineSortKey =
  | 'piNo'
  | 'rowNo'
  | 'sku'
  | 'productCode'
  | 'productName'
  | 'quantity'
  | 'unitPrice'
  | 'totalAmount'
  | 'deliveryDate'
  | 'recognitionStatus'

const SORT_COLUMNS: { key: PILineSortKey; label: string }[] = [
  { key: 'rowNo', label: '行号' },
  { key: 'sku', label: 'SKU' },
  { key: 'productCode', label: '产品编号' },
  { key: 'productName', label: '产品名称' },
  { key: 'quantity', label: '数量' },
  { key: 'unitPrice', label: '单价' },
  { key: 'totalAmount', label: '总金额' },
  { key: 'deliveryDate', label: '交期' },
  { key: 'recognitionStatus', label: '识别状态' },
]

const NUMERIC_SORT_KEYS = new Set<PILineSortKey>(['rowNo', 'quantity', 'unitPrice', 'totalAmount'])

const RECOG_ORDER: Record<PILine['recognitionStatus'], number> = {
  error: 0,
  warning: 1,
  ok: 2,
  manual: 3,
}

const RECOG_LABELS = { ok: '正常', warning: '待核对', error: '异常', manual: '已确认' }
const RECOG_COLORS = {
  ok: 'text-green-700 bg-green-50',
  warning: 'text-amber-700 bg-amber-50',
  error: 'text-red-700 bg-red-50',
  manual: 'text-blue-700 bg-blue-50',
}

const PI_PRICE_CONVERT_KEY = 'pi-workbench-flow-piPriceConvert'

type ViewLine = PILine & { piNo: string }

function piLabel(header: { piNo: string; fileName: string; id: string }): string {
  return header.piNo?.trim() || header.fileName || '未命名 PI'
}

function comparePILines(a: ViewLine, b: ViewLine, key: PILineSortKey, asc: boolean): number {
  if (key === 'piNo') {
    const cmp = a.piNo.localeCompare(b.piNo, 'zh-CN')
    if (cmp !== 0) return asc ? cmp : -cmp
    return asc ? a.rowNo - b.rowNo : b.rowNo - a.rowNo
  }
  if (key === 'recognitionStatus') {
    const an = RECOG_ORDER[a.recognitionStatus]
    const bn = RECOG_ORDER[b.recognitionStatus]
    return asc ? an - bn : bn - an
  }
  if (NUMERIC_SORT_KEYS.has(key)) {
    const an = Number(a[key] ?? 0)
    const bn = Number(b[key] ?? 0)
    return asc ? an - bn : bn - an
  }
  const as = String(a[key] ?? '')
  const bs = String(b[key] ?? '')
  return asc ? as.localeCompare(bs, 'zh-CN') : bs.localeCompare(as, 'zh-CN')
}

function piLineSearchFields(line: PILine): string[] {
  const raw = line.rawData
  const barcode =
    (typeof raw?.barcode === 'string' ? raw.barcode : '') ||
    (typeof raw?.条码 === 'string' ? raw.条码 : '')
  const artNo =
    (typeof raw?.artNo === 'string' ? raw.artNo : '') ||
    (typeof raw?.ArtNo === 'string' ? raw.ArtNo : '') ||
    (typeof raw?.货号 === 'string' ? raw.货号 : '')
  return [line.sku, line.productCode, line.productName, line.supplierProductNo, barcode, artNo]
}

function piLineMatchesSearch(line: PILine, q: string): boolean {
  return piLineSearchFields(line).some((value) => (value ?? '').toLowerCase().includes(q))
}

function matchesConfirmFilter(line: PILine, filter: ConfirmFilter): boolean {
  switch (filter) {
    case 'pending':
      return !line.userConfirmed
    case 'confirmed':
      return Boolean(line.userConfirmed)
    case 'warning':
      return line.recognitionStatus === 'warning' && !line.userConfirmed
    case 'error':
      return line.recognitionStatus === 'error'
    case 'all':
    default:
      return true
  }
}

function lineStatusLabel(line: PILine): string {
  if (line.userConfirmed) return '已确认'
  return RECOG_LABELS[line.recognitionStatus]
}

function lineStatusColor(line: PILine): string {
  if (line.userConfirmed) return RECOG_COLORS.manual
  return RECOG_COLORS[line.recognitionStatus]
}

export function PILinesTable({
  onImportExcel,
  onImportImage,
  embedded = false,
  hideImportActions = embedded,
  readOnly = false,
  initialPiFilter,
  initialSearch = '',
}: PILinesTableProps) {
  const { canEditSystemConfig } = useWorkbenchRole()
  const allowEdit = !readOnly
  const canDeleteLines = canEditSystemConfig
  const showActionsColumn = allowEdit || canDeleteLines
  const hideImports = hideImportActions || readOnly
  const {
    piHeader,
    piHeaders,
    piLines,
    allPiLines,
    piLineCounts,
    products,
    updatePILine,
    confirmPILine,
    confirmPILines,
    deletePILine,
    switchPI,
    piImages,
    exchangeRates,
    currencySettings,
    setProductPriceTolerancePercent,
  } = useWorkbench()

  const [editing, setEditing] = useState<PILine | null>(null)
  const [convertMode, setConvertMode] = useState(() => sessionStorage.getItem(PI_PRICE_CONVERT_KEY) === '1')
  const [toleranceInput, setToleranceInput] = useState(String(currencySettings.productPriceTolerancePercent))
  const [piFilter, setPiFilter] = useState<PiViewFilter>(initialPiFilter ?? 'current')
  const [search, setSearch] = useState(initialSearch)
  const [confirmFilter, setConfirmFilter] = useState<ConfirmFilter>('all')
  const [sortKey, setSortKey] = useState<PILineSortKey>('rowNo')
  const [sortAsc, setSortAsc] = useState(true)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    setToleranceInput(String(currencySettings.productPriceTolerancePercent))
  }, [currencySettings.productPriceTolerancePercent])

  useEffect(() => {
    if (initialPiFilter) setPiFilter(initialPiFilter)
  }, [initialPiFilter])

  useEffect(() => {
    setSearch(initialSearch)
  }, [initialSearch])

  const headerById = useMemo(() => new Map(piHeaders.map((h) => [h.id, h])), [piHeaders])

  const sortedPiHeaders = useMemo(
    () => [...piHeaders].sort((a, b) => piLabel(a).localeCompare(piLabel(b), 'zh-CN')),
    [piHeaders],
  )

  const sourceLines: ViewLine[] = useMemo(() => {
    let lines: PILine[]
    if (piFilter === 'all') lines = allPiLines
    else if (piFilter === 'current') lines = piLines
    else lines = allPiLines.filter((l) => l.piId === piFilter)

    return lines.map((line) => {
      const header = headerById.get(line.piId)
      return {
        ...line,
        piNo: header ? piLabel(header) : '—',
      }
    })
  }, [piFilter, piLines, allPiLines, headerById])

  const showPiColumn = piFilter === 'all'
  const viewingCurrentPi = piFilter === 'current' || piFilter === piHeader?.id
  const canPickPi = piHeaders.length > 1

  useEffect(() => {
    if (piFilter !== 'current' && piFilter !== 'all' && !piHeaders.some((h) => h.id === piFilter)) {
      setPiFilter('current')
    }
  }, [piFilter, piHeaders])

  useEffect(() => {
    setSelected(new Set())
  }, [piFilter])

  useEffect(() => {
    setSelected((prev) => {
      const ids = new Set(sourceLines.map((l) => l.id))
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [sourceLines])

  const toggleConvertMode = () => {
    setConvertMode((prev) => {
      const next = !prev
      sessionStorage.setItem(PI_PRICE_CONVERT_KEY, next ? '1' : '0')
      return next
    })
  }

  const matchedSkuCount = useMemo(
    () => sourceLines.filter((line) => findProductBySku(line.sku, products)).length,
    [sourceLines, products],
  )

  const pendingCount = useMemo(() => sourceLines.filter((l) => !l.userConfirmed).length, [sourceLines])
  const confirmedCount = useMemo(() => sourceLines.filter((l) => l.userConfirmed).length, [sourceLines])
  const viewTotalAmount = useMemo(() => sumPILineAmounts(sourceLines, exchangeRates), [sourceLines, exchangeRates])
  const viewCurrency = useMemo(() => {
    const header = piFilter === 'current' ? piHeader : piFilter !== 'all' ? headerById.get(piFilter) : null
    return header?.currency || piHeader?.currency || 'CNY'
  }, [piFilter, piHeader, headerById])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return sourceLines.filter((line) => {
      if (!matchesConfirmFilter(line, confirmFilter)) return false
      if (!q) return true
      return piLineMatchesSearch(line, q) || String((line as PILine & { piNo?: string }).piNo ?? '').toLowerCase().includes(q)
    })
  }, [sourceLines, search, confirmFilter])

  const sorted = useMemo(
    () => [...filtered].sort((a, b) => comparePILines(a, b, sortKey, sortAsc)),
    [filtered, sortKey, sortAsc],
  )

  const filteredIds = useMemo(() => sorted.map((l) => l.id), [sorted])
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => selected.has(id))
  const selectedConfirmable = useMemo(
    () => sorted.filter((l) => selected.has(l.id) && !l.userConfirmed && l.recognitionStatus !== 'error'),
    [sorted, selected],
  )

  const toggleSort = (key: PILineSortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else {
      setSortKey(key)
      setSortAsc(true)
    }
  }

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of filteredIds) next.delete(id)
        return next
      })
    } else {
      setSelected((prev) => new Set([...prev, ...filteredIds]))
    }
  }

  const confirmFiltered = () => {
    const ids = sorted.filter((l) => !l.userConfirmed && l.recognitionStatus !== 'error').map((l) => l.id)
    if (ids.length === 0) {
      window.alert('当前筛选结果中没有可确认的行')
      return
    }
    confirmPILines(ids)
  }

  const commitTolerance = () => {
    const v = Number(toleranceInput)
    if (!Number.isFinite(v) || v < 0) {
      setToleranceInput(String(currencySettings.productPriceTolerancePercent))
      return
    }
    void setProductPriceTolerancePercent(v)
  }

  const confirmDeleteLine = (line: ViewLine) => {
    const label = [line.sku, line.productCode, line.productName].filter(Boolean).join(' / ') || `行 ${line.rowNo}`
    if (!window.confirm(`确定从 PI 中删除该商品？\n${label}`)) return
    void deletePILine(line.id)
    setSelected((prev) => {
      const next = new Set(prev)
      next.delete(line.id)
      return next
    })
  }

  const deleteSelectedLines = () => {
    if (selected.size === 0) return
    const lines = sorted.filter((l) => selected.has(l.id))
    if (
      !window.confirm(
        `确定从 PI 中删除选中的 ${lines.length} 行商品？\n此操作不可撤销。`,
      )
    ) {
      return
    }
    void (async () => {
      for (const line of lines) {
        await deletePILine(line.id)
      }
      setSelected(new Set())
    })()
  }

  const previewTitle =
    piFilter === 'all'
      ? embedded
        ? '全部 PI'
        : 'PI 原始数据预览（全部 PI）'
      : piFilter !== 'current' && piFilter !== piHeader?.id
        ? embedded
          ? headerById.get(piFilter)?.piNo || '已选 PI'
          : `PI 原始数据预览（${headerById.get(piFilter)?.piNo || '已选 PI'}）`
        : embedded
          ? '当前 PI'
          : 'PI 原始数据预览'

  const toolbarActions = (
    <>
      <label className="flex items-center gap-1.5 text-xs text-slate-600">
        <span className="whitespace-nowrap">产品价对比容差</span>
        <input
          type="number"
          min={0}
          step={0.1}
          value={toleranceInput}
          onChange={(e) => setToleranceInput(e.target.value)}
          onBlur={commitTolerance}
          onKeyDown={(e) => e.key === 'Enter' && commitTolerance()}
          className="w-14 rounded border border-slate-300 px-1.5 py-1 text-xs"
        />
        <span>%</span>
      </label>
      <Btn
        variant={convertMode ? 'primary' : 'secondary'}
        onClick={toggleConvertMode}
        disabled={matchedSkuCount === 0}
      >
        {convertMode ? '收起换算' : '一键换算'}
      </Btn>
      {!hideImports && (
        <>
          <Btn variant="secondary" onClick={onImportExcel}>
            导入 Excel
          </Btn>
          <Btn variant="secondary" onClick={onImportImage}>
            导入图片
          </Btn>
        </>
      )}
    </>
  )

  const previewBody = (
    <>
        {sourceLines.length > 0 && products.length > 0 && (
          <p className="mb-2 text-xs text-slate-500">
            SKU 匹配产品明细时显示参考单价；同币种自动对比价差，跨币种请点「一键换算」。
            超出 ±{currencySettings.productPriceTolerancePercent}% 时高亮。
            {matchedSkuCount > 0 ? ` 当前 ${matchedSkuCount} 行已匹配。` : ' 当前无 SKU 精确匹配。'}
            {convertMode && matchedSkuCount > 0 && ' 已开启换算对比。'}
          </p>
        )}

        {piFilter === 'all' && piHeaders.length > 1 && (
          <p className="mb-2 text-sm text-indigo-700">
            当前查看<strong>全部 {piHeaders.length} 个 PI</strong>的明细，共 {allPiLines.length} 行。
          </p>
        )}

        {sourceLines.length > 0 && (
          <div className="mb-3 flex flex-wrap items-end gap-2">
            {canPickPi && (
              <label className="text-sm">
                <span className="mb-1 block text-xs text-slate-500">筛选 PI</span>
                <select
                  value={piFilter}
                  onChange={(e) => setPiFilter(e.target.value as PiViewFilter)}
                  className="min-w-[160px] rounded border border-slate-300 px-2 py-1.5 text-sm"
                >
                  <option value="current">
                    当前 PI{piHeader?.piNo ? `（${piHeader.piNo}）` : ''}
                  </option>
                  <option value="all">全部 PI（{piHeaders.length} 个）</option>
                  {sortedPiHeaders
                    .filter((h) => h.id !== piHeader?.id)
                    .map((h) => (
                    <option key={h.id} value={h.id}>
                      {piLabel(h)}
                      {(piLineCounts[h.id] ?? 0) > 0 ? ` · ${piLineCounts[h.id]} 行` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!viewingCurrentPi && piFilter !== 'all' && (
              <div className="pb-0.5">
                <Btn variant="secondary" onClick={() => void switchPI(piFilter)}>
                  切换为当前 PI
                </Btn>
              </div>
            )}
            <label className="min-w-[160px] flex-1 text-sm">
              <span className="mb-1 block text-xs text-slate-500">搜索</span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="SKU / 产品编号 / 名称..."
                className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-slate-500">筛选</span>
              <select
                value={confirmFilter}
                onChange={(e) => setConfirmFilter(e.target.value as ConfirmFilter)}
                className="rounded border border-slate-300 px-2 py-1.5 text-sm"
              >
                <option value="all">全部</option>
                <option value="pending">待确认 ({pendingCount})</option>
                <option value="confirmed">已确认 ({confirmedCount})</option>
                <option value="warning">待核对</option>
                <option value="error">异常</option>
              </select>
            </label>
            {allowEdit ? (
            <div className="flex flex-wrap gap-1.5 pb-0.5">
              <Btn
                variant="secondary"
                disabled={selectedConfirmable.length === 0}
                onClick={() => confirmPILines(selectedConfirmable.map((l) => l.id))}
              >
                <span className="inline-flex items-center gap-1">
                  <Check size={14} />
                  确认选中 ({selectedConfirmable.length})
                </span>
              </Btn>
              <Btn variant="secondary" disabled={filtered.length === 0} onClick={confirmFiltered}>
                <span className="inline-flex items-center gap-1">
                  <CheckCheck size={14} />
                  确认当前筛选
                </span>
              </Btn>
            </div>
            ) : null}
            {canDeleteLines ? (
              <div className="pb-0.5">
                <Btn variant="danger" disabled={selected.size === 0} onClick={deleteSelectedLines}>
                  <span className="inline-flex items-center gap-1">
                    <Trash2 size={14} />
                    删除选中 ({selected.size})
                  </span>
                </Btn>
              </div>
            ) : null}
          </div>
        )}

        {piImages.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {piImages.map((url, i) => (
              <img key={i} src={url} alt="" className="h-16 rounded border object-contain" />
            ))}
          </div>
        )}

        <ScrollableTable maxHeightClass="max-h-[65vh]">
          <table className="min-w-full text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
              <tr>
                <th className="border-b px-2 py-2 font-medium">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    disabled={filtered.length === 0}
                    title="全选当前筛选结果"
                  />
                </th>
                <th
                  className="cursor-pointer whitespace-nowrap border-b px-2 py-2 font-medium hover:bg-slate-100"
                  onClick={() => toggleSort('rowNo')}
                >
                  行号
                  {sortKey === 'rowNo' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </th>
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">图片</th>
                {showPiColumn && (
                  <th
                    className="cursor-pointer whitespace-nowrap border-b px-2 py-2 font-medium hover:bg-slate-100"
                    onClick={() => toggleSort('piNo')}
                  >
                    PI 编号
                    {sortKey === 'piNo' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                  </th>
                )}
                {SORT_COLUMNS.filter((c) => c.key !== 'rowNo' && c.key !== 'recognitionStatus').map(({ key, label }) => (
                  <th
                    key={key}
                    className="cursor-pointer whitespace-nowrap border-b px-2 py-2 font-medium hover:bg-slate-100"
                    onClick={() => toggleSort(key)}
                  >
                    {label}
                    {sortKey === key ? (sortAsc ? ' ↑' : ' ↓') : ''}
                  </th>
                ))}
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">供应商编号</th>
                <th
                  className="cursor-pointer whitespace-nowrap border-b px-2 py-2 font-medium hover:bg-slate-100"
                  onClick={() => toggleSort('recognitionStatus')}
                >
                  识别状态
                  {sortKey === 'recognitionStatus' ? (sortAsc ? ' ↑' : ' ↓') : ''}
                </th>
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">币种</th>
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">箱规</th>
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">确认状态</th>
                <th className="whitespace-nowrap border-b px-2 py-2 font-medium">备注</th>
                {showActionsColumn ? (
                  <th className="sticky right-0 z-20 whitespace-nowrap border-b border-l border-slate-200 bg-slate-50 px-2 py-2 font-medium shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.08)]">
                    操作
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {sourceLines.length === 0 ? (
                <tr>
                  <td colSpan={showPiColumn ? (showActionsColumn ? 18 : 17) : showActionsColumn ? 17 : 16} className="py-8 text-center text-slate-400">
                    {allPiLines.length === 0 ? '暂无 PI 明细，请导入 Excel 或图片' : '当前 PI 筛选无明细行'}
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td colSpan={showPiColumn ? (showActionsColumn ? 18 : 17) : showActionsColumn ? 17 : 16} className="py-8 text-center text-slate-400">
                    无匹配结果，请调整搜索或筛选条件
                  </td>
                </tr>
              ) : (
                sorted.map((line) => {
                  const canConfirm = !line.userConfirmed && line.recognitionStatus !== 'error'
                  return (
                    <tr
                      key={line.id}
                      className={`border-b ${
                        !line.userConfirmed && (line.recognitionStatus === 'error' || line.recognitionStatus === 'warning')
                          ? 'bg-red-50/50'
                          : line.userConfirmed
                            ? 'bg-blue-50/30'
                            : ''
                      }`}
                    >
                      <td className="px-2 py-1.5">
                        <input
                          type="checkbox"
                          checked={selected.has(line.id)}
                          onChange={() => toggleSelect(line.id)}
                        />
                      </td>
                      <td className="px-2 py-1.5 tabular-nums">{line.rowNo}</td>
                      <td className="px-2 py-1.5">
                        <ImagePreview
                          src={resolvePILineImage(line, products)}
                          alt={line.productName || line.productCode || line.sku}
                        />
                      </td>
                      {showPiColumn && (
                        <td className="px-2 py-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPiFilter(line.piId)
                              if (line.piId !== piHeader?.id) void switchPI(line.piId)
                            }}
                            className="font-medium text-indigo-600 hover:underline"
                          >
                            {line.piNo}
                          </button>
                        </td>
                      )}
                      <td className="px-2 py-1.5">{line.sku || '—'}</td>
                      <td className="px-2 py-1.5">{line.productCode || '—'}</td>
                      <td className="max-w-[120px] truncate px-2 py-1.5" title={line.productName}>
                        {line.productName}
                      </td>
                      <td className="px-2 py-1.5 tabular-nums">{line.quantity}</td>
                      <td className="px-2 py-1.5">
                        <PIUnitPriceCell line={line} convertMode={convertMode} />
                      </td>
                      <td className="px-2 py-1.5 tabular-nums">{formatDecimal(piLineAmount(line))}</td>
                      <td className="px-2 py-1.5">{line.deliveryDate || '—'}</td>
                      <td className="px-2 py-1.5">{line.supplierProductNo || '—'}</td>
                      <td className="px-2 py-1.5">
                        <span className={`rounded px-1.5 py-0.5 ${lineStatusColor(line)}`}>
                          {lineStatusLabel(line)}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">{line.currency}</td>
                      <td className="px-2 py-1.5">{line.packingInfo || '—'}</td>
                      <td className="px-2 py-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            line.userConfirmed ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {line.userConfirmed ? '已确认' : '待确认'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">
                        {allowEdit ? (
                        <input
                          type="text"
                          key={`${line.id}-${line.remark ?? ''}`}
                          defaultValue={line.remark ?? ''}
                          placeholder="填写备注"
                          title={line.remark || '点击填写备注'}
                          className="w-full min-w-[72px] max-w-[140px] rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-slate-200 focus:border-indigo-300 focus:bg-white focus:outline-none"
                          onBlur={(e) => {
                            const next = e.target.value.trim()
                            if (next !== (line.remark ?? '').trim()) {
                              updatePILine(line.id, { remark: next })
                            }
                          }}
                        />
                        ) : (
                          <span className="text-xs text-slate-600">{line.remark || '—'}</span>
                        )}
                      </td>
                      {showActionsColumn ? (
                      <td className="sticky right-0 z-10 border-l border-slate-100 bg-white px-2 py-1.5 shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.06)]">
                        <div className="flex gap-1">
                          {allowEdit && canConfirm && (
                            <button
                              type="button"
                              title="确认"
                              onClick={() => confirmPILine(line.id)}
                              className="rounded p-1 text-emerald-600 hover:bg-emerald-50"
                            >
                              <Check size={14} />
                            </button>
                          )}
                          {allowEdit ? (
                            <>
                              <button
                                type="button"
                                title="编辑"
                                onClick={() => setEditing(line)}
                                className="rounded p-1 hover:bg-slate-100"
                              >
                                <Edit2 size={14} />
                              </button>
                              <label title="上传图片" className="cursor-pointer rounded p-1 hover:bg-slate-100">
                                <ImageIcon size={14} />
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0]
                                    if (!f) return
                                    void (async () => {
                                      const dataUrl = await new Promise<string>((resolve, reject) => {
                                        const reader = new FileReader()
                                        reader.onload = () => resolve(String(reader.result || ''))
                                        reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'))
                                        reader.readAsDataURL(f)
                                      })
                                      const imageRef = normalizeSharedImageRef(
                                        await persistProductImage(line.sku, line.productCode, dataUrl),
                                      )
                                      await updatePILine(line.id, { productImage: imageRef })
                                    })()
                                  }}
                                />
                              </label>
                            </>
                          ) : null}
                          {canDeleteLines ? (
                            <button
                              type="button"
                              title="删除商品"
                              onClick={() => confirmDeleteLine(line)}
                              className="rounded p-1 text-red-600 hover:bg-red-50"
                            >
                              <Trash2 size={14} />
                            </button>
                          ) : null}
                        </div>
                      </td>
                      ) : null}
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </ScrollableTable>

        <p className="mt-2 text-xs text-slate-500">
          共 {sorted.length} 行
          {sorted.length !== sourceLines.length ? ` / 本视图 ${sourceLines.length} 行` : ''}
          {piFilter === 'all' && sorted.length !== allPiLines.length ? ` / 全部 ${allPiLines.length} 行` : ''}
          {piFilter === 'current' && piHeaders.length > 1 ? ` / 全部 PI ${allPiLines.length} 行` : ''}
          {viewTotalAmount > 0 ? ` · 总金额 ${formatMoney(viewTotalAmount, viewCurrency)}` : ''}
          {pendingCount > 0 ? ` · 待确认 ${pendingCount} 行` : ''}
          {confirmedCount > 0 ? ` · 已确认 ${confirmedCount} 行` : ''}
          · 点击表头可排序
        </p>
    </>
  )

  return (
    <>
      {embedded ? (
        <div className="px-2 py-2">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
            <h4 className="text-sm font-semibold text-slate-700">{previewTitle}</h4>
            <div className="flex flex-wrap items-center gap-1.5">{toolbarActions}</div>
          </div>
          {previewBody}
        </div>
      ) : (
        <SectionCard title={previewTitle} actions={toolbarActions}>
          {previewBody}
        </SectionCard>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title="编辑 PI 行">
        {editing && (
          <EditLineForm
            line={editing}
            onSave={(patch) => {
              updatePILine(editing.id, patch)
              setEditing(null)
            }}
          />
        )}
      </Modal>
    </>
  )
}

const EDIT_FIELD_LABELS: Partial<Record<keyof PILine, string>> = {
  remark: '备注',
  packingInfo: '箱规',
  deliveryDate: '交期',
}

function EditLineForm({ line, onSave }: { line: PILine; onSave: (p: Partial<PILine>) => void }) {
  const [form, setForm] = useState(line)
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {(
        [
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
      ).map((field) => (
        <label key={field} className="flex flex-col gap-1 text-sm">
          <span>{EDIT_FIELD_LABELS[field] ?? field}</span>
          <input
            value={String(form[field] ?? '')}
            onChange={(e) =>
              setForm((f) => ({
                ...f,
                [field]: ['quantity', 'unitPrice', 'totalAmount'].includes(field)
                  ? Number(e.target.value)
                  : e.target.value,
              }))
            }
            className="rounded border px-2 py-1.5"
          />
        </label>
      ))}
      <div className="sm:col-span-2">
        <Btn onClick={() => onSave(form)}>保存</Btn>
      </div>
    </div>
  )
}
