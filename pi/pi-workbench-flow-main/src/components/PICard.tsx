import { ChevronLeft, Eye, FileSpreadsheet, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import type { PIHeader, PILine } from '../types'
import { formatDecimal, formatMoney, primaryCurrency, roundMoney, sumPILineAmounts } from '../lib/amountTotals'
import { countEffectivePiHeaders, isEmptyDraftPI } from '../lib/piImport'
import { exportPIList } from '../lib/listExport'
import {
  buildProductPriceVarianceMap,
  countGlobalVarianceProducts,
  countVarianceProductsInPi,
  formatPriceDiffArrow,
  getProductPriceVarianceList,
  normalizeUnitPrice,
  piLineMatchesKeyword,
  piLineProductKey,
  varianceMatchesKeyword,
  varianceProductLabel,
  type ProductPriceVariance,
} from '../lib/piPriceVariance'
import { AddPIForm } from './AddPIForm'
import { ExportModeMenu } from './ExportModeMenu'
import { Modal } from './Modal'
import { PIPriceVarianceDetailView } from './PIPriceVarianceDetailView'
import { PILinesTable } from './PILinesTable'
import { ScrollableTable } from './ScrollableTable'

export interface PIGroupSummary {
  id: string
  label: string
  piDate: string
  supplierName: string
  lineCount: number
  totalAmount: number
  currency: string
  header: PIHeader
  rows: PILine[]
}

export function buildPIGroups(
  piHeaders: PIHeader[],
  allPiLines: PILine[],
  piLineCounts: Record<string, number>,
): PIGroupSummary[] {
  return [...piHeaders]
    .sort((a, b) => {
      const aLabel = a.piNo || a.fileName || a.id
      const bLabel = b.piNo || b.fileName || b.id
      return aLabel.localeCompare(bLabel, 'zh-CN')
    })
    .map((header) => {
      const rows = allPiLines.filter((line) => line.piId === header.id)
      return {
        id: header.id,
        label: header.piNo?.trim() || header.fileName || '未命名 PI',
        piDate: header.piDate || '—',
        supplierName: header.supplierName?.trim() || '—',
        lineCount: piLineCounts[header.id] ?? 0,
        totalAmount: sumPILineAmounts(rows),
        currency: primaryCurrency([header.currency, ...rows.map((r) => r.currency)], 'USD'),
        header,
        rows,
      }
    })
}

interface PICardProps {
  readOnly?: boolean
  onImportExcel: () => void
  onImportImage: () => void
  onImportStandardPI: () => void
  onImportStandardCI?: () => void
}

export function PICard({
  readOnly = false,
  onImportExcel,
  onImportImage,
  onImportStandardPI,
  onImportStandardCI,
}: PICardProps) {
  const { piHeader, piHeaders, allPiLines, piLineCounts, piLines, exchangeRates } = useWorkbench()
  const [listOpen, setListOpen] = useState(false)
  const [listSearchKeyword, setListSearchKeyword] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [rawPreviewGroup, setRawPreviewGroup] = useState<PIGroupSummary | null>(null)
  const [rawPreviewAll, setRawPreviewAll] = useState(false)

  const groups = useMemo(
    () => buildPIGroups(piHeaders, allPiLines, piLineCounts),
    [piHeaders, allPiLines, piLineCounts],
  )

  const totalLines = useMemo(
    () => Object.values(piLineCounts).reduce((sum, n) => sum + n, 0),
    [piLineCounts],
  )

  const effectivePiCount = useMemo(
    () => countEffectivePiHeaders(piHeaders, piLineCounts),
    [piHeaders, piLineCounts],
  )

  const activeHasData = useMemo(() => {
    if (!piHeader) return false
    return !isEmptyDraftPI(piHeader, piLineCounts[piHeader.id] ?? piLines.length)
  }, [piHeader, piLineCounts, piLines.length])

  const totalPiAmount = useMemo(() => sumPILineAmounts(allPiLines, exchangeRates), [allPiLines, exchangeRates])
  const piAmountCurrency = useMemo(
    () => primaryCurrency([...piHeaders.map((h) => h.currency), ...allPiLines.map((l) => l.currency)], 'CNY'),
    [piHeaders, allPiLines],
  )

  const openView = () => {
    setRawPreviewGroup(null)
    setRawPreviewAll(false)
    setListSearchKeyword('')
    setListOpen(true)
  }

  const openDetail = (group: PIGroupSummary, searchKeyword = '') => {
    setListSearchKeyword(searchKeyword)
    setListOpen(false)
    setRawPreviewAll(false)
    setRawPreviewGroup(group)
  }

  const closeRawPreview = () => {
    setRawPreviewGroup(null)
    setRawPreviewAll(false)
    setListOpen(false)
  }

  const backToList = () => {
    setRawPreviewGroup(null)
    setRawPreviewAll(false)
    setListOpen(true)
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="space-y-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-800">PI 数据</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-500">绿色为标准 PI 导入；新增表单内 Excel 导入支持字段匹配</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!readOnly ? (
              <>
                <button type="button" onClick={onImportStandardPI} className="card-btn bg-emerald-600 text-white hover:bg-emerald-700">
                  <FileSpreadsheet size={16} />
                  标准 PI 导入
                </button>
                <button type="button" onClick={() => setAddOpen(true)} className="card-btn bg-indigo-600 text-white hover:bg-indigo-700">
                  <Plus size={16} />
                  新增
                </button>
              </>
            ) : null}
            <button type="button" onClick={openView} className="card-btn bg-slate-700 text-white hover:bg-slate-800">
              <Eye size={16} />
              查看明细
            </button>
            <ExportModeMenu
              disabled={piHeaders.length === 0 && allPiLines.length === 0}
              onExport={(mode) => exportPIList(piHeaders, allPiLines, mode, exchangeRates)}
            />
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-3xl font-bold tabular-nums text-slate-700">{effectivePiCount}</div>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">
            {effectivePiCount === 0
              ? '点击「新增」录入 PI 或导入 Excel'
              : effectivePiCount > 1
              ? `${effectivePiCount} 个 PI · 当前 ${piLines.length} 行 · 共 ${totalLines} 行${
                  totalPiAmount > 0 ? ` · 总金额 ${formatMoney(totalPiAmount, piAmountCurrency)}` : ''
                } · 点击「查看明细」浏览原始数据`
              : activeHasData && (piHeader?.piNo?.trim() || piHeader?.fileName)
                ? `当前：${piHeader.piNo?.trim() || piHeader.fileName} · ${piLines.length} 行${
                    sumPILineAmounts(piLines) > 0
                      ? ` · ${formatMoney(sumPILineAmounts(piLines, exchangeRates), primaryCurrency([piHeader.currency, ...piLines.map((l) => l.currency)], 'CNY'))}`
                      : ''
                  } · 点击「查看明细」浏览原始数据`
                : '点击「新增」录入 PI 或导入 Excel'}
          </p>
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="新增 PI" wide>
        <AddPIForm
          onSaved={() => setAddOpen(false)}
          onImportStandardPI={onImportStandardPI}
          onImportStandardCI={onImportStandardCI}
          onImportExcel={() => {
            setAddOpen(false)
            onImportExcel()
          }}
          onImportImage={() => {
            setAddOpen(false)
            onImportImage()
          }}
        />
      </Modal>

      <PIListModal
        open={listOpen}
        groups={groups}
        piHeaders={piHeaders}
        allPiLines={allPiLines}
        totalLines={totalLines}
        onClose={() => setListOpen(false)}
        onSelect={openDetail}
        onViewAllRaw={() => {
          setListOpen(false)
          setRawPreviewGroup(null)
          setRawPreviewAll(true)
        }}
      />

      {(rawPreviewGroup || rawPreviewAll) && (
        <PIRawPreviewModal
          open
          readOnly={readOnly}
          group={rawPreviewAll ? null : rawPreviewGroup}
          showBack
          initialLineSearch={rawPreviewAll ? '' : listSearchKeyword}
          onBack={backToList}
          onClose={closeRawPreview}
          onImportExcel={onImportExcel}
          onImportImage={onImportImage}
        />
      )}
    </>
  )
}

function piHeaderMatchesSearch(group: PIGroupSummary, q: string): boolean {
  return (
    group.label.toLowerCase().includes(q) ||
    group.supplierName.toLowerCase().includes(q) ||
    group.piDate.toLowerCase().includes(q)
  )
}

function matchedLineAmount(line: PILine): number {
  const qty = Number(line.quantity) || 0
  const price = Number(line.unitPrice) || 0
  const amount = Number(line.totalAmount) || 0
  return roundMoney(amount > 0 ? amount : qty * price)
}

function formatMatchedUnitPrices(prices: number[]): string {
  if (prices.length === 0) return '—'
  if (prices.length === 1) return formatDecimal(prices[0])
  if (prices.length === 2) return prices.map((p) => formatDecimal(p)).join(' / ')
  return `多价格：${prices.map((p) => formatDecimal(p)).join('、')}`
}

interface PIListRowStats {
  group: PIGroupSummary
  matchedLines: PILine[]
  matchedQty: number
  matchedPrices: number[]
  matchedAmount: number
  matchedVariance: ProductPriceVariance | null
  matchedPriceRow: ProductPriceVariance['rows'][number] | null
  varianceCount: number
}

function buildPIListRows(
  groups: PIGroupSummary[],
  searchKeyword: string,
  varianceMap: Map<string, ProductPriceVariance>,
): PIListRowStats[] {
  const q = searchKeyword.trim().toLowerCase()
  const hasSearch = q.length > 0

  return groups
    .map((group) => {
      const matchedLines = hasSearch ? group.rows.filter((line) => piLineMatchesKeyword(line, q)) : []
      const matchedQty = matchedLines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0)
      const matchedPrices = Array.from(
        new Set(
          matchedLines
            .map((line) => Number(line.unitPrice) || 0)
            .filter((price) => price > 0)
            .map((price) => roundMoney(price)),
        ),
      ).sort((a, b) => a - b)
      const matchedAmount = matchedLines.reduce((sum, line) => sum + matchedLineAmount(line), 0)
      const varianceCount = countVarianceProductsInPi(group.id, varianceMap)

      const matchedProductKeys = Array.from(new Set(matchedLines.map((line) => piLineProductKey(line))))
      const matchedVariance =
        matchedProductKeys.length === 1 ? varianceMap.get(matchedProductKeys[0]) ?? null : null
      const matchedPriceRow =
        matchedVariance?.rows.find((row) => row.piId === group.id) ??
        (matchedProductKeys.length === 1
          ? varianceMap.get(matchedProductKeys[0])?.rows.find((row) => row.piId === group.id) ?? null
          : null)

      return {
        group,
        matchedLines,
        matchedQty,
        matchedPrices,
        matchedAmount,
        matchedVariance,
        matchedPriceRow,
        varianceCount,
      }
    })
    .filter((row) => {
      if (!hasSearch) return true
      if (row.matchedLines.length > 0) return true
      return piHeaderMatchesSearch(row.group, q)
    })
}

function PriceStatusBadge({
  variance,
  priceRow,
  onViewDetail,
}: {
  variance: ProductPriceVariance | null
  priceRow: ProductPriceVariance['rows'][number] | null
  onViewDetail?: () => void
}) {
  if (!variance || !priceRow) return <span className="text-slate-400">—</span>

  if (priceRow.samePiMultiPrice) {
    return (
      <button
        type="button"
        onClick={onViewDetail}
        className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-200"
      >
        同 PI 多价格
      </button>
    )
  }

  if (variance.hasVariance) {
    return (
      <button
        type="button"
        onClick={onViewDetail}
        className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-700 hover:bg-rose-200"
      >
        价格不一致
      </button>
    )
  }

  return (
    <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
      价格一致
    </span>
  )
}

type PIListTab = 'list' | 'variance'

function PIListModal({
  open,
  groups,
  piHeaders,
  allPiLines,
  totalLines,
  onClose,
  onSelect,
  onViewAllRaw,
}: {
  open: boolean
  groups: PIGroupSummary[]
  piHeaders: PIHeader[]
  allPiLines: PILine[]
  totalLines: number
  onClose: () => void
  onSelect: (group: PIGroupSummary, searchKeyword: string) => void
  onViewAllRaw: () => void
}) {
  const [activeTab, setActiveTab] = useState<PIListTab>('list')
  const [search, setSearch] = useState('')
  const [varianceOnly, setVarianceOnly] = useState(false)
  const [variancePiFilter, setVariancePiFilter] = useState<{ piId: string; piNo: string } | null>(null)
  const [varianceKeyword, setVarianceKeyword] = useState('')

  useEffect(() => {
    if (!open) {
      setActiveTab('list')
      setSearch('')
      setVarianceOnly(false)
      setVariancePiFilter(null)
      setVarianceKeyword('')
    }
  }, [open])

  const searchKeyword = search.trim()
  const hasSearch = searchKeyword.length > 0

  const varianceMap = useMemo(
    () => buildProductPriceVarianceMap(piHeaders, allPiLines),
    [piHeaders, allPiLines],
  )

  const varianceList = useMemo(
    () => getProductPriceVarianceList(piHeaders, allPiLines),
    [piHeaders, allPiLines],
  )

  const globalVarianceCount = useMemo(() => countGlobalVarianceProducts(varianceMap), [varianceMap])

  const piRows = useMemo(
    () => buildPIListRows(groups, search, varianceMap),
    [groups, search, varianceMap],
  )

  const searchVariances = useMemo(() => {
    if (!hasSearch) return []
    return [...varianceMap.values()].filter(
      (variance) =>
        varianceMatchesKeyword(variance, searchKeyword) ||
        variance.rows.some((row) =>
          groups
            .find((g) => g.id === row.piId)
            ?.rows.some((line) => piLineMatchesKeyword(line, searchKeyword)),
        ),
    )
  }, [varianceMap, hasSearch, searchKeyword, groups])

  const primarySearchVariance = searchVariances.length === 1 ? searchVariances[0] : null

  const displayedRows = useMemo(() => {
    if (!varianceOnly) return piRows
    if (hasSearch) {
      return piRows.filter((row) => row.matchedVariance?.hasVariance || row.matchedPriceRow?.samePiMultiPrice)
    }
    return piRows.filter((row) => row.varianceCount > 0)
  }, [piRows, varianceOnly, hasSearch])

  const colSpan = hasSearch ? 9 : 6

  const statsText = hasSearch
    ? primarySearchVariance
      ? `当前产品在 ${primarySearchVariance.rows.length} 个 PI 中出现，发现 ${primarySearchVariance.uniquePrices.length} 个不同价格`
      : searchVariances.length > 1
        ? `匹配到 ${searchVariances.length} 个产品，其中 ${searchVariances.filter((v) => v.hasVariance).length} 个存在 PI 间价格差异`
        : piRows.some((row) => row.matchedLines.length > 0)
          ? `匹配 ${displayedRows.length} 个 PI`
          : `匹配 ${displayedRows.length} 个 PI（按 PI 头信息）`
    : globalVarianceCount > 0
      ? `发现 ${globalVarianceCount} 个产品存在 PI 间价格差异`
      : '暂未发现跨 PI 价格差异'

  const openVarianceDetail = (options?: { piId?: string; piNo?: string; keyword?: string }) => {
    setVariancePiFilter(
      options?.piId && options?.piNo ? { piId: options.piId, piNo: options.piNo } : null,
    )
    setVarianceKeyword(options?.keyword ?? '')
    setActiveTab('variance')
  }

  return (
    <Modal open={open} onClose={onClose} title="PI 列表" wide>
      <div className="mb-3 flex border-b border-slate-200">
        <button
          type="button"
          onClick={() => setActiveTab('list')}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            activeTab === 'list'
              ? 'border-indigo-600 text-indigo-700'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          PI 列表
        </button>
        <button
          type="button"
          onClick={() => openVarianceDetail()}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            activeTab === 'variance'
              ? 'border-indigo-600 text-indigo-700'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          价格差异明细
          {globalVarianceCount > 0 ? (
            <span className="ml-1.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-xs text-rose-700">
              {globalVarianceCount}
            </span>
          ) : null}
        </button>
      </div>

      {activeTab === 'list' ? (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <input
              type="search"
              placeholder="搜索 PI 号 / 供应商 / 日期 / SKU / 产品编号..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="min-w-[200px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => setVarianceOnly((v) => !v)}
              className={`rounded-lg border px-3 py-2 text-sm ${
                varianceOnly
                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              只看价格不一致
            </button>
            {groups.length > 1 && (
              <button
                type="button"
                onClick={onViewAllRaw}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
              >
                全部原始数据
              </button>
            )}
          </div>

          <div
            className={`mb-3 rounded-lg border px-3 py-2 text-sm ${
              globalVarianceCount > 0 || (primarySearchVariance?.hasVariance ?? false)
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            {statsText}
            {!hasSearch && globalVarianceCount > 0 ? (
              <span className="ml-2 text-amber-700">· 价格异常：{globalVarianceCount} 个产品</span>
            ) : null}
            {globalVarianceCount > 0 || primarySearchVariance?.hasVariance ? (
              <button
                type="button"
                onClick={() =>
                  openVarianceDetail({
                    keyword: primarySearchVariance
                      ? varianceProductLabel(primarySearchVariance)
                      : hasSearch
                        ? searchKeyword
                        : undefined,
                  })
                }
                className="ml-3 text-indigo-600 hover:underline"
              >
                查看价格异常明细
              </button>
            ) : null}
          </div>

          {groups.length === 0 ? (
            <p className="py-12 text-center text-slate-400">暂无 PI，请点击「新增」或导入 Excel</p>
          ) : (
            <ScrollableTable maxHeightClass="max-h-[60vh]">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
                  <tr>
                    <th className="px-3 py-2 font-medium">PI 号</th>
                    <th className="px-3 py-2 font-medium">PI 日期</th>
                    <th className="px-3 py-2 font-medium">供应商</th>
                    {hasSearch ? (
                      <>
                        <th className="px-3 py-2 font-medium">该产品数量</th>
                        <th className="px-3 py-2 font-medium">单价</th>
                        <th className="px-3 py-2 font-medium">该产品金额</th>
                        <th className="px-3 py-2 font-medium">价格状态</th>
                      </>
                    ) : null}
                    <th className="px-3 py-2 font-medium">明细行数</th>
                    {!hasSearch ? <th className="px-3 py-2 font-medium">价格异常</th> : null}
                    <th className="px-3 py-2 font-medium">{hasSearch ? 'PI 总金额' : '总金额'}</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedRows.length === 0 ? (
                    <tr>
                      <td colSpan={colSpan} className="py-8 text-center text-slate-400">
                        无匹配结果
                      </td>
                    </tr>
                  ) : (
                    displayedRows.map(
                      ({
                        group,
                        matchedLines,
                        matchedQty,
                        matchedPrices,
                        matchedAmount,
                        matchedVariance,
                        matchedPriceRow,
                        varianceCount,
                      }) => {
                        const priceDisplay = matchedPriceRow?.priceDisplay ?? formatMatchedUnitPrices(matchedPrices)
                        const comparePrice = matchedPriceRow
                          ? matchedPriceRow.samePiMultiPrice
                            ? matchedPriceRow.unitPrices[0]
                            : matchedPriceRow.unitPrice
                          : matchedPrices[0]
                        const priceClass =
                          matchedPriceRow?.samePiMultiPrice
                            ? 'text-amber-700'
                            : matchedVariance?.hasVariance &&
                                matchedVariance.basePrice > 0 &&
                                comparePrice != null &&
                                normalizeUnitPrice(comparePrice) !== normalizeUnitPrice(matchedVariance.basePrice)
                              ? comparePrice > matchedVariance.basePrice
                                ? 'text-rose-600'
                                : 'text-emerald-700'
                              : 'text-slate-800'

                        return (
                          <tr key={group.id} className="border-t border-slate-100 hover:bg-slate-50/80">
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                onClick={() => onSelect(group, searchKeyword)}
                                className="font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                              >
                                {group.label}
                              </button>
                            </td>
                            <td className="px-3 py-2 tabular-nums">{group.piDate}</td>
                            <td className="px-3 py-2">{group.supplierName}</td>
                            {hasSearch ? (
                              <>
                                <td className="px-3 py-2 tabular-nums">
                                  {matchedLines.length > 0 ? (
                                    <div>
                                      <div>{formatDecimal(matchedQty, 0)}</div>
                                      {matchedLines.length > 1 ? (
                                        <div className="text-xs text-slate-500">共 {matchedLines.length} 行</div>
                                      ) : null}
                                    </div>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className={`px-3 py-2 tabular-nums font-medium ${priceClass}`}>
                                  {matchedLines.length > 0 ? (
                                    <div>
                                      <div>{priceDisplay}</div>
                                      {matchedVariance && comparePrice != null
                                        ? formatPriceDiffArrow(comparePrice, matchedVariance.basePrice) && (
                                            <div className="text-xs">
                                              {formatPriceDiffArrow(comparePrice, matchedVariance.basePrice)}
                                            </div>
                                          )
                                        : null}
                                    </div>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className="px-3 py-2 tabular-nums font-medium text-slate-800">
                                  {matchedLines.length > 0
                                    ? matchedAmount > 0
                                      ? formatMoney(matchedAmount, group.currency)
                                      : '—'
                                    : '—'}
                                </td>
                                <td className="px-3 py-2">
                                  {matchedLines.length > 0 ? (
                                    <PriceStatusBadge
                                      variance={matchedVariance}
                                      priceRow={matchedPriceRow}
                                      onViewDetail={
                                        matchedVariance
                                          ? () =>
                                              openVarianceDetail({
                                                keyword: varianceProductLabel(matchedVariance),
                                              })
                                          : undefined
                                      }
                                    />
                                  ) : (
                                    '—'
                                  )}
                                </td>
                              </>
                            ) : null}
                            <td className="px-3 py-2 tabular-nums">{group.lineCount}</td>
                            {!hasSearch ? (
                              <td className="px-3 py-2">
                                {varianceCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openVarianceDetail({ piId: group.id, piNo: group.label })
                                    }
                                    className="text-rose-600 hover:underline"
                                  >
                                    {varianceCount} 个产品价格异常
                                  </button>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                            ) : null}
                            <td className="px-3 py-2 tabular-nums font-medium text-slate-800">
                              {group.totalAmount > 0 ? formatMoney(group.totalAmount, group.currency) : '—'}
                            </td>
                          </tr>
                        )
                      },
                    )
                  )}
                </tbody>
              </table>
            </ScrollableTable>
          )}

          <p className="mt-3 text-xs text-slate-500">
            共 {displayedRows.length} 个 PI{search ? ` / 总计 ${groups.length} 个` : ''} · {totalLines} 行明细 ·
            点击 PI 号查看原始数据
          </p>
        </>
      ) : (
        <PIPriceVarianceDetailView
          key={`${variancePiFilter?.piId ?? ''}-${varianceKeyword}`}
          varianceList={varianceList}
          initialKeyword={varianceKeyword}
          initialPiId={variancePiFilter?.piId}
          initialPiNo={variancePiFilter?.piNo}
        />
      )}
    </Modal>
  )
}

function PIHeaderEditPanel({
  group,
  readOnly = false,
}: {
  group: PIGroupSummary
  readOnly?: boolean
}) {
  const { updatePIHeaderById } = useWorkbench()
  const [form, setForm] = useState({
    piNo: group.header.piNo ?? '',
    piDate: group.header.piDate?.slice(0, 10) ?? '',
    supplierName: group.header.supplierName ?? '',
    remark: group.header.remark ?? '',
  })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setForm({
      piNo: group.header.piNo ?? '',
      piDate: group.header.piDate?.slice(0, 10) ?? '',
      supplierName: group.header.supplierName ?? '',
      remark: group.header.remark ?? '',
    })
  }, [group.id, group.header.piNo, group.header.piDate, group.header.supplierName, group.header.remark])

  const saveHeader = async () => {
    setSaving(true)
    try {
      await updatePIHeaderById(group.id, {
        piNo: form.piNo,
        piDate: form.piDate,
        supplierName: form.supplierName,
        currency: group.header.currency,
        remark: form.remark,
      })
      window.alert('PI 信息已保存')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mb-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2">
      <label className="block text-sm">
        <span className="mb-1 block text-slate-600">PI 日期</span>
        <input
          type="date"
          value={form.piDate}
          onChange={(e) => setForm((prev) => ({ ...prev, piDate: e.target.value }))}
          disabled={readOnly}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-slate-600">PI 号</span>
        <input
          type="text"
          value={form.piNo}
          onChange={(e) => setForm((prev) => ({ ...prev, piNo: e.target.value }))}
          disabled={readOnly}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
        />
      </label>
      <label className="block text-sm md:col-span-2">
        <span className="mb-1 block text-slate-600">供应商</span>
        <input
          type="text"
          value={form.supplierName}
          onChange={(e) => setForm((prev) => ({ ...prev, supplierName: e.target.value }))}
          disabled={readOnly}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
        />
      </label>
      <label className="block text-sm md:col-span-2">
        <span className="mb-1 block text-slate-600">备注</span>
        <textarea
          value={form.remark}
          onChange={(e) => setForm((prev) => ({ ...prev, remark: e.target.value }))}
          disabled={readOnly}
          rows={2}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 disabled:bg-slate-100"
        />
      </label>
      {!readOnly ? (
        <div className="md:col-span-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveHeader()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {saving ? '保存中…' : '保存 PI 信息'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

function PIRawPreviewModal({
  open,
  readOnly = false,
  group,
  showBack,
  initialLineSearch = '',
  onBack,
  onClose,
  onImportExcel,
  onImportImage,
}: {
  open: boolean
  readOnly?: boolean
  group: PIGroupSummary | null
  showBack: boolean
  initialLineSearch?: string
  onBack: () => void
  onClose: () => void
  onImportExcel: () => void
  onImportImage: () => void
}) {
  const { switchPI, piHeaders } = useWorkbench()
  const isAll = !group
  const title = isAll ? 'PI 原始数据预览（全部）' : `PI 原始数据 · ${group.label}`
  const liveGroup = useMemo(() => {
    if (!group) return null
    const header = piHeaders.find((h) => h.id === group.id) ?? group.header
    return { ...group, header, piDate: header.piDate || '—', supplierName: header.supplierName?.trim() || '—' }
  }, [group, piHeaders])

  useEffect(() => {
    if (!open || isAll || !group) return
    void switchPI(group.id)
  }, [open, isAll, group, switchPI])

  return (
    <Modal open={open} onClose={onClose} title={title} wide>
      {!isAll && liveGroup && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
            <div>
              日期：<span className="font-medium text-slate-800">{liveGroup.piDate}</span>
              <span className="mx-2 text-slate-300">|</span>
              供应商：{liveGroup.supplierName}
              <span className="mx-2 text-slate-300">|</span>
              共 {liveGroup.lineCount} 行
              {liveGroup.totalAmount > 0 && (
                <>
                  <span className="mx-2 text-slate-300">|</span>
                  总金额 {formatMoney(liveGroup.totalAmount, liveGroup.currency)}
                </>
              )}
            </div>
            {showBack && (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1 text-indigo-600 hover:underline"
              >
                <ChevronLeft size={16} />
                返回 PI 列表
              </button>
            )}
          </div>
          <PIHeaderEditPanel group={liveGroup} readOnly={readOnly} />
        </>
      )}

      {isAll && showBack && (
        <div className="mb-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline"
          >
            <ChevronLeft size={16} />
            返回 PI 列表
          </button>
        </div>
      )}

      <PILinesTable
        embedded
        readOnly={readOnly}
        hideImportActions={readOnly}
        initialPiFilter={isAll ? 'all' : group.id}
        initialSearch={initialLineSearch}
        onImportExcel={onImportExcel}
        onImportImage={onImportImage}
      />
    </Modal>
  )
}
