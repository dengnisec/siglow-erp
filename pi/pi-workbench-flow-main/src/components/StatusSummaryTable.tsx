import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Circle, Minus, Ship, X } from 'lucide-react'
import { useWorkbench } from '../store/WorkbenchContext'
import {
  applyFulfillmentFilter,
  activeShippedQtyOf,
  batchEtaAlertLevel,
  batchHasArrived,
  batchNeedsEtaAttention,
  coveredShippedQtyOf,
  computeFulfillmentOverview,
  ETA_ALERT_LABELS,
  etaNeedsAttention,
  pendingShipmentBatches,
  unconfirmedShipmentBatches,
  formatShipmentBatch,
  fulfillmentRatio,
  FULFILLMENT_FILTER_LABELS,
  piMeetsDemand,
  resolveRowEtaAlert,
  resolveRowDisplayEtaDate,
  shipmentTargetQty,
  shipShortQty,
  warehouseArrivalDateForBatch,
  rowHasDemand,
  rowHasPi,
  rowHasActiveShipment,
  type FulfillmentFilter,
} from '../lib/fulfillmentTracking'
import { countEffectivePiHeaders } from '../lib/piImport'
import { computeExceptionStats, EXCEPTION_TAG_FILTERS } from '../lib/statusCalculation'
import {
  DEMAND_REMAINING_QTY_HINT,
  DEMAND_REMAINING_QTY_LABEL,
  FINAL_STATUS_LABELS,
} from '../lib/labels'
import { SectionCard, Btn } from './DataCard'
import { FilterBar, applyFilters, defaultFilters, type FilterState } from './FilterBar'
import { ImagePreview } from './ImagePreview'
import { ScrollableTable } from './ScrollableTable'
import { StatusScopeToggle } from './StatusScopeToggle'
import type { PIHeader, ShipmentBreakdownItem, StatusSummaryRow } from '../types'

interface StatusSummaryTableProps {
  exceptionTagFilter: string | null
  onExceptionTagFilter: (tag: string | null) => void
}

const PAGE_SIZE = 50

const SkuDetailModal = lazy(() =>
  import('./SkuDetailModal').then((m) => ({ default: m.SkuDetailModal })),
)

function PipelineStep({
  label,
  state,
}: {
  label: string
  state: 'yes' | 'no' | 'na'
}) {
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        className={`flex h-8 w-8 items-center justify-center rounded-full ${
          state === 'yes'
            ? 'bg-emerald-100 text-emerald-700 ring-1 ring-emerald-300'
            : state === 'no'
              ? 'bg-red-50 text-red-500 ring-1 ring-red-200'
              : 'bg-slate-100 text-slate-400 ring-1 ring-slate-200'
        }`}
      >
        {state === 'yes' ? (
          <Check size={14} />
        ) : state === 'no' ? (
          <X size={14} />
        ) : (
          <Minus size={12} />
        )}
      </div>
      <span className="text-xs font-medium text-slate-600">{label}</span>
    </div>
  )
}

function QtyBar({
  label,
  value,
  target,
  tone,
  title,
}: {
  label: string
  value: number
  target?: number
  tone: string
  title?: string
}) {
  const pct = fulfillmentRatio(value, target)
  const width = pct != null ? Math.min(100, pct) : value > 0 ? 100 : 0
  return (
    <div className="space-y-1" title={title}>
      <div className="flex justify-between text-sm text-slate-600">
        <span>{label}</span>
        <span className="tabular-nums">
          {value}
          {target != null ? ` / ${target}` : ''}
          {pct != null ? ` (${pct}%)` : ''}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full transition-all ${tone}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  )
}

function BatchEtaLine({ batch }: { batch: ShipmentBreakdownItem }) {
  const level = batchEtaAlertLevel(batch)
  const displayDate = batch.expectedArrivalDate?.trim()?.slice(0, 10)
  const arrivedDate = warehouseArrivalDateForBatch(batch)

  if (level === 'arrived') {
    return (
      <div className="space-y-0.5">
        <div className="text-xs font-medium text-slate-500">{batch.containerNo}</div>
        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800">
          {ETA_ALERT_LABELS.arrived}
        </span>
        {arrivedDate && <div className="text-sm tabular-nums text-slate-600">{arrivedDate}</div>}
      </div>
    )
  }

  if (level === 'none') {
    return (
      <div className="space-y-0.5">
        <div className="text-xs font-medium text-slate-500">{batch.containerNo}</div>
        {displayDate ? (
          <div className="text-sm tabular-nums text-slate-700">{displayDate}</div>
        ) : (
          <div className="text-sm text-slate-400">—</div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-0.5">
      <div className="text-xs font-medium text-slate-500">{batch.containerNo}</div>
      <span
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${
          level === 'overdue' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'
        }`}
      >
        <AlertTriangle size={10} />
        {ETA_ALERT_LABELS[level]}
      </span>
      {displayDate ? (
        <div className="text-sm tabular-nums text-slate-600">{displayDate}</div>
      ) : level === 'in_transit' ? (
        <div className="text-sm text-slate-500">未填预计到仓</div>
      ) : null}
    </div>
  )
}

function EtaBadge({ row }: { row: StatusSummaryRow }) {
  const visibleBatches = pendingShipmentBatches(row)

  if (visibleBatches.length > 1) {
    return (
      <ul className="space-y-2">
        {visibleBatches.map((item) => (
          <li key={`${item.containerNo}-${item.shipmentDate}-${item.invoiceNo}-eta`}>
            <BatchEtaLine batch={item} />
          </li>
        ))}
      </ul>
    )
  }

  const batch = visibleBatches[0]
  if (batch) {
    return <BatchEtaLine batch={batch} />
  }

  const level = resolveRowEtaAlert(row)
  if (level === 'arrived') {
    return <span className="text-slate-400">—</span>
  }

  const displayDate = resolveRowDisplayEtaDate(row)

  if (level === 'none') {
    return displayDate ? (
      <span className="text-slate-700">{displayDate}</span>
    ) : (
      <span className="text-slate-400">—</span>
    )
  }

  return (
    <div className="space-y-0.5">
      <span
        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-sm font-medium ${
          level === 'overdue' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'
        }`}
      >
        <AlertTriangle size={11} />
        {ETA_ALERT_LABELS[level]}
      </span>
      {displayDate ? (
        <div className="text-sm tabular-nums text-slate-600">{displayDate}</div>
      ) : level === 'in_transit' ? (
        <div className="text-sm text-slate-500">未填预计到仓</div>
      ) : null}
    </div>
  )
}

function ShipmentBatches({ row }: { row: StatusSummaryRow }) {
  const breakdown = pendingShipmentBatches(row)
  const unconfirmed = unconfirmedShipmentBatches(row)
  const confirmedAll = row.shipmentBreakdown?.filter((b) => !b.needsConfirmation) ?? []

  if (!breakdown.length) {
    if (confirmedAll.length > 0 && confirmedAll.every(batchHasArrived)) {
      return <span className="text-sm text-slate-400">均已到仓</span>
    }
    if (unconfirmed.length > 0) {
      return (
        <div className="space-y-1 text-sm text-amber-800">
          <div className="font-medium">需确认海运</div>
          <ul className="space-y-1">
            {unconfirmed.map((item) => (
              <li key={`unconfirmed-${item.containerNo}-${item.invoiceNo}`}>
                {item.containerNo} · {item.quantity} · 需确认
              </li>
            ))}
          </ul>
        </div>
      )
    }
    return rowHasActiveShipment(row) ? (
      <span className="text-slate-600">{activeShippedQtyOf(row)}</span>
    ) : (
      <span className="text-slate-400">未出运</span>
    )
  }

  return (
    <div className="space-y-1">
      <div className="font-medium tabular-nums text-slate-800">
        在途 {activeShippedQtyOf(row)}
        {breakdown.length > 1 && (
          <span className="ml-1 text-sm font-normal text-slate-500">({breakdown.length} 柜)</span>
        )}
      </div>
      <ul className="space-y-1">
        {breakdown.map((item) => {
          const needsAttention = batchNeedsEtaAttention(item)
          return (
            <li
              key={`${item.containerNo}-${item.shipmentDate}-${item.invoiceNo}`}
              className={`flex items-start gap-1.5 rounded-md text-sm leading-snug text-slate-600 ${
                needsAttention ? 'bg-amber-50/80 px-2 py-1 ring-1 ring-amber-100' : ''
              }`}
              title={formatShipmentBatch(item)}
            >
              <Ship size={10} className="mt-0.5 shrink-0 text-indigo-500" />
              <span>
                <strong className="text-slate-700">{item.containerNo}</strong>
                {' · '}
                {item.quantity}
                {item.shipmentDate ? ` · ${item.shipmentDate.slice(0, 10)}` : ''}
                {item.invoiceNo ? ` · ${item.invoiceNo}` : ''}
              </span>
            </li>
          )
        })}
      </ul>
      {unconfirmed.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-amber-100 pt-2 text-sm text-amber-800">
          {unconfirmed.map((item) => (
            <li key={`weak-${item.containerNo}-${item.invoiceNo}`}>
              {item.containerNo} · {item.quantity} · <span className="font-medium">需确认</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FulfillmentStatus({ row }: { row: StatusSummaryRow }) {
  const hasDemand = rowHasDemand(row)
  const hasPi = rowHasPi(row)
  const hasShip = rowHasActiveShipment(row)
  const piOk = piMeetsDemand(row)
  const shipTarget = shipmentTargetQty(row)
  const shipCovered = coveredShippedQtyOf(row)
  const shipGap = shipShortQty(row)
  const shipShort = hasPi && shipGap > 0
  const shipOk = !shipShort && hasPi && shipTarget > 0 && shipCovered >= shipTarget

  return (
    <div className="space-y-1.5 text-sm">
      {piOk === true && (
        <span className="inline-flex items-center gap-0.5 text-emerald-700">
          <Check size={12} /> PI 满足{DEMAND_REMAINING_QTY_LABEL}
        </span>
      )}
      {piOk === false && (
        <span className="inline-flex items-center gap-0.5 text-red-600">
          <Circle size={10} /> {DEMAND_REMAINING_QTY_LABEL}缺 PI {row.requiredQty! - row.piTotalQty}
        </span>
      )}
      {shipOk && (
        <span className="inline-flex items-center gap-0.5 text-sky-700">
          <Check size={12} /> 船运满足 PI
        </span>
      )}
      {shipShort && shipCovered === 0 && hasPi && (
        <span className="inline-flex items-center gap-0.5 text-red-600">
          <Circle size={10} /> 有 PI 未出运
        </span>
      )}
      {shipShort && shipCovered > 0 && (
        <span className="inline-flex items-center gap-0.5 text-red-600">
          <Circle size={10} /> 船运缺 {shipGap}
        </span>
      )}
      {!hasDemand && !hasPi && !hasShip && <span className="text-slate-400">—</span>}
    </div>
  )
}

export function StatusSummaryTable({ exceptionTagFilter, onExceptionTagFilter }: StatusSummaryTableProps) {
  const {
    statusRows,
    statusScope,
    setStatusScope,
    setStatusSummaryActive,
    piHeader,
    piHeaders,
    piLineCounts,
  } = useWorkbench()

  useEffect(() => {
    setStatusSummaryActive(true)
    return () => setStatusSummaryActive(false)
  }, [setStatusSummaryActive])
  const showPiColumn = statusScope === 'all'
  const [filters, setFilters] = useState<FilterState>(defaultFilters)
  const [fulfillmentFilter, setFulfillmentFilter] = useState<FulfillmentFilter>('all')
  const [skuDetailRow, setSkuDetailRow] = useState<StatusSummaryRow | null>(null)
  const [page, setPage] = useState(0)

  const deferredStatusRows = useDeferredValue(statusRows)
  const overview = useMemo(() => computeFulfillmentOverview(statusRows), [statusRows])
  const exceptionStats = useMemo(() => computeExceptionStats(deferredStatusRows), [deferredStatusRows])

  const filtered = useMemo(() => {
    const f = { ...filters, exceptionTag: exceptionTagFilter ?? filters.exceptionTag }
    let rows = applyFilters(deferredStatusRows, f)
    rows = applyFulfillmentFilter(rows, fulfillmentFilter)
    return rows
  }, [deferredStatusRows, filters, exceptionTagFilter, fulfillmentFilter])

  const hasActiveFilters = useMemo(() => {
    return (
      fulfillmentFilter !== 'all' ||
      Boolean(exceptionTagFilter) ||
      Boolean(filters.finalStatus) ||
      Boolean(filters.exceptionTag) ||
      Boolean(filters.search.trim()) ||
      Boolean(filters.piNo.trim()) ||
      Boolean(filters.sku.trim()) ||
      Boolean(filters.productCode.trim()) ||
      Boolean(filters.productName.trim())
    )
  }, [fulfillmentFilter, exceptionTagFilter, filters])

  const clearAllFilters = () => {
    setFilters(defaultFilters)
    setFulfillmentFilter('all')
    onExceptionTagFilter(null)
    setPage(0)
  }

  const emptyStateReason = useMemo(() => {
    if (deferredStatusRows.length === 0) return 'no_data' as const
    if (filtered.length === 0 && hasActiveFilters) return 'filtered_empty' as const
    if (filtered.length === 0) return 'no_tracking' as const
    return null
  }, [deferredStatusRows.length, filtered.length, hasActiveFilters])

  const filterSummaryParts = useMemo(() => {
    const parts: string[] = []
    if (fulfillmentFilter !== 'all') {
      parts.push(`履约：${FULFILLMENT_FILTER_LABELS[fulfillmentFilter]}`)
    }
    if (filters.finalStatus) {
      parts.push(`总状态：${FINAL_STATUS_LABELS[filters.finalStatus]}`)
    }
    const tag = exceptionTagFilter || filters.exceptionTag
    if (tag) parts.push(`异常：${tag}`)
    if (filters.search.trim()) parts.push(`搜索：${filters.search.trim()}`)
    if (filters.piNo.trim()) parts.push(`PI：${filters.piNo.trim()}`)
    if (filters.sku.trim()) parts.push(`SKU：${filters.sku.trim()}`)
    if (filters.productCode.trim()) parts.push(`产品编号：${filters.productCode.trim()}`)
    if (filters.productName.trim()) parts.push(`品名：${filters.productName.trim()}`)
    return parts
  }, [fulfillmentFilter, filters, exceptionTagFilter])

  const isStale = deferredStatusRows !== statusRows

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const paged = useMemo(
    () => filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
    [filtered, safePage],
  )

  const overviewCards: {
    label: string
    value: number
    tone: string
    filter: FulfillmentFilter
  }[] = [
    { label: '跟踪 SKU', value: overview.total, tone: 'text-slate-800', filter: 'all' },
    { label: '有 PI', value: overview.withPi, tone: 'text-indigo-700', filter: 'has_pi' },
    { label: '有船运', value: overview.withShipment, tone: 'text-sky-700', filter: 'has_shipment' },
    { label: '已发完', value: overview.fullyShipped, tone: 'text-emerald-700', filter: 'shipped_complete' },
    {
      label: 'PI 不足',
      value: overview.piShort,
      tone: overview.piShort ? 'text-red-600' : 'text-slate-400',
      filter: 'pi_short',
    },
    {
      label: '船运不足',
      value: overview.shipShort,
      tone: overview.shipShort ? 'text-red-600' : 'text-slate-400',
      filter: 'ship_short',
    },
    {
      label: '到港需关注',
      value: overview.etaAttention,
      tone: overview.etaAttention ? 'text-amber-700' : 'text-slate-400',
      filter: 'eta_attention',
    },
  ]

  const fulfillmentFilters: FulfillmentFilter[] = [
    'all',
    'has_pi',
    'has_shipment',
    'no_pi',
    'no_shipment',
    'pi_short',
    'ship_short',
    'eta_attention',
    'shipped_complete',
  ]

  return (
    <SectionCard
      title={statusScope === 'all' ? '需求 · PI · 船运跟踪（全部 PI）' : '需求 · PI · 船运跟踪'}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <StatusScopeToggle
            scope={statusScope}
            currentPiNo={piHeader?.piNo}
            piCount={countEffectivePiHeaders(piHeaders, piLineCounts)}
            onChange={setStatusScope}
          />
          <Btn
            onClick={() => {
              void (async () => {
                const { exportStatusSummary } = await import('../lib/export')
                await exportStatusSummary(
                  filtered,
                  statusScope === 'all' ? ({ piNo: '全部PI' } as PIHeader) : (piHeader ?? undefined),
                  {
                    filterLabel:
                      fulfillmentFilter !== 'all' ? FULFILLMENT_FILTER_LABELS[fulfillmentFilter] : undefined,
                  },
                )
              })()
            }}
            disabled={!filtered.length}
            title={
              filtered.length
                ? `导出当前筛选结果 ${filtered.length} 条`
                : '当前筛选无数据可导出'
            }
          >
            导出 Excel{filtered.length !== statusRows.length ? ` (${filtered.length})` : ''}
          </Btn>
        </div>
      }
    >
      <p className="mb-4 text-base leading-relaxed text-slate-600">
        仅显示仍需跟进的 SKU：未到仓在途、未出运、数量不足、到港需关注。已到仓部分已入 ERP 库存，不再列出明细。
        PI 数量对比的分母为{DEMAND_REMAINING_QTY_LABEL}（海运柜到仓后从下单需求扣减，非原始下单量）。
      </p>

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {overviewCards.map(({ label, value, tone, filter }) => {
          const active = fulfillmentFilter === filter
          return (
            <button
              key={label}
              type="button"
              onClick={() => {
                setFulfillmentFilter(filter)
                setPage(0)
              }}
              title={`筛选：${FULFILLMENT_FILTER_LABELS[filter]}`}
              className={`rounded-lg border px-4 py-3 text-left transition ${
                active
                  ? 'border-indigo-400 bg-indigo-50 ring-2 ring-indigo-200'
                  : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50'
              }`}
            >
              <div className={`text-2xl font-bold tabular-nums ${tone}`}>{value}</div>
              <div className={`mt-0.5 text-sm ${active ? 'font-medium text-indigo-700' : 'text-slate-500'}`}>
                {label}
              </div>
            </button>
          )
        })}
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {fulfillmentFilters.map((key) => {
          const active = fulfillmentFilter === key
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setFulfillmentFilter(key)
                setPage(0)
              }}
              className={`ui-chip ${
                active
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              {FULFILLMENT_FILTER_LABELS[key]}
            </button>
          )
        })}
      </div>

      {EXCEPTION_TAG_FILTERS.some(({ key }) => exceptionStats[key] > 0) ? (
        <div className="mb-4">
          <div className="mb-2 text-sm font-medium text-slate-600">异常标签</div>
          <div className="flex flex-wrap gap-2">
            {EXCEPTION_TAG_FILTERS.map(({ key, label }) => {
              const count = exceptionStats[key]
              if (count === 0) return null
              const active = exceptionTagFilter === label
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onExceptionTagFilter(active ? null : label)
                    setPage(0)
                  }}
                  className={`ui-chip ${
                    active
                      ? 'bg-amber-600 text-white'
                      : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-amber-50'
                  }`}
                >
                  {label} ({count})
                </button>
              )
            })}
          </div>
          {exceptionTagFilter === '价格异常' ? (
            <p className="mt-2 text-xs text-slate-500">
              「价格异常」指需求/PI 匹配里的单价异常，与 PI 列表里的「价格差异明细」（跨 PI 比价）不是同一功能。
            </p>
          ) : null}
        </div>
      ) : null}

      <FilterBar
        filters={filters}
        onChange={(p) => {
          setFilters((f) => ({ ...f, ...p }))
          setPage(0)
        }}
        hidePiFilter={statusScope === 'current'}
      />

      <ScrollableTable className="mt-4">
        <table className={`ui-table ${isStale ? 'opacity-70 transition-opacity' : ''}`}>
          <thead>
            <tr>
              <th>产品</th>
              {showPiColumn && <th>PI</th>}
              <th className="text-center">需求→PI→船运</th>
              <th className="min-w-[160px]">数量满足</th>
              <th className="min-w-[180px]">分批发运</th>
              <th>预计到港</th>
              <th>满足情况</th>
            </tr>
          </thead>
          <tbody>
            {emptyStateReason ? (
              <tr>
                <td colSpan={showPiColumn ? 7 : 6} className="py-12 text-center">
                  {emptyStateReason === 'no_data' ? (
                    <p className="text-base text-slate-400">导入需求、PI 或海运数据后将在此跟踪进度</p>
                  ) : emptyStateReason === 'filtered_empty' ? (
                    <div className="mx-auto max-w-lg space-y-3 px-4">
                      <p className="text-base font-medium text-slate-700">当前筛选条件下没有匹配行</p>
                      <p className="text-sm text-slate-500">
                        底层共有 {deferredStatusRows.length} 条跟踪数据，不是没有导入。
                        {filterSummaryParts.length > 0 ? (
                          <>
                            <br />
                            生效筛选：{filterSummaryParts.join(' · ')}
                          </>
                        ) : null}
                      </p>
                      {filters.finalStatus === 'price_abnormal' ? (
                        <p className="text-xs text-slate-500">
                          「价格异常」与 PI 列表「价格差异明细」不是同一功能；若只是想看价格差异，请到 PI 管理 → 查看明细 → 价格差异明细。
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={clearAllFilters}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
                        >
                          清除筛选，显示默认列表
                        </button>
                        {filters.finalStatus ? (
                          <button
                            type="button"
                            onClick={() => {
                              setFilters((f) => ({ ...f, finalStatus: '' }))
                              setPage(0)
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                          >
                            总状态改回「全部」
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <p className="text-base text-slate-400">
                      当前没有需要跟进的 SKU（已完结行默认不显示）。可点上方「已发完」查看已完成项。
                    </p>
                  )}
                </td>
              </tr>
            ) : (
              paged.map((row) => {
                const hasDemand = rowHasDemand(row)
                const hasPi = rowHasPi(row)
                const hasShip = rowHasActiveShipment(row)
                const piOk = piMeetsDemand(row)
                const shipTarget = shipmentTargetQty(row)
                const shipCovered = coveredShippedQtyOf(row)
                const shipGap = shipShortQty(row)
                const shipShort = rowHasPi(row) && shipGap > 0
                const shipOk = !shipShort && rowHasPi(row) && shipTarget > 0 && shipCovered >= shipTarget
                const etaLevel = resolveRowEtaAlert(row)

                const needsAttention =
                  piOk === false || shipShort || etaNeedsAttention(etaLevel)

                return (
                  <tr
                    key={row.id}
                    className={`border-b align-top ${needsAttention ? 'bg-amber-50/40' : ''}`}
                  >
                    <td>
                      <div className="flex gap-2.5">
                        <ImagePreview
                          src={row.productImage}
                          alt={`${row.sku || row.productCode} ${row.productName}`}
                        />
                        <div className="min-w-0">
                          {row.sku ? (
                            <button
                              type="button"
                              onClick={() => setSkuDetailRow(row)}
                              className="font-medium text-indigo-600 hover:underline"
                            >
                              {row.sku}
                            </button>
                          ) : (
                            '—'
                          )}
                          <div className="truncate text-sm text-slate-500">{row.productCode}</div>
                          <div className="max-w-[140px] truncate text-sm text-slate-600" title={row.productName}>
                            {row.productName || '—'}
                          </div>
                        </div>
                      </div>
                    </td>
                    {showPiColumn && (
                      <td className="min-w-[88px] max-w-[140px]">
                        {row.piNos?.length ? (
                          <ul className="space-y-0.5">
                            {row.piNos.map((piNo) => (
                              <li key={piNo} className="text-sm font-medium text-indigo-700">
                                {piNo}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          '—'
                        )}
                      </td>
                    )}
                    <td>
                      <div className="flex justify-center gap-3">
                        <PipelineStep label="需求" state={hasDemand ? 'yes' : 'na'} />
                        <PipelineStep
                          label="PI"
                          state={hasDemand ? (hasPi ? 'yes' : 'no') : hasPi ? 'yes' : 'na'}
                        />
                        <PipelineStep
                          label="船运"
                          state={hasPi ? (hasShip ? 'yes' : 'no') : hasShip ? 'yes' : 'na'}
                        />
                      </div>
                    </td>
                    <td className="space-y-2">
                      {hasDemand && row.requiredQty != null ? (
                        <>
                          <QtyBar
                            label="PI"
                            value={row.piTotalQty}
                            target={row.requiredQty}
                            title={`PI 合计 / ${DEMAND_REMAINING_QTY_LABEL}（${DEMAND_REMAINING_QTY_HINT}）`}
                            tone={
                              piOk === false ? 'bg-red-400' : piOk === true ? 'bg-emerald-500' : 'bg-slate-300'
                            }
                          />
                          <QtyBar
                            label="船运(在途)"
                            value={activeShippedQtyOf(row)}
                            target={shipTarget}
                            tone={shipShort ? 'bg-red-400' : shipOk ? 'bg-sky-500' : 'bg-slate-300'}
                          />
                        </>
                      ) : (
                        <div className="space-y-1 text-sm text-slate-600">
                          <div>PI: {shipTarget > 0 ? shipTarget : row.piTotalQty}</div>
                          <div>在途: {activeShippedQtyOf(row) || '—'}</div>
                        </div>
                      )}
                    </td>
                    <td>
                      <ShipmentBatches row={row} />
                    </td>
                    <td>
                      <EtaBadge row={row} />
                    </td>
                    <td>
                      <FulfillmentStatus row={row} />
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </ScrollableTable>

      <p className="mt-3 text-sm text-slate-500">
        第 {safePage + 1}/{pageCount} 页 · 显示 {paged.length} 条
        {filtered.length !== statusRows.length ? ` · 筛选 ${filtered.length} / 共 ${statusRows.length}` : ` · 共 ${statusRows.length} 条`}
      </p>
      {pageCount > 1 && (
        <div className="mt-3 flex items-center gap-3 text-base">
          <button
            type="button"
            disabled={safePage <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40"
          >
            上一页
          </button>
          <button
            type="button"
            disabled={safePage >= pageCount - 1}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40"
          >
            下一页
          </button>
        </div>
      )}

      {skuDetailRow ? (
        <Suspense fallback={null}>
          <SkuDetailModal open row={skuDetailRow} onClose={() => setSkuDetailRow(null)} />
        </Suspense>
      ) : null}
    </SectionCard>
  )
}
