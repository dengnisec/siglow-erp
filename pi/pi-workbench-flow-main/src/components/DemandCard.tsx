import { ChevronLeft, Download, Eye, FileSpreadsheet, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import type { OrderDemand } from '../types'
import { mergeDemandsBySku } from '../lib/demandImport'
import { formatMoney, formatDecimal, primaryCurrency, sumDemandAmounts } from '../lib/amountTotals'
import { DEMAND_REMAINING_QTY_HINT, DEMAND_REMAINING_QTY_LABEL } from '../lib/labels'
import { exportDemandsList } from '../lib/listExport'
import { findProductBySkuOrCode } from '../lib/productImage'
import { AddDemandForm } from './AddDemandForm'
import { ImagePreview } from './ImagePreview'
import { Modal } from './Modal'
import { ScrollableTable } from './ScrollableTable'

export interface DemandGroupSummary {
  key: string
  label: string
  dateLabel: string
  lineCount: number
  /** 按 SKU 合并后的行数 */
  mergedLineCount: number
  totalAmount: number
  currency: string
  rows: OrderDemand[]
}

type DemandSortKey = keyof Pick<
  OrderDemand,
  | 'sku'
  | 'productCode'
  | 'productName'
  | 'requiredQty'
  | 'targetPrice'
  | 'currency'
  | 'requiredDeliveryDate'
  | 'priceTolerancePercent'
  | 'status'
  | 'remark'
>

const DEMAND_COLUMNS: { key: DemandSortKey; label: string }[] = [
  { key: 'sku', label: 'SKU' },
  { key: 'productCode', label: '产品编号' },
  { key: 'productName', label: '产品名称' },
  { key: 'requiredQty', label: DEMAND_REMAINING_QTY_LABEL },
  { key: 'targetPrice', label: '目标价' },
  { key: 'currency', label: '币种' },
  { key: 'requiredDeliveryDate', label: '需求交期' },
  { key: 'priceTolerancePercent', label: '价格容差%' },
  { key: 'status', label: '状态' },
  { key: 'remark', label: '备注' },
]

const NUMERIC_DEMAND_SORT_KEYS = new Set<DemandSortKey>([
  'requiredQty',
  'targetPrice',
  'priceTolerancePercent',
])

function compareDemands(a: OrderDemand, b: OrderDemand, key: DemandSortKey, asc: boolean): number {
  if (NUMERIC_DEMAND_SORT_KEYS.has(key)) {
    const an = Number(a[key] ?? 0)
    const bn = Number(b[key] ?? 0)
    return asc ? an - bn : bn - an
  }
  const as = String(a[key] ?? '')
  const bs = String(b[key] ?? '')
  return asc ? as.localeCompare(bs, 'zh-CN') : bs.localeCompare(as, 'zh-CN')
}

function formatGroupDate(dates: string[]): string {
  const valid = dates.map((d) => d.trim()).filter(Boolean).sort()
  if (valid.length === 0) return '—'
  if (valid.length === 1) return valid[0]
  if (valid[0] === valid[valid.length - 1]) return valid[0]
  return `${valid[0]} ~ ${valid[valid.length - 1]}`
}

function toDeliveryDateInputValue(value?: string): string {
  if (!value?.trim()) return ''
  const first = value.split('~')[0]?.trim() ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(first) ? first : ''
}

export function buildDemandGroups(demands: OrderDemand[], exchangeRates?: Parameters<typeof sumDemandAmounts>[1]): DemandGroupSummary[] {
  const map = new Map<string, OrderDemand[]>()

  for (const row of demands) {
    const key = row.demandNo.trim() || '__empty__'
    const list = map.get(key) ?? []
    list.push(row)
    map.set(key, list)
  }

  return Array.from(map.entries())
    .map(([key, rows]) => {
      const label = key === '__empty__' ? '未填需求单号' : key
      const dateLabel = formatGroupDate(rows.map((r) => r.requiredDeliveryDate ?? ''))
      const mergedRows = mergeDemandsBySku(rows)
      return {
        key,
        label,
        dateLabel,
        lineCount: rows.length,
        mergedLineCount: mergedRows.length,
        totalAmount: sumDemandAmounts(rows, exchangeRates),
        currency: primaryCurrency(rows.map((r) => r.currency), 'CNY'),
        rows,
      }
    })
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
}

interface DemandCardProps {
  readOnly?: boolean
  onImportExcel: () => void
  onImportListDemand: () => void
}

export function DemandCard({ readOnly = false, onImportExcel, onImportListDemand }: DemandCardProps) {
  const { demands, exchangeRates } = useWorkbench()
  const [listOpen, setListOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [detailGroup, setDetailGroup] = useState<DemandGroupSummary | null>(null)

  const groups = useMemo(() => buildDemandGroups(demands, exchangeRates), [demands, exchangeRates])
  const activeDetailGroup = useMemo(
    () => (detailGroup ? groups.find((g) => g.key === detailGroup.key) ?? detailGroup : null),
    [detailGroup, groups],
  )
  const mergedSkuCount = useMemo(() => mergeDemandsBySku(demands).length, [demands])
  const totalDemandAmount = useMemo(() => sumDemandAmounts(demands, exchangeRates), [demands, exchangeRates])
  const demandCurrency = useMemo(
    () => primaryCurrency(demands.map((d) => d.currency), 'CNY'),
    [demands],
  )

  const openView = () => {
    setDetailGroup(null)
    setListOpen(true)
  }

  const closeDetail = () => {
    if (groups.length > 1) {
      setDetailGroup(null)
      setListOpen(true)
      return
    }
    setDetailGroup(null)
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="space-y-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-800">下单需求</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-500">
              绿色为标准清单导入；新增表单内 Excel 导入支持字段匹配。列表数量为{DEMAND_REMAINING_QTY_LABEL}（海运到仓后会扣减）。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!readOnly ? (
              <>
                <button
                  type="button"
                  onClick={onImportListDemand}
                  className="card-btn bg-emerald-600 text-white hover:bg-emerald-700"
                >
                  <FileSpreadsheet size={16} />
                  需求清单导入
                </button>
                <button
                  type="button"
                  onClick={() => setAddOpen(true)}
                  className="card-btn bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  <Plus size={16} />
                  新增
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={openView}
              className="card-btn bg-slate-700 text-white hover:bg-slate-800"
            >
              <Eye size={16} />
              查看明细
            </button>
            <button
              type="button"
              disabled={demands.length === 0}
              onClick={() => void exportDemandsList(demands)}
              className="card-btn border border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download size={16} />
              导出 Excel
            </button>
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-3xl font-bold tabular-nums text-slate-700">
            {mergedSkuCount}
            {mergedSkuCount !== demands.length && (
              <span className="ml-1 text-base font-normal text-slate-400">/ {demands.length} 行</span>
            )}
          </div>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
            {groups.length > 0 ? (
              <>
                {groups.length} 个需求单 · {mergedSkuCount} 个 SKU
                {mergedSkuCount !== demands.length ? `（${demands.length} 行已合并）` : ''}
                {totalDemandAmount > 0 && (
                  <>
                    {' '}
                    · 总金额 {formatMoney(totalDemandAmount, demandCurrency)}
                  </>
                )}
              </>
            ) : (
              '按需求单号分组 · 点击「需求清单导入」或「新增」录入'
            )}
          </p>
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="新增需求" wide>
        <AddDemandForm
          onSaved={() => setAddOpen(false)}
          onImportListDemand={onImportListDemand}
          onImportExcel={() => {
            setAddOpen(false)
            onImportExcel()
          }}
        />
      </Modal>

      <DemandListModal
        open={listOpen}
        groups={groups}
        totalLines={demands.length}
        mergedSkuCount={mergedSkuCount}
        onClose={() => setListOpen(false)}
        onSelect={(group) => {
          setListOpen(false)
          setDetailGroup(group)
        }}
      />

      {activeDetailGroup && (
        <DemandDetailModal
          open
          readOnly={readOnly}
          group={activeDetailGroup}
          showBack={groups.length > 1}
          onBack={closeDetail}
          onClose={() => {
            setDetailGroup(null)
            setListOpen(false)
          }}
        />
      )}
    </>
  )
}

function demandGroupMatchesSearch(group: DemandGroupSummary, q: string): boolean {
  if (group.label.toLowerCase().includes(q) || group.dateLabel.toLowerCase().includes(q)) {
    return true
  }
  return group.rows.some(
    (row) =>
      row.sku.toLowerCase().includes(q) ||
      row.productCode.toLowerCase().includes(q) ||
      row.supplierProductNo.toLowerCase().includes(q) ||
      row.productName.toLowerCase().includes(q) ||
      (row.remark ?? '').toLowerCase().includes(q),
  )
}

function DemandListModal({
  open,
  groups,
  totalLines,
  mergedSkuCount,
  onClose,
  onSelect,
}: {
  open: boolean
  groups: DemandGroupSummary[]
  totalLines: number
  mergedSkuCount: number
  onClose: () => void
  onSelect: (group: DemandGroupSummary) => void
}) {
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    if (!search.trim()) return groups
    const q = search.toLowerCase()
    return groups.filter((g) => demandGroupMatchesSearch(g, q))
  }, [groups, search])

  return (
    <Modal open={open} onClose={onClose} title="下单需求" wide>
      <p className="mb-4 text-sm leading-relaxed text-slate-600">{DEMAND_REMAINING_QTY_HINT}</p>
      <div className="mb-4">
        <input
          type="search"
          placeholder="搜索需求单号 / 交期 / SKU / 产品编号..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      {groups.length === 0 ? (
        <p className="py-12 text-center text-slate-400">暂无下单需求，请使用「需求清单导入」或「新增」</p>
      ) : (
        <ScrollableTable maxHeightClass="max-h-[60vh]">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
              <tr>
                <th className="px-3 py-2 font-medium">需求单号</th>
                <th className="px-3 py-2 font-medium">需求交期</th>
                <th className="px-3 py-2 font-medium">SKU 数</th>
                <th className="px-3 py-2 font-medium">总金额</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-slate-400">
                    无匹配结果
                  </td>
                </tr>
              ) : (
                filtered.map((group) => (
                  <tr key={group.key} className="border-t border-slate-100 hover:bg-slate-50/80">
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => onSelect(group)}
                        className="font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                      >
                        {group.label}
                      </button>
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-700">{group.dateLabel}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-600">
                      {group.mergedLineCount}
                      {group.mergedLineCount !== group.lineCount && (
                        <span className="ml-1 text-xs text-slate-400">({group.lineCount} 行)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums font-medium text-slate-800">
                      {group.totalAmount > 0 ? formatMoney(group.totalAmount, group.currency) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ScrollableTable>
      )}

      <p className="mt-3 text-xs text-slate-500">
        共 {filtered.length} 个需求单{search ? ` / 总计 ${groups.length} 个` : ''} · {mergedSkuCount} 个 SKU
        {mergedSkuCount !== totalLines ? `（${totalLines} 行已按 SKU 合并）` : ''}
      </p>
    </Modal>
  )
}

function DemandDetailModal({
  open,
  readOnly = false,
  group,
  showBack,
  onBack,
  onClose,
}: {
  open: boolean
  readOnly?: boolean
  group: DemandGroupSummary
  showBack: boolean
  onBack: () => void
  onClose: () => void
}) {
  const { products, updateDemandDeliveryDate, updateDemandGroupDeliveryDate } = useWorkbench()
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<DemandSortKey>('sku')
  const [sortAsc, setSortAsc] = useState(true)
  const [bulkDeliveryDate, setBulkDeliveryDate] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)

  useEffect(() => {
    const seed =
      group.dateLabel === '—' ? '' : toDeliveryDateInputValue(group.dateLabel) || group.dateLabel
    setBulkDeliveryDate(seed)
  }, [group.key, group.dateLabel])

  const applyBulkDeliveryDate = async () => {
    if (!bulkDeliveryDate.trim()) {
      window.alert('请先选择交期')
      return
    }
    setBulkBusy(true)
    try {
      const count = await updateDemandGroupDeliveryDate(group.key, bulkDeliveryDate)
      if (count === 0) {
        window.alert('未找到可更新的需求明细')
      }
    } finally {
      setBulkBusy(false)
    }
  }

  const mergedRows = useMemo(() => mergeDemandsBySku(group.rows), [group.rows])

  const filtered = useMemo(() => {
    if (!search.trim()) return mergedRows
    const q = search.toLowerCase()
    return mergedRows.filter(
      (row) =>
        row.sku.toLowerCase().includes(q) ||
        row.productCode.toLowerCase().includes(q) ||
        row.productName.toLowerCase().includes(q) ||
        (row.remark ?? '').toLowerCase().includes(q),
    )
  }, [mergedRows, search])

  const sorted = useMemo(
    () => [...filtered].sort((a, b) => compareDemands(a, b, sortKey, sortAsc)),
    [filtered, sortKey, sortAsc],
  )

  const toggleSort = (key: DemandSortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else {
      setSortKey(key)
      setSortAsc(true)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`下单需求 · ${group.label}`}
      wide
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-slate-600">
          需求交期：<span className="font-medium text-slate-800">{group.dateLabel}</span>
          <span className="mx-2 text-slate-300">|</span>
          共 {group.mergedLineCount} 个 SKU
          {group.mergedLineCount !== group.lineCount && (
            <span className="text-slate-400">（原 {group.lineCount} 行已合并）</span>
          )}
          {group.totalAmount > 0 && (
            <>
              <span className="mx-2 text-slate-300">|</span>
              总金额 {formatMoney(group.totalAmount, group.currency)}
            </>
          )}
        </div>
        {showBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline"
          >
            <ChevronLeft size={16} />
            返回需求列表
          </button>
        )}
      </div>

      <p className="mb-4 text-sm leading-relaxed text-slate-600">{DEMAND_REMAINING_QTY_HINT}</p>

      {!readOnly ? (
        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-3">
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">批量设置交期</span>
            <input
              type="date"
              value={bulkDeliveryDate}
              onChange={(e) => setBulkDeliveryDate(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </label>
          <button
            type="button"
            disabled={bulkBusy || !bulkDeliveryDate.trim()}
            onClick={() => void applyBulkDeliveryDate()}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {bulkBusy ? '保存中…' : '一键设置全部交期'}
          </button>
          <span className="pb-1 text-xs text-slate-500">将本需求单全部 {group.lineCount} 行设为同一交期</span>
        </div>
      ) : null}

      <div className="mb-4">
        <input
          type="search"
          placeholder="搜索 SKU / 产品编号 / 产品名称..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      <ScrollableTable maxHeightClass="max-h-[60vh]">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
            <tr>
              <th className="px-3 py-2 font-medium">图片</th>
              {DEMAND_COLUMNS.map(({ key, label }) => (
                <th
                  key={key}
                  className="cursor-pointer whitespace-nowrap px-3 py-2 font-medium hover:bg-slate-100"
                  onClick={() => toggleSort(key)}
                >
                  {label} {sortKey === key ? (sortAsc ? '↑' : '↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={11} className="py-12 text-center text-slate-400">
                  无匹配结果
                </td>
              </tr>
            ) : (
              sorted.map((row) => {
                const product = findProductBySkuOrCode(row.sku, row.productCode, products)
                return (
                  <tr key={row.id} className="border-t border-slate-100 hover:bg-slate-50/80">
                    <td className="px-3 py-2">
                      <ImagePreview
                        src={product?.productImage}
                        alt={`${row.sku} ${row.productName}`}
                        size="md"
                      />
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-800">{row.sku || '—'}</td>
                    <td className="px-3 py-2">{row.productCode || '—'}</td>
                    <td className="max-w-[160px] truncate px-3 py-2" title={row.productName}>
                      {row.productName || '—'}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{row.requiredQty ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {row.targetPrice != null ? formatDecimal(row.targetPrice) : '—'}
                    </td>
                    <td className="px-3 py-2">{row.currency || '—'}</td>
                    <td className="px-3 py-2">
                      {readOnly ? (
                        <span className="tabular-nums">{row.requiredDeliveryDate || '—'}</span>
                      ) : (
                        <input
                          type="date"
                          key={`${row.id}-${row.requiredDeliveryDate ?? ''}`}
                          defaultValue={toDeliveryDateInputValue(row.requiredDeliveryDate)}
                          title={row.requiredDeliveryDate || '填写需求交期'}
                          className="w-[9.5rem] rounded border border-transparent bg-transparent px-1 py-0.5 text-sm tabular-nums hover:border-slate-200 focus:border-indigo-300 focus:bg-white focus:outline-none"
                          onBlur={(e) => {
                            const next = e.target.value.trim()
                            const current = toDeliveryDateInputValue(row.requiredDeliveryDate)
                            if (next !== current) {
                              void updateDemandDeliveryDate(row.demandNo, row.sku, next)
                            }
                          }}
                        />
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{row.priceTolerancePercent ?? '—'}</td>
                    <td className="px-3 py-2">{row.status || '—'}</td>
                    <td className="max-w-[120px] truncate px-3 py-2 text-slate-500" title={row.remark}>
                      {row.remark || '—'}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </ScrollableTable>

      <p className="mt-3 text-xs text-slate-500">
        共 {sorted.length} 条{search ? ` / 本单 ${group.mergedLineCount} 个 SKU` : ''} · 相同 SKU 已合并数量 ·
        可批量或逐行填写需求交期 · 点击表头可排序
      </p>
    </Modal>
  )
}
