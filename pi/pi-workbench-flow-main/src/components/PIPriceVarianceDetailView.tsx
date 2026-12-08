import { ChevronDown, ChevronRight, Download } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatDecimal } from '../lib/amountTotals'
import { exportPiPriceVarianceExcel, exportSingleProductVarianceExcel } from '../lib/exportPiPriceVariance'
import {
  filterVarianceList,
  formatPriceDiff,
  formatPriceDiffArrow,
  formatRowDiffLabel,
  type ProductPriceVariance,
  type VarianceFilterKind,
  varianceProductLabel,
} from '../lib/piPriceVariance'
import { ScrollableTable } from './ScrollableTable'

interface PIPriceVarianceDetailViewProps {
  varianceList: ProductPriceVariance[]
  initialKeyword?: string
  initialPiId?: string
  initialPiNo?: string
}

const FILTER_OPTIONS: { value: VarianceFilterKind; label: string }[] = [
  { value: 'all', label: '全部差异' },
  { value: 'higher', label: '只看涨价' },
  { value: 'lower', label: '只看降价' },
  { value: 'over1', label: '差异超过 1%' },
  { value: 'over5', label: '差异超过 5%' },
  { value: 'samePiMultiPrice', label: '同 PI 内多价格' },
]

const PRODUCT_COL_MIN = 260
const PRODUCT_COL_MAX = 700
const DEFAULT_PRODUCT_COL_WIDTH = 420

const SUMMARY_FIXED_WIDTH = 90 + 90 + 90 + 110 + 150 + 110 + 120 // 760
const EXPAND_COL_WIDTH = 32

const DETAIL_GRID_COLS = '100px 110px minmax(220px, 1fr) 90px 90px 110px 140px'

function buildSummaryGridTemplate(productColWidth: number): string {
  return `${EXPAND_COL_WIDTH}px ${productColWidth}px 90px 90px 90px 110px 150px 110px 120px`
}

function useColumnResize(initial: number, min: number, max: number) {
  const [width, setWidth] = useState(initial)

  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const startX = e.clientX
      const startWidth = width

      const onMove = (ev: MouseEvent) => {
        setWidth(Math.min(max, Math.max(min, startWidth + ev.clientX - startX)))
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }

      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [width, min, max],
  )

  return { width, startResize, setWidth }
}

function productDisplayMeta(variance: ProductPriceVariance): {
  code: string
  name: string
  fullTitle: string
  line: string
} {
  const code = variance.productCode || variance.sku || variance.artNo || varianceProductLabel(variance)
  const name = variance.productName?.trim() || ''
  const fullTitle = name ? `${code} | ${name}` : code
  return { code, name, fullTitle, line: fullTitle }
}

function ProductInfoCell({ variance }: { variance: ProductPriceVariance }) {
  const { fullTitle, line } = productDisplayMeta(variance)

  return (
    <div className="min-w-0 overflow-hidden pr-2">
      <div className="truncate text-sm font-medium text-slate-800" title={fullTitle}>
        {line}
      </div>
    </div>
  )
}

function DiffCell({ row, basePrice }: { row: ProductPriceVariance['rows'][number]; basePrice: number }) {
  const label = formatRowDiffLabel(row)
  const comparePrice = row.samePiMultiPrice ? row.unitPrices[0] : row.unitPrice

  if (row.samePiMultiPrice) {
    return <span className="truncate text-amber-700" title={label}>{label}</span>
  }
  if (row.priceStatus === 'base' || row.priceStatus === 'same') {
    return <span className="truncate text-slate-500" title={label}>{label}</span>
  }
  if (row.priceStatus === 'higher') {
    const arrow = formatPriceDiffArrow(comparePrice, basePrice)
    const text = arrow ? `${label} ${arrow}` : label
    return (
      <span className="truncate text-rose-600" title={text}>
        {label}
        {arrow ? <span className="ml-1 text-xs">{arrow}</span> : null}
      </span>
    )
  }
  const arrow = formatPriceDiffArrow(comparePrice, basePrice)
  const text = arrow ? `${label} ${arrow}` : label
  return (
    <span className="truncate text-orange-600" title={text}>
      {label}
      {arrow ? <span className="ml-1 text-xs">{arrow}</span> : null}
    </span>
  )
}

function ProductVarianceCard({
  variance,
  gridTemplate,
}: {
  variance: ProductPriceVariance
  gridTemplate: string
}) {
  const [expanded, setExpanded] = useState(false)
  const maxDiffLabel = variance.hasVariance
    ? formatPriceDiff(variance.maxPrice, variance.basePrice)
    : '同基准'

  return (
    <div className="border-b border-slate-100 bg-white last:border-b-0">
      <div
        className="grid items-center gap-x-2 px-2 py-2 text-sm hover:bg-slate-50/80"
        style={{ gridTemplateColumns: gridTemplate }}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-indigo-600"
          aria-label={expanded ? '收起' : '展开'}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>

        <ProductInfoCell variance={variance} />

        <div className="tabular-nums text-slate-600">{variance.piCount}</div>
        <div className="tabular-nums text-slate-700">{formatDecimal(variance.minPrice)}</div>
        <div className="tabular-nums text-slate-700">{formatDecimal(variance.maxPrice)}</div>
        <div className="tabular-nums text-slate-700">{formatDecimal(variance.basePrice)}</div>
        <div
          className={`truncate tabular-nums ${variance.hasVariance ? 'font-medium text-rose-600' : 'text-slate-500'}`}
          title={maxDiffLabel}
        >
          {maxDiffLabel}
        </div>
        <div className="tabular-nums text-slate-700">{formatDecimal(variance.totalQuantity, 0)}</div>

        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
          >
            {expanded ? '收起' : '展开'}
          </button>
          <button
            type="button"
            onClick={() => exportSingleProductVarianceExcel(variance)}
            className="inline-flex items-center gap-0.5 rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
          >
            <Download size={11} />
            导出
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="border-t border-slate-100 bg-slate-50/50 px-2 py-2">
          <div className="overflow-x-auto">
            <div className="min-w-[860px]">
              <div
                className="grid gap-x-2 border-b border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-500"
                style={{ gridTemplateColumns: DETAIL_GRID_COLS }}
              >
                <div>PI 号</div>
                <div>PI 日期</div>
                <div>供应商</div>
                <div className="text-right">数量</div>
                <div className="text-right">单价</div>
                <div className="text-right">金额</div>
                <div>差异</div>
              </div>
              {variance.rows.map((row) => {
                const priceClass = row.samePiMultiPrice
                  ? 'text-amber-700'
                  : row.priceStatus === 'higher'
                    ? 'text-rose-600'
                    : row.priceStatus === 'lower'
                      ? 'text-orange-600'
                      : 'text-slate-800'
                const supplier = row.supplierName || '—'

                return (
                  <div
                    key={row.piId}
                    className="grid gap-x-2 border-b border-slate-100 px-2 py-1.5 text-sm last:border-b-0"
                    style={{ gridTemplateColumns: DETAIL_GRID_COLS }}
                  >
                    <div className="truncate font-medium text-slate-800" title={row.piNo}>
                      {row.piNo}
                    </div>
                    <div className="truncate tabular-nums text-slate-600" title={row.piDate || '—'}>
                      {row.piDate || '—'}
                    </div>
                    <div className="min-w-0 truncate text-slate-600" title={supplier}>
                      {supplier}
                    </div>
                    <div className="text-right tabular-nums">{formatDecimal(row.quantity, 0)}</div>
                    <div className={`text-right tabular-nums font-medium ${priceClass}`}>{row.priceDisplay}</div>
                    <div className="text-right tabular-nums">{formatDecimal(row.amount)}</div>
                    <div className="min-w-0 overflow-hidden">
                      <DiffCell row={row} basePrice={variance.basePrice} />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function PIPriceVarianceDetailView({
  varianceList,
  initialKeyword = '',
  initialPiId,
  initialPiNo,
}: PIPriceVarianceDetailViewProps) {
  const [search, setSearch] = useState(initialKeyword)
  const [filter, setFilter] = useState<VarianceFilterKind>('all')
  const [piFilterId, setPiFilterId] = useState(initialPiId ?? '')
  const [piFilterNo, setPiFilterNo] = useState(initialPiNo ?? '')
  const { width: productColWidth, startResize } = useColumnResize(
    DEFAULT_PRODUCT_COL_WIDTH,
    PRODUCT_COL_MIN,
    PRODUCT_COL_MAX,
  )

  useEffect(() => {
    if (initialKeyword) setSearch(initialKeyword)
  }, [initialKeyword])

  useEffect(() => {
    setPiFilterId(initialPiId ?? '')
    setPiFilterNo(initialPiNo ?? '')
  }, [initialPiId, initialPiNo])

  const filtered = useMemo(
    () =>
      filterVarianceList(varianceList, {
        keyword: search,
        piId: piFilterId || undefined,
        piNo: piFilterNo || undefined,
        filter,
      }),
    [varianceList, search, piFilterId, piFilterNo, filter],
  )

  const gridTemplate = useMemo(() => buildSummaryGridTemplate(productColWidth), [productColWidth])
  const tableMinWidth = EXPAND_COL_WIDTH + productColWidth + SUMMARY_FIXED_WIDTH
  const piFilterLabel = piFilterNo || (piFilterId ? `PI ${piFilterId}` : '')

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          placeholder="搜索 SKU / 产品编号 / 产品名称 / PI 号 / 供应商..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-[200px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as VarianceFilterKind)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
        >
          {FILTER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => exportPiPriceVarianceExcel(filtered)}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <Download size={14} />
          导出价格差异 Excel
        </button>
      </div>

      {piFilterLabel ? (
        <div className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-800">
          <span>
            已筛选 PI：<strong>{piFilterLabel}</strong>（{filtered.length} 个异常产品）
          </span>
          <button
            type="button"
            onClick={() => {
              setPiFilterId('')
              setPiFilterNo('')
            }}
            className="text-indigo-600 hover:underline"
          >
            清除 PI 筛选
          </button>
        </div>
      ) : (
        <p className="text-sm text-slate-600">
          共 {filtered.length} 个产品存在价格差异或同 PI 多价格 · 按产品聚合，展开查看各 PI 明细
        </p>
      )}

      {filtered.length === 0 ? (
        <p className="py-12 text-center text-slate-400">无匹配的价格差异产品</p>
      ) : (
        <ScrollableTable maxHeightClass="max-h-[58vh]">
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <div style={{ minWidth: tableMinWidth }}>
              <div
                className="sticky top-0 z-10 grid items-center gap-x-2 border-b border-slate-200 bg-slate-50 px-2 py-2 text-xs font-medium text-slate-600 shadow-sm"
                style={{ gridTemplateColumns: gridTemplate }}
              >
                <div />
                <div className="relative flex min-w-0 items-center pr-3">
                  <span className="truncate">产品</span>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调整产品列宽"
                    className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize rounded hover:bg-indigo-400 active:bg-indigo-500"
                    onMouseDown={startResize}
                  />
                </div>
                <div>涉及 PI</div>
                <div>最低价</div>
                <div>最高价</div>
                <div>基准价</div>
                <div>最大差异</div>
                <div>总数量</div>
                <div>操作</div>
              </div>

              {filtered.map((variance) => (
                <ProductVarianceCard key={variance.productKey} variance={variance} gridTemplate={gridTemplate} />
              ))}
            </div>
          </div>
        </ScrollableTable>
      )}
    </div>
  )
}
