import { useCallback, useMemo, useState } from 'react'
import { CheckCircle2, Filter, ImageIcon, Link2, RefreshCw, Search } from 'lucide-react'
import type { DataSourceType, PIHeader, PILine, ProductMaster } from '../types'
import { catalogSize, piImageImportCatalogSize } from '../lib/catalogMatch'
import { normalizeMatchKey } from '../lib/utils'
import {
  getImageImportHint,
  imageItemsToRows,
  shouldSkipImageForExistingProduct,
  shouldSkipImageForPIImport,
  isImageItemMatched,
  isImageItemUnmatched,
  MATCH_STATUS_COLORS,
  MATCH_STATUS_LABELS,
  processImageFiles,
  rematchImageItem,
  type ImageImportItem,
  type ImageImportProgress,
  type ImageMatchOptions,
} from '../lib/imageImport'
import { blobUrlsToDataUrls, revokeObjectUrls } from '../lib/parallel'
import { Modal } from './Modal'
import { Btn } from './DataCard'
import { ImagePreview } from './ImagePreview'
import { ImportProgressBar } from './ImportProgressBar'

type Step = 'upload' | 'match' | 'confirm'

interface ImageImportWizardProps {
  open: boolean
  onClose: () => void
  sourceType: DataSourceType
  products: ProductMaster[]
  /** 全部 PI 明细行（图片导入匹配用） */
  allPiLines?: PILine[]
  piHeaders?: PIHeader[]
  currentPiId?: string
  onConfirm: (
    rows: Record<string, string | number>[],
    meta: { fileName: string; fileType: 'image'; images: string[] },
  ) => void
}

export function ImageImportWizard({
  open,
  onClose,
  sourceType,
  products,
  allPiLines = [],
  piHeaders = [],
  currentPiId,
  onConfirm,
}: ImageImportWizardProps) {
  const isPiImport = sourceType === 'pi'

  const piNoById = useMemo(
    () => new Map(piHeaders.map((h) => [h.id, h.piNo || h.id])),
    [piHeaders],
  )

  const matchOptions: ImageMatchOptions = useMemo(
    () =>
      isPiImport
        ? { piLines: allPiLines, products, matchTarget: 'pi', preferredPiId: currentPiId }
        : { products, matchTarget: 'catalog' },
    [isPiImport, allPiLines, products, currentPiId],
  )

  const [step, setStep] = useState<Step>('upload')
  const [items, setItems] = useState<ImageImportItem[]>([])
  const [loading, setLoading] = useState(false)
  const [progress, setProgress] = useState<ImageImportProgress | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [fileByItemId, setFileByItemId] = useState<Map<string, File>>(new Map())
  const [confirming, setConfirming] = useState(false)
  const [unmatchedOnly, setUnmatchedOnly] = useState(false)

  const revokeAllPreviewUrls = useCallback((list: ImageImportItem[]) => {
    revokeObjectUrls(list.map((i) => i.imageUrl))
  }, [])

  const reset = () => {
    revokeAllPreviewUrls(items)
    setStep('upload')
    setItems([])
    setSelectedId(null)
    setProgress(null)
    setFileByItemId(new Map())
    setConfirming(false)
    setUnmatchedOnly(false)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const catalogCount = isPiImport
    ? piImageImportCatalogSize(products, allPiLines, currentPiId)
    : catalogSize(products, [], [])

  const handleUpload = async (files: FileList) => {
    const fileList = Array.from(files)
    setLoading(true)
    setProgress({
      phase: 'reading',
      currentIndex: 0,
      total: fileList.length,
      fileName: fileList[0]?.name ?? '',
      percent: 0,
    })
    try {
      const { items: result, fileByItemId: fileMap } = await processImageFiles(
        fileList,
        matchOptions,
        setProgress,
      )
      setItems(result)
      setFileByItemId(fileMap)
      setSelectedId(result[0]?.id ?? null)
      setStep('match')
    } finally {
      setLoading(false)
      setTimeout(() => setProgress(null), 600)
    }
  }

  const updateItem = useCallback(
    (id: string, patch: Partial<ImageImportItem>, rematch = false) => {
      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== id) return item
          const updated = { ...item, ...patch }
          return rematch ? rematchImageItem(updated, matchOptions) : updated
        }),
      )
    },
    [matchOptions],
  )

  const rematchAll = () => {
    setItems((prev) => prev.map((item) => rematchImageItem(item, matchOptions)))
  }

  const bindToPILine = (itemId: string, line: PILine) => {
    const piNo = piNoById.get(line.piId)
    updateItem(itemId, {
      sku: line.sku,
      productCode: line.productCode,
      productName: line.productName,
      supplierProductNo: line.supplierProductNo,
      quantity: String(line.quantity || ''),
      unitPrice: String(line.unitPrice || ''),
      totalAmount: String(line.totalAmount || ''),
      currency: line.currency,
      deliveryDate: line.deliveryDate ?? '',
      packingInfo: line.packingInfo ?? '',
      matchStatus: 'manual',
      matchLabel: piNo
        ? `手动绑定 PI ${piNo} 行 ${line.rowNo}: ${line.productCode || line.sku}`
        : `手动绑定 PI 行 ${line.rowNo}: ${line.productCode || line.sku}`,
      matchedPILineId: line.id,
      matchSource: 'pi',
      matchedProductId: undefined,
      matchedDemandId: undefined,
      matchedInventoryId: undefined,
      uncertainFields: [],
    })
  }

  const bindToProduct = (itemId: string, product: ProductMaster) => {
    updateItem(itemId, {
      sku: product.sku,
      productCode: product.productCode,
      productName: product.productName,
      supplierProductNo: product.supplierProductNo,
      matchStatus: 'manual',
      matchLabel: `手动绑定产品明细: ${product.sku || product.productCode}`,
      matchedProductId: product.id,
      matchedPILineId: undefined,
      matchSource: 'product',
      uncertainFields: [],
    })
  }

  const selected = items.find((i) => i.id === selectedId)
  const matchedCount = items.filter(isImageItemMatched).length
  const unmatchedCount = items.filter(isImageItemUnmatched).length
  const visibleItems = unmatchedOnly ? items.filter(isImageItemUnmatched) : items

  const bindPiCandidates = useMemo(() => {
    if (!isPiImport) return []
    const needle = normalizeMatchKey(selected?.productCode || selected?.sku || '')
    if (needle) {
      const matched = allPiLines.filter(
        (line) =>
          normalizeMatchKey(line.productCode) === needle || normalizeMatchKey(line.sku) === needle,
      )
      if (matched.length) return matched.slice(0, 100)
    }
    return allPiLines.slice(0, 100)
  }, [isPiImport, allPiLines, selected?.productCode, selected?.sku])

  const toggleUnmatchedOnly = () => {
    setUnmatchedOnly((prev) => {
      const next = !prev
      if (next) {
        const first = items.find(isImageItemUnmatched)
        if (first) setSelectedId(first.id)
      }
      return next
    })
  }

  const handleConfirm = async () => {
    setConfirming(true)
    setProgress({ phase: 'reading', currentIndex: 0, total: items.length, fileName: '准备写入...', percent: 0 })

    try {
      const blobPairs = items
        .filter((i) => i.imageUrl.startsWith('blob:'))
        .map((i) => ({ blobUrl: i.imageUrl, file: fileByItemId.get(i.id)! }))
        .filter((p) => p.file)

      const dataUrlMap =
        blobPairs.length > 0 ? await blobUrlsToDataUrls(blobPairs, 12) : new Map<string, string>()

      const finalItems = items.map((item) => ({
        ...item,
        imageUrl: dataUrlMap.get(item.imageUrl) ?? item.imageUrl,
      }))

      const importItems =
        sourceType === 'product'
          ? finalItems.filter(
              (item) =>
                isImageItemMatched(item) && !shouldSkipImageForExistingProduct(item, products),
            )
          : sourceType === 'pi'
            ? finalItems.filter(
                (item) =>
                  isImageItemMatched(item) && !shouldSkipImageForPIImport(item, allPiLines, products),
              )
            : finalItems.filter(isImageItemMatched)
      const skippedUnmatched = finalItems.length - finalItems.filter(isImageItemMatched).length
      const skippedHasImage =
        sourceType === 'product'
          ? finalItems.filter(isImageItemMatched).length - importItems.length
          : sourceType === 'pi'
            ? finalItems.filter(isImageItemMatched).length - importItems.length
            : 0

      const rows = imageItemsToRows(importItems)
      onConfirm(rows, {
        fileName: `image-import-${importItems.length}items`,
        fileType: 'image',
        images: importItems.map((i) => i.imageUrl),
      })
      if (skippedHasImage > 0 || skippedUnmatched > 0) {
        const parts: string[] = []
        if (skippedUnmatched > 0) parts.push(`${skippedUnmatched} 张未匹配已跳过`)
        if (skippedHasImage > 0) {
          parts.push(
            isPiImport
              ? `${skippedHasImage} 张已跳过（PI 明细或产品已有图片）`
              : `${skippedHasImage} 张已跳过（产品已有图片）`,
          )
        }
        window.alert(parts.join('；'))
      }
      revokeAllPreviewUrls(items)
      setItems([])
      setFileByItemId(new Map())
      setStep('upload')
      setSelectedId(null)
      setProgress(null)
      onClose()
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={loading || confirming ? undefined : handleClose}
      title={isPiImport ? '图片导入 — 匹配全部 PI / 产品明细' : '图片导入 — SKU / 产品编号匹配'}
      wide
    >
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {(['upload', 'match', 'confirm'] as Step[]).map((s, i) => (
          <span
            key={s}
            className={`rounded-full px-3 py-1 ${step === s ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'}`}
          >
            {i + 1}. {s === 'upload' ? '上传图片' : s === 'match' ? 'SKU匹配' : '确认导入'}
          </span>
        ))}
      </div>

      <p className="mb-4 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">
        {getImageImportHint(sourceType, catalogCount)}
      </p>

      {step === 'upload' && (
        <div className="space-y-4">
          {!loading ? (
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-blue-300 bg-blue-50/50 px-6 py-12 transition hover:bg-blue-50">
              <ImageIcon size={40} className="mb-3 text-blue-500" />
              <span className="font-medium text-slate-700">点击或拖拽上传图片</span>
              <span className="mt-1 text-xs text-slate-500">支持多图，每张图独立识别 SKU / 产品编号</span>
              <input
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => e.target.files?.length && handleUpload(e.target.files)}
              />
            </label>
          ) : (
            <div className="space-y-4 py-4">
              <div className="flex flex-col items-center">
                <RefreshCw size={32} className="mb-3 animate-spin text-blue-500" />
                <p className="text-sm font-medium text-slate-700">正在处理图片，请稍候...</p>
              </div>
              {progress && <ImportProgressBar progress={progress} />}
            </div>
          )}
        </div>
      )}

      {step === 'match' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-slate-600">
              共 <strong>{items.length}</strong> 张图片，已匹配{' '}
              <strong className="text-green-600">{matchedCount}</strong> 项
              {unmatchedCount > 0 && (
                <span className="ml-2 text-amber-600">
                  · 未匹配 <strong>{unmatchedCount}</strong> 项
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Btn
                variant={unmatchedOnly ? 'primary' : 'secondary'}
                onClick={toggleUnmatchedOnly}
                disabled={unmatchedCount === 0}
              >
                <span className="inline-flex items-center gap-1">
                  <Filter size={14} />
                  {unmatchedOnly ? '显示全部' : `仅未匹配 (${unmatchedCount})`}
                </span>
              </Btn>
              <Btn variant="secondary" onClick={rematchAll}>
                <span className="inline-flex items-center gap-1">
                  <RefreshCw size={14} /> 重新匹配
                </span>
              </Btn>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* 左侧：图片列表 */}
            <div className="max-h-[420px] space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-2">
              {visibleItems.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-400">
                  {unmatchedOnly ? '没有未匹配项，可点击「显示全部」查看' : '暂无图片'}
                </p>
              ) : (
                visibleItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`flex w-full items-center gap-3 rounded-lg p-2 text-left transition ${
                    selectedId === item.id ? 'bg-blue-50 ring-2 ring-blue-300' : 'hover:bg-slate-50'
                  }`}
                >
                  <ImagePreview src={item.imageUrl} alt={item.productName} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-slate-800">
                      {item.sku || item.productCode || item.imageName}
                    </div>
                    <div className="truncate text-xs text-slate-500">{item.productName}</div>
                    <span className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] ring-1 ${MATCH_STATUS_COLORS[item.matchStatus]}`}>
                      {MATCH_STATUS_LABELS[item.matchStatus]}
                      {item.matchSource && (item.matchStatus === 'sku_matched' || item.matchStatus === 'code_matched') && (
                        <span className="ml-1 opacity-75">
                          ·{' '}
                          {item.matchSource === 'pi'
                            ? 'PI 明细'
                            : item.matchSource === 'product'
                              ? '产品明细'
                              : item.matchSource === 'demand'
                                ? '下单需求'
                                : '库存'}
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              ))
              )}
            </div>

            {/* 右侧：SKU 匹配详情 */}
            {selected && (
              <div className="rounded-lg border border-slate-200 p-4">
                <div className="mb-4 flex gap-4">
                  <ImagePreview src={selected.imageUrl} alt={selected.productName} size="lg" />
                  <div className="flex-1">
                    <h4 className="font-semibold text-slate-800">{selected.imageName}</h4>
                    <p className="mt-1 text-xs text-slate-500">以 SKU / 产品编号为主键匹配，产品名称仅作参考</p>
                  </div>
                </div>

                <div className="mb-4 grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="font-medium text-indigo-700">
                      SKU <span className="text-red-500">*</span>
                    </span>
                    <input
                      value={selected.sku}
                      onChange={(e) => updateItem(selected.id, { sku: e.target.value }, true)}
                      className={`rounded border px-2 py-1.5 ${selected.uncertainFields.includes('sku') ? 'border-red-300 bg-red-50' : 'border-slate-300'}`}
                      placeholder="优先匹配字段"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="font-medium text-indigo-700">
                      产品编号 <span className="text-red-500">*</span>
                    </span>
                    <input
                      value={selected.productCode}
                      onChange={(e) => updateItem(selected.id, { productCode: e.target.value }, true)}
                      className={`rounded border px-2 py-1.5 ${selected.uncertainFields.includes('productCode') ? 'border-red-300 bg-red-50' : 'border-slate-300'}`}
                      placeholder="次优先匹配字段"
                    />
                  </label>
                </div>

                <div className={`mb-4 rounded-lg px-3 py-2 text-sm ring-1 ${MATCH_STATUS_COLORS[selected.matchStatus]}`}>
                  <div className="flex items-center gap-2">
                    {selected.matchStatus === 'sku_matched' || selected.matchStatus === 'code_matched' ? (
                      <CheckCircle2 size={16} />
                    ) : (
                      <Search size={16} />
                    )}
                    {selected.matchLabel}
                  </div>
                </div>

                {(selected.matchStatus === 'unmatched' || selected.matchStatus === 'pending') && (
                  <div className="space-y-2">
                    {isPiImport ? (
                      <>
                        <div className="flex items-center gap-1 text-xs font-medium text-slate-600">
                          <Link2 size={12} /> 从全部 PI 明细手动选择（SKU / 产品编号匹配）
                        </div>
                        <div className="max-h-48 space-y-1 overflow-y-auto rounded border p-2">
                          {allPiLines.length === 0 ? (
                            <p className="text-xs text-slate-400">暂无 PI 明细，请先导入 PI Excel</p>
                          ) : (
                            bindPiCandidates.map((line) => (
                              <button
                                key={line.id}
                                type="button"
                                onClick={() => bindToPILine(selected.id, line)}
                                className="flex w-full items-center justify-between rounded px-2 py-1 text-xs hover:bg-indigo-50"
                              >
                                <span>
                                  {piNoById.get(line.piId) ? (
                                    <span className="text-indigo-600">{piNoById.get(line.piId)} · </span>
                                  ) : null}
                                  行{line.rowNo} · <strong>{line.productCode || line.sku || '—'}</strong> ·{' '}
                                  {line.productName}
                                  {line.productImage ? (
                                    <span className="ml-1 text-slate-400">（已有图）</span>
                                  ) : null}
                                </span>
                                <span className="text-indigo-600">绑定</span>
                              </button>
                            ))
                          )}
                        </div>
                        {allPiLines.length > bindPiCandidates.length && (
                          <p className="text-[10px] text-slate-400">
                            列表已按 SKU / 编号筛选，共 {bindPiCandidates.length} 条候选
                          </p>
                        )}
                        <div className="flex items-center gap-1 text-xs font-medium text-slate-600">
                          <Link2 size={12} /> 或从产品明细手动选择（SKU / 产品编号匹配）
                        </div>
                        <div className="max-h-32 space-y-1 overflow-y-auto rounded border p-2">
                          {products.length === 0 ? (
                            <p className="text-xs text-slate-400">暂无产品明细</p>
                          ) : (
                            products.slice(0, 20).map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => bindToProduct(selected.id, p)}
                                className="flex w-full items-center justify-between rounded px-2 py-1 text-xs hover:bg-indigo-50"
                              >
                                <span>
                                  <strong>{p.sku || p.productCode || '—'}</strong> · {p.productName}
                                  {p.productImage ? (
                                    <span className="ml-1 text-slate-400">（已有图）</span>
                                  ) : null}
                                </span>
                                <span className="text-indigo-600">绑定</span>
                              </button>
                            ))
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                    <div className="flex items-center gap-1 text-xs font-medium text-slate-600">
                      <Link2 size={12} /> 从产品明细手动选择（SKU / 编号匹配）
                    </div>
                    <div className="max-h-32 space-y-1 overflow-y-auto rounded border p-2">
                      {products.length === 0 ? (
                        <p className="text-xs text-slate-400">暂无产品明细，请先导入产品主数据</p>
                      ) : (
                        products.slice(0, 20).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => bindToProduct(selected.id, p)}
                            className="flex w-full items-center justify-between rounded px-2 py-1 text-xs hover:bg-indigo-50"
                          >
                            <span>
                              <strong>{p.sku}</strong> | {p.productCode} | {p.productName}
                            </span>
                            <span className="text-indigo-600">绑定</span>
                          </button>
                        ))
                      )}
                    </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <Btn onClick={() => setStep('confirm')} disabled={matchedCount === 0}>
              下一步：确认导入
            </Btn>
            <Btn variant="secondary" onClick={() => setStep('upload')}>
              重新上传
            </Btn>
          </div>
        </div>
      )}

      {step === 'confirm' && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            仅导入已匹配的图片，未匹配项将自动跳过。无需填写数量、单价等业务字段。
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg bg-green-50 p-3 text-center">
              <div className="text-2xl font-bold text-green-700">{matchedCount}</div>
              <div className="text-xs text-green-600">已匹配</div>
            </div>
            <div className="rounded-lg bg-amber-50 p-3 text-center">
              <div className="text-2xl font-bold text-amber-700">
                {items.filter((i) => i.matchStatus === 'unmatched' || i.matchStatus === 'pending').length}
              </div>
              <div className="text-xs text-amber-600">待核对</div>
            </div>
            <div className="rounded-lg bg-blue-50 p-3 text-center">
              <div className="text-2xl font-bold text-blue-700">{items.length}</div>
              <div className="text-xs text-blue-600">总图片数</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {items.filter(isImageItemMatched).map((item) => (
              <div key={item.id} className="flex items-center gap-2 rounded-lg border p-2">
                <ImagePreview src={item.imageUrl} alt={item.sku} size="md" />
                <div className="text-xs">
                  <div className="font-medium">{item.sku || item.productCode || '未识别'}</div>
                  <div className="text-slate-500">{MATCH_STATUS_LABELS[item.matchStatus]}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <Btn onClick={handleConfirm} disabled={confirming || matchedCount === 0}>
              {confirming ? '正在写入...' : `确认导入 ${matchedCount} 条`}
            </Btn>
            <Btn variant="secondary" onClick={() => setStep('match')}>
              返回匹配
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}
