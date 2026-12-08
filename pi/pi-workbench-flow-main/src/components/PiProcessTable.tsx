import { Download, Search } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import type { PiProcessLineMeta, PILine } from '../types'
import { buildPiProcessRows, exportPiProcessTable, type PiProcessRow } from '../lib/piProcessRows'
import { formatDecimal, formatUnitPrice } from '../lib/amountTotals'
import { findProductBySku } from '../lib/piProductPriceCompare'
import { findProductBySkuOrCode } from '../lib/productImage'
import { normalizeMatchKey } from '../lib/utils'
import { SkuAliasIndex } from '../lib/skuAlias'
import { buildSeaShipmentIndex } from '../lib/shipmentSummary'
import { ImagePreview } from './ImagePreview'
import { ScrollableTable } from './ScrollableTable'

const PAGE_SIZE = 60

type EditableMetaKey = keyof PiProcessLineMeta

const DATE_META_KEYS = new Set<EditableMetaKey>([
  'orderDate',
  'confirmedDeliveryDate',
  'actualDeliveryDate',
])

const COLUMN_COUNT = 17

const SORTABLE_COLUMNS = [
  { key: 'piDate', label: 'PI时间' },
  { key: 'piNo', label: 'PI号' },
  { key: 'siglowMaterialNo', label: 'SKU' },
  { key: 'xgyMaterialNo', label: '产品编号' },
  { key: 'productImage', label: '产品图片' },
  { key: 'productName', label: '产品名称', className: 'min-w-[140px]' },
  { key: 'quantity', label: '数量' },
  { key: 'unitPrice', label: '单价' },
  { key: 'totalAmount', label: '总价' },
  { key: 'orderDate', label: '下单日期' },
  { key: 'contractDeliveryDate', label: '合同交期' },
  { key: 'supplierName', label: '供应商' },
  { key: 'confirmedDeliveryDate', label: '订单确认交期' },
  { key: 'actualDeliveryDate', label: '订单实际交期' },
  { key: 'loadingDate', label: '装柜时间' },
  { key: 'containerNo', label: '柜子号' },
  { key: 'fullyShipped', label: '是否发完' },
] as const

type PiProcessSortKey = (typeof SORTABLE_COLUMNS)[number]['key']

const NUMBER_SORT_KEYS = new Set<PiProcessSortKey>(['quantity', 'unitPrice', 'totalAmount'])
const SHIPPED_ORDER: Record<string, number> = { 否: 0, 部分: 1, 是: 2 }

function sortValue(row: PiProcessRow, key: PiProcessSortKey): string | number {
  if (key === 'productImage') return row.productImage ? 1 : 0
  if (key === 'fullyShipped') return SHIPPED_ORDER[row.fullyShipped || '否']
  return row[key]
}

function comparePiProcessRows(
  a: PiProcessRow,
  b: PiProcessRow,
  key: PiProcessSortKey,
  ascending: boolean,
): number {
  const aValue = sortValue(a, key)
  const bValue = sortValue(b, key)
  const aEmpty = aValue === '' || aValue == null
  const bEmpty = bValue === '' || bValue == null

  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1
  if (aEmpty && bEmpty) return 0

  const result = NUMBER_SORT_KEYS.has(key)
    ? Number(aValue) - Number(bValue)
    : String(aValue).localeCompare(String(bValue), 'zh-CN', { numeric: true })
  return ascending ? result : -result
}

function rowMatchesSearch(row: PiProcessRow, q: string): boolean {
  const haystack = [
    row.piNo,
    row.piDate,
    row.siglowMaterialNo,
    row.xgyMaterialNo,
    row.productName,
    row.supplierName,
    row.containerNo,
    row.fullyShipped,
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(q)
}

function ProcessDateInput({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <input
      type="date"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full min-w-[7.5rem] rounded border border-slate-200 bg-white px-1.5 py-1 text-xs"
    />
  )
}

function ProcessTextInput({
  value,
  onCommit,
  className,
}: {
  value: string
  onCommit: (value: string) => void
  className?: string
}) {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  return (
    <input
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft)
      }}
      className={`w-full min-w-[5rem] rounded border border-slate-200 bg-white px-1.5 py-1 text-xs ${className ?? ''}`}
    />
  )
}

function MetaCell({
  row,
  field,
  onSave,
  readOnly = false,
}: {
  row: PiProcessRow
  field: EditableMetaKey
  onSave: (lineId: string, patch: Partial<PiProcessLineMeta>) => void
  readOnly?: boolean
}) {
  const value = row.processMeta[field]

  if (readOnly) {
    if (DATE_META_KEYS.has(field)) {
      const display = field === 'orderDate' ? row.orderDate : String(value ?? '').slice(0, 10)
      return <span className="text-xs tabular-nums">{display || '—'}</span>
    }
    return <span className="text-xs">{String(value ?? '—')}</span>
  }

  if (DATE_META_KEYS.has(field)) {
    const display = field === 'orderDate' ? row.orderDate : String(value ?? '').slice(0, 10)
    return (
      <ProcessDateInput
        value={display}
        onChange={(v) => onSave(row.lineId, { [field]: v || undefined } as Partial<PiProcessLineMeta>)}
      />
    )
  }

  const display =
    field === 'siglowMaterialNo'
      ? row.siglowMaterialNo
      : field === 'xgyMaterialNo'
        ? row.xgyMaterialNo
        : String(value ?? '')

  return (
    <ProcessTextInput
      value={display}
      onCommit={(v) => onSave(row.lineId, { [field]: v || undefined } as Partial<PiProcessLineMeta>)}
    />
  )
}

function SkuCodeCell({
  row,
  field,
  onSave,
  readOnly,
}: {
  row: PiProcessRow
  field: 'sku' | 'productCode'
  onSave: (lineId: string, patch: Partial<PILine>) => void
  readOnly: boolean
}) {
  const value = field === 'sku' ? row.siglowMaterialNo : row.xgyMaterialNo
  if (readOnly) {
    return <span className="text-xs tabular-nums">{value || '—'}</span>
  }
  return (
    <ProcessTextInput
      value={value}
      onCommit={(v) => onSave(row.lineId, { [field]: v.trim() })}
    />
  )
}

export function PiProcessTable({ readOnly = false }: { readOnly?: boolean }) {
  const {
    piHeaders,
    allPiLines,
    demands,
    products,
    seaShipments,
    seaShipmentLines,
    skuAliases,
    updatePILine,
  } = useWorkbench()
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<PiProcessSortKey | null>(null)
  const [sortAscending, setSortAscending] = useState(true)
  const [page, setPage] = useState(0)

  const aliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])
  const seaShipmentIndex = useMemo(
    () => buildSeaShipmentIndex(seaShipments, seaShipmentLines, aliasIndex),
    [seaShipments, seaShipmentLines, aliasIndex],
  )

  const rows = useMemo(
    () =>
      buildPiProcessRows(
        piHeaders,
        allPiLines,
        demands,
        seaShipments,
        seaShipmentLines,
        aliasIndex,
        seaShipmentIndex,
      ),
    [piHeaders, allPiLines, demands, seaShipments, seaShipmentLines, aliasIndex, seaShipmentIndex],
  )

  const deferredSearch = useDeferredValue(search)
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) => rowMatchesSearch(row, q))
  }, [rows, deferredSearch])

  const sorted = useMemo(() => {
    if (!sortKey) return filtered
    return [...filtered].sort((a, b) => comparePiProcessRows(a, b, sortKey, sortAscending))
  }, [filtered, sortKey, sortAscending])

  const deferredSorted = useDeferredValue(sorted)
  const pageCount = Math.max(1, Math.ceil(deferredSorted.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = useMemo(() => {
    const start = safePage * PAGE_SIZE
    return deferredSorted.slice(start, start + PAGE_SIZE)
  }, [deferredSorted, safePage])

  useEffect(() => {
    setPage(0)
  }, [deferredSearch, sortKey, sortAscending])

  const toggleSort = (key: PiProcessSortKey) => {
    if (sortKey === key) {
      setSortAscending((value) => !value)
      return
    }
    setSortKey(key)
    setSortAscending(true)
  }

  const saveMeta = (lineId: string, patch: Partial<PiProcessLineMeta>) => {
    const line = allPiLines.find((l) => l.id === lineId)
    if (!line) return
    updatePILine(lineId, {
      processMeta: { ...line.processMeta, ...patch },
    })
  }

  /** 写入真实 sku / productCode，并尽量用产品主数据补齐另一侧，参与后续匹配 */
  const saveSkuOrCode = (lineId: string, patch: Partial<PILine>) => {
    const line = allPiLines.find((l) => l.id === lineId)
    if (!line) return

    const nextSku = patch.sku !== undefined ? String(patch.sku).trim() : line.sku
    const nextCode = patch.productCode !== undefined ? String(patch.productCode).trim() : line.productCode

    let matched =
      (nextSku ? findProductBySku(nextSku, products) : undefined) ??
      findProductBySkuOrCode(nextSku, nextCode, products)

    // 仅改产品编号时，优先按产品编号精确匹配
    if (patch.productCode !== undefined && nextCode) {
      const byCode = products.find((p) => normalizeMatchKey(p.productCode) === normalizeMatchKey(nextCode))
      if (byCode) matched = byCode
    }

    const updates: Partial<PILine> = {
      sku: nextSku,
      productCode: nextCode,
      processMeta: {
        ...line.processMeta,
        siglowMaterialNo: nextSku || undefined,
        xgyMaterialNo: nextCode || undefined,
      },
    }

    if (matched) {
      if (patch.sku !== undefined && !nextCode && matched.productCode) {
        updates.productCode = matched.productCode
        updates.processMeta = {
          ...updates.processMeta,
          xgyMaterialNo: matched.productCode,
        }
      }
      if (patch.productCode !== undefined && !nextSku && matched.sku) {
        updates.sku = matched.sku
        updates.processMeta = {
          ...updates.processMeta,
          siglowMaterialNo: matched.sku,
        }
      }
      if (!line.productName?.trim() && matched.productName) {
        updates.productName = matched.productName
      }
      if (!line.productImage && matched.productImage) {
        updates.productImage = matched.productImage
      }
    }

    updatePILine(lineId, updates)
  }

  const saveContractDelivery = (lineId: string, value: string) => {
    updatePILine(lineId, { deliveryDate: value || undefined })
  }

  const thClass = 'whitespace-nowrap px-2 py-2 text-left text-xs font-semibold text-slate-600'
  const tdClass = 'whitespace-nowrap border-t border-slate-100 px-2 py-1.5 align-top text-xs text-slate-800'

  return (
    <div className="space-y-3 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-800">PI 流程明细表</h3>
          <p className="mt-0.5 text-sm text-slate-500">
            共 {filtered.length} 行
            {deferredSorted.length > PAGE_SIZE
              ? ` · 第 ${safePage + 1}/${pageCount} 页（每页 ${PAGE_SIZE} 行）`
              : ''}
            {' · '}SKU / 产品编号只读展示 · 装柜与是否发完由海运自动汇总
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              placeholder="搜索 PI 号 / SKU / 产品编号 / 产品 / 供应商 / 柜号…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm"
            />
          </div>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() => void exportPiProcessTable(filtered)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={16} />
            导出流程表
          </button>
        </div>
      </div>

      {allPiLines.length === 0 ? (
        <p className="py-12 text-center text-slate-400">暂无 PI 明细，请先导入 PI 后再维护流程字段</p>
      ) : (
        <ScrollableTable maxHeightClass="max-h-[min(70vh,800px)]">
          <table className="min-w-[1900px] text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-sm">
              <tr>
                {SORTABLE_COLUMNS.map((column) => {
                  const active = sortKey === column.key
                  return (
                    <th
                      key={column.key}
                      className={`${thClass} ${'className' in column ? column.className : ''}`}
                      aria-sort={active ? (sortAscending ? 'ascending' : 'descending') : 'none'}
                    >
                      <button
                        type="button"
                        onClick={() => toggleSort(column.key)}
                        className="cursor-pointer whitespace-nowrap hover:text-indigo-700"
                      >
                        {column.label}
                        {active ? (sortAscending ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={COLUMN_COUNT} className="py-10 text-center text-slate-400">
                    无匹配结果
                  </td>
                </tr>
              ) : (
                pageRows.map((row) => (
                  <tr key={row.lineId} className="hover:bg-slate-50/60">
                    <td className={`${tdClass} tabular-nums`}>{row.piDate || '—'}</td>
                    <td className={`${tdClass} font-medium text-indigo-700`}>{row.piNo}</td>
                    <td className={tdClass}>
                      <SkuCodeCell row={row} field="sku" onSave={saveSkuOrCode} readOnly />
                    </td>
                    <td className={tdClass}>
                      <SkuCodeCell row={row} field="productCode" onSave={saveSkuOrCode} readOnly />
                    </td>
                    <td className={tdClass}>
                      <ImagePreview src={row.productImage} alt={row.productName} size="sm" />
                    </td>
                    <td className={`${tdClass} max-w-[180px] truncate`} title={row.productName}>
                      {row.productName || '—'}
                    </td>
                    <td className={`${tdClass} tabular-nums`}>{row.quantity}</td>
                    <td className={`${tdClass} tabular-nums`}>{formatUnitPrice(row.unitPrice)}</td>
                    <td className={`${tdClass} tabular-nums`}>{formatDecimal(row.totalAmount)}</td>
                    <td className={tdClass}>
                      <MetaCell row={row} field="orderDate" onSave={saveMeta} readOnly={readOnly} />
                    </td>
                    <td className={tdClass}>
                      {readOnly ? (
                        <span className="text-xs tabular-nums">{row.contractDeliveryDate || '—'}</span>
                      ) : (
                        <ProcessDateInput
                          value={row.contractDeliveryDate}
                          onChange={(v) => saveContractDelivery(row.lineId, v)}
                        />
                      )}
                    </td>
                    <td className={tdClass}>{row.supplierName || '—'}</td>
                    <td className={tdClass}>
                      <MetaCell row={row} field="confirmedDeliveryDate" onSave={saveMeta} readOnly={readOnly} />
                    </td>
                    <td className={tdClass}>
                      <MetaCell row={row} field="actualDeliveryDate" onSave={saveMeta} readOnly={readOnly} />
                    </td>
                    <td className={`${tdClass} tabular-nums text-slate-600`}>{row.loadingDate || '—'}</td>
                    <td className={`${tdClass} font-medium text-sky-700`}>{row.containerNo || '—'}</td>
                    <td className={tdClass}>
                      <span
                        className={
                          row.fullyShipped === '是'
                            ? 'rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700'
                            : row.fullyShipped === '部分'
                              ? 'rounded bg-amber-50 px-1.5 py-0.5 text-amber-700'
                              : 'text-slate-500'
                        }
                      >
                        {row.fullyShipped || '否'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ScrollableTable>
      )}

      {allPiLines.length > 0 && deferredSorted.length > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
          <span>
            显示 {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, deferredSorted.length)} /{' '}
            {deferredSorted.length}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={safePage <= 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
