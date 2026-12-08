import type { ReactNode } from 'react'
import type { FinalStatus } from '../types'
import { FINAL_STATUS_LABELS } from '../lib/labels'

export interface FilterState {
  search: string
  piNo: string
  sku: string
  productCode: string
  productName: string
  finalStatus: FinalStatus | ''
  exceptionTag: string
}

export const defaultFilters: FilterState = {
  search: '',
  piNo: '',
  sku: '',
  productCode: '',
  productName: '',
  finalStatus: '',
  exceptionTag: '',
}

interface FilterBarProps {
  filters: FilterState
  onChange: (patch: Partial<FilterState>) => void
  hidePiFilter?: boolean
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`ui-chip ${
        active
          ? 'bg-indigo-600 text-white shadow-sm'
          : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
      }`}
    >
      {children}
    </button>
  )
}

export function FilterBar({ filters, onChange, hidePiFilter }: FilterBarProps) {
  return (
    <div className="space-y-4 rounded-lg bg-slate-50 p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input
          placeholder="全局搜索..."
          value={filters.search}
          onChange={(e) => onChange({ search: e.target.value })}
          className="ui-input lg:col-span-2"
        />
        {!hidePiFilter && (
          <input
            placeholder="PI 编号"
            value={filters.piNo}
            onChange={(e) => onChange({ piNo: e.target.value })}
            className="ui-input"
          />
        )}
        <input
          placeholder="SKU"
          value={filters.sku}
          onChange={(e) => onChange({ sku: e.target.value })}
          className="ui-input"
        />
        <input
          placeholder="产品编号"
          value={filters.productCode}
          onChange={(e) => onChange({ productCode: e.target.value })}
          className="ui-input"
        />
        <input
          placeholder="产品名称"
          value={filters.productName}
          onChange={(e) => onChange({ productName: e.target.value })}
          className="ui-input lg:col-span-2"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="shrink-0 text-sm font-medium text-slate-600">总状态</span>
        <FilterChip active={filters.finalStatus === ''} onClick={() => onChange({ finalStatus: '' })}>
          全部
        </FilterChip>
        {(Object.entries(FINAL_STATUS_LABELS) as [FinalStatus, string][]).map(([key, label]) => (
          <FilterChip
            key={key}
            active={filters.finalStatus === key}
            onClick={() => onChange({ finalStatus: key })}
          >
            {label}
          </FilterChip>
        ))}
      </div>
      {filters.finalStatus === 'price_abnormal' ? (
        <p className="text-xs text-slate-500">
          「价格异常」指需求/PI 匹配里的单价异常，与 PI 列表里的「价格差异明细」（跨 PI 比价）不是同一功能。
        </p>
      ) : null}
    </div>
  )
}

export function applyFilters<T extends {
  sku?: string
  productCode?: string
  productName?: string
  finalStatus?: FinalStatus
  exceptionTags?: string[]
  piNos?: string[]
}>(
  rows: T[],
  filters: FilterState,
): T[] {
  return rows.filter((row) => {
    if (filters.finalStatus && row.finalStatus !== filters.finalStatus) return false
    if (filters.exceptionTag && !row.exceptionTags?.includes(filters.exceptionTag)) return false
    if (filters.piNo) {
      const q = filters.piNo.toLowerCase()
      const matched = row.piNos?.some((p) => p.toLowerCase().includes(q))
      if (!matched) return false
    }
    if (filters.sku && !row.sku?.toLowerCase().includes(filters.sku.toLowerCase())) return false
    if (filters.productCode && !row.productCode?.toLowerCase().includes(filters.productCode.toLowerCase()))
      return false
    if (filters.productName && !row.productName?.toLowerCase().includes(filters.productName.toLowerCase()))
      return false
    if (filters.search) {
      const q = filters.search.toLowerCase()
      const hay = [row.sku, row.productCode, row.productName].join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}
