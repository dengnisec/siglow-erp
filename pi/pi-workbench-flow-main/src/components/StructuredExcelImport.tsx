import { useEffect, useMemo, useRef, useState } from 'react'
import { Btn } from './DataCard'
import { ImportCurrencySelect } from './ImportCurrencySelect'
import { Modal } from './Modal'
import { PIImportDuplicatePanel } from './PIImportDuplicatePanel'
import { PIImportCatalogMismatchPanel } from './PIImportCatalogMismatchPanel'
import { FIELD_LABELS } from '../lib/importConverters'
import {
  DOCUMENT_FIELD_LABELS,
  getDocumentFields,
  getImportWizardTitle,
  getLineTargetFields,
  isPiStructuredImportMode,
  structuredImportHint,
  usesImportCurrency,
  type ExcelImportMode,
  type StructuredImportMode,
} from '../lib/importModes'
import { parseListDemandExcel } from '../lib/listDemandImport'
import { parseSiglowPIExcel } from '../lib/siglowPiImport'
import { ciLinesToPiRows, parseStandardCiExcel } from '../lib/standardCiImport'
import {
  applySeaFreightDocumentFields,
  buildSeaFreightPreview,
  parseSeaFreightExcel,
  type SeaFreightImportPreview,
  type SeaFreightParseLine,
} from '../lib/seaFreightImport'
import {
  confirmPIImportDespiteDuplicates,
  findPIImportDuplicates,
  isDuplicateImportCell,
  mergePIImportDuplicateRows,
} from '../lib/piImportDuplicates'
import {
  findPIImportCatalogMismatches,
  isCatalogMismatchImportCell,
} from '../lib/piImportCatalogMismatch'
import { DEFAULT_DEMAND_IMPORT_CURRENCY, STANDARD_IMPORT_CURRENCY } from '../lib/currencySettings'
import { formatMoney, sumImportRowAmounts } from '../lib/amountTotals'
import { SkuAliasIndex } from '../lib/skuAlias'
import { useWorkbench } from '../store/WorkbenchContext'

const PREVIEW_LIMIT = 20

interface ParsedImport {
  fileName: string
  rows: Record<string, string | number>[]
  documentFields: Record<string, string>
  workbookBuffer?: ArrayBuffer
  seaFreightPreview?: SeaFreightImportPreview
}

export interface StandardPiImportItem {
  fileName: string
  rows: Record<string, string | number>[]
  documentFields: Record<string, string>
  workbookBuffer?: ArrayBuffer
}

export interface SeaFreightImportItem {
  fileName: string
  rows: Record<string, string | number>[]
  documentFields: Record<string, string>
  seaFreightPreview: SeaFreightImportPreview
}

interface StructuredExcelImportProps {
  open: boolean
  onClose: () => void
  importMode: StructuredImportMode
  onConfirm: (
    rows: Record<string, string | number>[],
    meta: {
      fileName: string
      fileType: 'excel'
      importMode: ExcelImportMode
      headers: string[]
      columnMapping: Record<string, string>
      documentFields?: Record<string, string>
      workbookBuffer?: ArrayBuffer
      importCurrency?: string
      standardPiBatch?: StandardPiImportItem[]
      seaFreightBatch?: SeaFreightImportItem[]
      seaFreightPreview?: SeaFreightImportPreview
    },
  ) => void
}

function seaFreightLinesToRows(lines: SeaFreightParseLine[]): Record<string, string | number>[] {
  return lines.map((line) => ({
    productCode: line.barcode,
    barcode: line.barcode,
    artNo: line.artNo,
    productName: line.productName,
    quantity: line.quantity,
    unitPrice: line.unitPrice ?? '',
    amount: line.amount ?? '',
    cartons: line.cartons ?? '',
    grossWeight: line.grossWeight ?? '',
    netWeight: line.netWeight ?? '',
    cbm: line.cbm ?? '',
  }))
}

async function parseStructuredFile(
  file: File,
  importMode: StructuredImportMode,
  allPiLines: Parameters<typeof buildSeaFreightPreview>[1],
  aliasIndex: Parameters<typeof buildSeaFreightPreview>[2],
): Promise<ParsedImport> {
  if (importMode === 'demandList') {
    const parsed = await parseListDemandExcel(file)
    return {
      fileName: parsed.fileName,
      rows: parsed.rows,
      documentFields: { demandNo: parsed.demandNo },
    }
  }

  if (importMode === 'standardPi') {
    const buffer = await file.arrayBuffer()
    const parsed = await parseSiglowPIExcel(file)
    return {
      fileName: parsed.fileName,
      rows: parsed.rows,
      documentFields: {
        piNo: parsed.piNo,
        supplierName: parsed.supplierName,
        piDate: parsed.piDate,
      },
      workbookBuffer: buffer,
    }
  }

  if (importMode === 'standardCi') {
    const parsed = await parseStandardCiExcel(file)
    const remarkParts = parsed.containerNo ? [`柜号: ${parsed.containerNo}`] : []
    return {
      fileName: parsed.fileName,
      rows: ciLinesToPiRows(parsed.lines),
      documentFields: {
        piNo: parsed.piNo,
        supplierName: parsed.supplierName,
        piDate: parsed.piDate,
        remark: remarkParts.join(' · '),
      },
    }
  }

  const parsed = await parseSeaFreightExcel(file)
  const rows = seaFreightLinesToRows(parsed.lines)
  const seaFreightPreview = buildSeaFreightPreview(parsed, allPiLines, aliasIndex)
  return {
    fileName: parsed.fileName,
    rows,
    documentFields: {
      invoiceNo: parsed.invoiceNo,
      containerNo: parsed.containerNo,
      shipmentDate: parsed.shipmentDate,
    },
    seaFreightPreview,
  }
}

export function StructuredExcelImport({
  open,
  onClose,
  importMode,
  onConfirm,
}: StructuredExcelImportProps) {
  const { currencySettings, products, exchangeRates, allPiLines, skuAliases } = useWorkbench()
  const allPiLinesRef = useRef(allPiLines)
  allPiLinesRef.current = allPiLines
  const skuAliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])
  const skuAliasIndexRef = useRef(skuAliasIndex)
  skuAliasIndexRef.current = skuAliasIndex

  const [step, setStep] = useState<'upload' | 'confirm'>('upload')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [parsedItems, setParsedItems] = useState<ParsedImport[]>([])
  const [editableRows, setEditableRows] = useState<Record<string, string | number>[]>([])
  const [importCurrency, setImportCurrency] = useState(currencySettings.defaultDemandCurrency)
  const [documentFieldEdits, setDocumentFieldEdits] = useState<Record<string, string>>({})
  const [batchDocumentFieldEdits, setBatchDocumentFieldEdits] = useState<
    Record<string, Record<string, string>>
  >({})

  const parsed = parsedItems[0] ?? null
  const isPiBatch = isPiStructuredImportMode(importMode) && parsedItems.length > 1
  const isSeaFreightBatch = importMode === 'seaFreight' && parsedItems.length > 1

  const targetFields = getLineTargetFields(importMode)
  const documentFieldKeys = getDocumentFields(importMode)
  const usesCurrency = usesImportCurrency(importMode) && importMode === 'demandList'
  const defaultCurrency =
    importMode === 'demandList'
      ? DEFAULT_DEMAND_IMPORT_CURRENCY
      : currencySettings.defaultPICurrency

  const reset = () => {
    setStep('upload')
    setLoading(false)
    setError('')
    setParsedItems([])
    setEditableRows([])
    setImportCurrency(defaultCurrency)
    setDocumentFieldEdits({})
    setBatchDocumentFieldEdits({})
  }

  useEffect(() => {
    if (open) setImportCurrency(defaultCurrency)
  }, [open, defaultCurrency])

  const handleClose = () => {
    reset()
    onClose()
  }

  const handleFiles = async (files: FileList | File[]) => {
    const list = Array.from(files)
    if (list.length === 0) return

    setLoading(true)
    setError('')
    try {
      if ((isPiStructuredImportMode(importMode) || importMode === 'seaFreight') && list.length > 1) {
        const settled = await Promise.allSettled(
          list.map((file) =>
            parseStructuredFile(file, importMode, allPiLinesRef.current, skuAliasIndexRef.current),
          ),
        )
        const results: ParsedImport[] = []
        const errors: string[] = []
        settled.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            results.push(result.value)
          } else {
            const message =
              result.reason instanceof Error ? result.reason.message : '文件解析失败'
            errors.push(`${list[index].name}: ${message}`)
          }
        })
        if (results.length === 0) {
          throw new Error(errors.join('\n'))
        }
        setParsedItems(results)
        setEditableRows([])
        if (errors.length > 0) {
          setError(`以下文件未导入预览：\n${errors.join('\n')}`)
        }
        setStep('confirm')
        return
      }

      const result = await parseStructuredFile(
        list[0],
        importMode,
        allPiLinesRef.current,
        skuAliasIndexRef.current,
      )
      setParsedItems([result])
      setEditableRows(result.rows.map((row) => ({ ...row })))
      setStep('confirm')
    } catch (err) {
      setError(err instanceof Error ? err.message : '文件解析失败')
      setParsedItems([])
      setStep('upload')
    } finally {
      setLoading(false)
    }
  }

  const batchDuplicateReports = useMemo(() => {
    if (!isPiBatch) return null
    return parsedItems.map((item) => ({
      fileName: item.fileName,
      piNo: item.documentFields.piNo || item.fileName,
      report: findPIImportDuplicates(item.rows),
    }))
  }, [isPiBatch, parsedItems])

  const duplicateReport = useMemo(() => {
    if (!isPiStructuredImportMode(importMode) || isPiBatch) return null
    return findPIImportDuplicates(editableRows)
  }, [importMode, isPiBatch, editableRows])

  const mismatchReport = useMemo(() => {
    if (!isPiStructuredImportMode(importMode) || isPiBatch) return null
    return findPIImportCatalogMismatches(
      editableRows,
      products,
      STANDARD_IMPORT_CURRENCY,
      exchangeRates,
      currencySettings.productPriceTolerancePercent,
    )
  }, [
    importMode,
    isPiBatch,
    editableRows,
    products,
    exchangeRates,
    currencySettings.productPriceTolerancePercent,
  ])

  const batchLineCount = useMemo(
    () => parsedItems.reduce((sum, item) => sum + item.rows.length, 0),
    [parsedItems],
  )

  const piStructuredCurrency = STANDARD_IMPORT_CURRENCY

  const confirmDocumentTotal = useMemo(() => {
    if (!isPiStructuredImportMode(importMode)) return 0
    const rows = isPiBatch ? parsedItems.flatMap((item) => item.rows) : editableRows
    return sumImportRowAmounts(rows, exchangeRates)
  }, [importMode, isPiBatch, parsedItems, editableRows, exchangeRates])

  const updateEditableRow = (rowIndex: number, field: string, value: string) => {
    setEditableRows((prev) =>
      prev.map((row, index) => (index === rowIndex ? { ...row, [field]: value } : row)),
    )
  }

  const handleMergeDuplicates = () => {
    if (!duplicateReport?.hasDuplicates) return
    const mergeResult = mergePIImportDuplicateRows(editableRows)
    if (mergeResult.mergedGroups === 0) {
      window.alert('没有可按 SKU 合并的重复行')
      return
    }
    if (
      !window.confirm(
        `将合并 ${mergeResult.mergedGroups} 组重复 SKU，删除 ${mergeResult.removedRowIndexes.length} 行并把数量相加。继续？`,
      )
    ) {
      return
    }
    setEditableRows(mergeResult.rows)
    if (parsed) {
      setParsedItems([{ ...parsed, rows: mergeResult.rows }])
    }
  }

  const getEffectiveDocumentFields = (
    item: ParsedImport,
    batchKey?: string,
  ): Record<string, string> => {
    const batchEdits = batchKey ? batchDocumentFieldEdits[batchKey] ?? {} : {}
    const singleEdits = batchKey ? {} : documentFieldEdits
    return { ...item.documentFields, ...singleEdits, ...batchEdits }
  }

  const requireSeaFreightContainer = (fields: Record<string, string>, label: string): boolean => {
    if (fields.containerNo?.trim()) return true
    window.alert(`${label}未识别到柜号，请在确认页填写 Container No.（柜号）`)
    return false
  }

  const renderDocumentFieldValue = (
    field: string,
    item: ParsedImport,
    batchKey?: string,
  ) => {
    const base = item.documentFields[field] ?? ''
    const edited = batchKey
      ? batchDocumentFieldEdits[batchKey]?.[field]
      : documentFieldEdits[field]
    const value = edited ?? base

    if (importMode === 'seaFreight' && field === 'containerNo') {
      const needsInput = !base.trim()
      return (
        <label key={field} className={`text-sm ${needsInput ? 'sm:col-span-2' : ''}`}>
          <span className="mb-1 block text-slate-600">
            {DOCUMENT_FIELD_LABELS[field] ?? field}
            {needsInput && <span className="ml-1 text-amber-700">（未识别，请填写）</span>}
          </span>
          <input
            value={value}
            onChange={(e) => {
              const next = e.target.value
              if (batchKey) {
                setBatchDocumentFieldEdits((prev) => ({
                  ...prev,
                  [batchKey]: { ...prev[batchKey], [field]: next },
                }))
              } else {
                setDocumentFieldEdits((prev) => ({ ...prev, [field]: next }))
              }
            }}
            placeholder="如 TGBU9966156"
            className="w-full rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
      )
    }

    return (
      <div key={field} className="text-sm">
        <span className="text-slate-500">{DOCUMENT_FIELD_LABELS[field] ?? field}：</span>
        <span className="font-medium text-slate-800">{value || '—'}</span>
      </div>
    )
  }

  const handleConfirm = () => {
    if (parsedItems.length === 0) return

    if (isPiBatch) {
      for (const item of batchDuplicateReports ?? []) {
        if (item.report?.hasDuplicates && !confirmPIImportDespiteDuplicates(item.report)) {
          return
        }
      }
      onConfirm([], {
        fileName: parsedItems.map((item) => item.fileName).join(', '),
        fileType: 'excel',
        importMode,
        headers: [],
        columnMapping: {},
        standardPiBatch: parsedItems.map((item) => ({
          fileName: item.fileName,
          rows: item.rows,
          documentFields: item.documentFields,
          workbookBuffer: item.workbookBuffer,
        })),
      })
      handleClose()
      return
    }

    if (isSeaFreightBatch) {
      const missingPreview = parsedItems.find((item) => !item.seaFreightPreview)
      if (missingPreview) {
        window.alert(`文件 ${missingPreview.fileName} 缺少预览数据，请重新选择`)
        return
      }
      for (const item of parsedItems) {
        const fields = getEffectiveDocumentFields(item, item.fileName)
        if (!requireSeaFreightContainer(fields, item.fileName)) return
      }
      onConfirm([], {
        fileName: parsedItems.map((item) => item.fileName).join(', '),
        fileType: 'excel',
        importMode,
        headers: [],
        columnMapping: {},
        seaFreightBatch: parsedItems.map((item) => {
          const documentFields = getEffectiveDocumentFields(item, item.fileName)
          const seaFreightPreview = applySeaFreightDocumentFields(
            item.seaFreightPreview!,
            documentFields,
          )
          return {
            fileName: item.fileName,
            rows: item.rows,
            documentFields,
            seaFreightPreview,
          }
        }),
      })
      handleClose()
      return
    }

    if (!parsed) return

    if (importMode === 'seaFreight') {
      const documentFields = getEffectiveDocumentFields(parsed)
      if (!requireSeaFreightContainer(documentFields, '当前文件')) return
      const seaFreightPreview = parsed.seaFreightPreview
        ? applySeaFreightDocumentFields(parsed.seaFreightPreview, documentFields)
        : undefined
      onConfirm(editableRows, {
        fileName: parsed.fileName,
        fileType: 'excel',
        importMode,
        headers: [],
        columnMapping: {},
        documentFields,
        seaFreightPreview,
      })
      handleClose()
      return
    }

    if (isPiStructuredImportMode(importMode) && duplicateReport && !confirmPIImportDespiteDuplicates(duplicateReport)) {
      return
    }
    onConfirm(editableRows, {
      fileName: parsed.fileName,
      fileType: 'excel',
      importMode,
      headers: [],
      columnMapping: {},
      documentFields: parsed.documentFields,
      workbookBuffer: parsed.workbookBuffer,
      importCurrency: usesCurrency ? importCurrency : undefined,
    })
    handleClose()
  }

  return (
    <Modal open={open} onClose={handleClose} title={getImportWizardTitle(importMode)} wide>
      {step === 'upload' && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {structuredImportHint(importMode)}
            {isPiStructuredImportMode(importMode) && (
              <span className="mt-1 block text-slate-500">可同时选择多个 Excel 文件，每个文件将导入为一个独立 PI。</span>
            )}
            {importMode === 'seaFreight' && (
              <span className="mt-1 block text-slate-500">可同时选择多个 INV&PL 文件，每个文件将导入为一个出货柜。</span>
            )}
          </p>
          <input
            type="file"
            accept=".xlsx,.xls"
            multiple={isPiStructuredImportMode(importMode) || importMode === 'seaFreight'}
            onChange={(e) => {
              const files = e.target.files
              if (files?.length) void handleFiles(files)
            }}
            className="block w-full text-sm"
          />
          {loading && <p className="text-sm text-indigo-600">正在解析标准格式...</p>}
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
              <p className="mt-1 text-xs text-red-600">
                若文件不是标准模板，请使用「导入 Excel」并通过字段匹配导入。
              </p>
            </div>
          )}
        </div>
      )}

      {step === 'confirm' && parsedItems.length > 0 && (
        <div className="space-y-4">
          {isPiBatch ? (
            <>
              <p className="text-sm text-slate-600">
                即将批量导入 <strong>{parsedItems.length}</strong> 个 PI，共{' '}
                <strong>{batchLineCount.toLocaleString()}</strong> 行明细
                {confirmDocumentTotal > 0 && (
                  <>
                    {' '}
                    · 合计{' '}
                    <strong className="tabular-nums">
                      {formatMoney(confirmDocumentTotal, piStructuredCurrency)}
                    </strong>
                  </>
                )}
              </p>

              {batchDuplicateReports?.some((item) => item.report?.hasDuplicates) && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  部分文件存在重复 SKU/产品编号，确认导入前请核对下方列表。
                </div>
              )}

              <div className="max-h-72 overflow-auto rounded border">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">文件名</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">PI 编号</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">供应商</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">PI 日期</th>
                      <th className="border-b px-3 py-2 text-right font-medium text-slate-600">明细行数</th>
                      <th className="border-b px-3 py-2 text-right font-medium text-slate-600">单据总金额</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">重复项</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedItems.map((item, index) => {
                      const dup = batchDuplicateReports?.[index]?.report
                      const docTotal = sumImportRowAmounts(item.rows, exchangeRates)
                      return (
                        <tr key={item.fileName} className="border-t border-slate-100">
                          <td className="px-3 py-2">{item.fileName}</td>
                          <td className="px-3 py-2 font-medium">{item.documentFields.piNo || '—'}</td>
                          <td className="px-3 py-2">{item.documentFields.supplierName || '—'}</td>
                          <td className="px-3 py-2 tabular-nums">{item.documentFields.piDate || '—'}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{item.rows.length}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium text-slate-800">
                            {docTotal > 0 ? formatMoney(docTotal, piStructuredCurrency) : '—'}
                          </td>
                          <td className="px-3 py-2">
                            {dup?.hasDuplicates ? (
                              <span className="text-amber-700">
                                {dup.groups.reduce((sum, group) => sum + group.items.length, 0)} 处
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : isSeaFreightBatch ? (
            <>
              <p className="text-sm text-slate-600">
                即将批量导入 <strong>{parsedItems.length}</strong> 个出货柜，共{' '}
                <strong>{batchLineCount.toLocaleString()}</strong> 行明细
              </p>

              <div className="max-h-72 overflow-auto rounded border">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">文件名</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">发票号</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">柜号</th>
                      <th className="border-b px-3 py-2 text-left font-medium text-slate-600">发货日期</th>
                      <th className="border-b px-3 py-2 text-right font-medium text-slate-600">明细行数</th>
                      <th className="border-b px-3 py-2 text-right font-medium text-slate-600">PI 匹配</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedItems.map((item) => {
                      const preview = item.seaFreightPreview
                      return (
                        <tr key={item.fileName} className="border-t border-slate-100">
                          <td className="px-3 py-2">{item.fileName}</td>
                          <td className="px-3 py-2">{item.documentFields.invoiceNo || '—'}</td>
                          <td className="px-3 py-2 font-medium">
                            {item.documentFields.containerNo ? (
                              item.documentFields.containerNo
                            ) : (
                              <input
                                value={batchDocumentFieldEdits[item.fileName]?.containerNo ?? ''}
                                onChange={(e) =>
                                  setBatchDocumentFieldEdits((prev) => ({
                                    ...prev,
                                    [item.fileName]: {
                                      ...prev[item.fileName],
                                      containerNo: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="填写柜号"
                                className="w-full min-w-[120px] rounded border border-amber-300 bg-amber-50 px-2 py-1 text-sm"
                              />
                            )}
                          </td>
                          <td className="px-3 py-2 tabular-nums">{item.documentFields.shipmentDate || '—'}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{item.rows.length}</td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {preview ? (
                              <>
                                {preview.matchedLineCount} 已匹配
                                {preview.unmatchedLineCount > 0 && (
                                  <span className="text-amber-700"> / {preview.unmatchedLineCount} 未匹配</span>
                                )}
                              </>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-600">
                即将导入 <strong>{editableRows.length.toLocaleString()}</strong> 条记录（{parsed!.fileName}）
              </p>

              {isPiStructuredImportMode(importMode) && confirmDocumentTotal > 0 && (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-sm text-indigo-950">
                  <span className="text-slate-600">单据总金额：</span>
                  <span className="font-semibold tabular-nums">
                    {formatMoney(confirmDocumentTotal, piStructuredCurrency)}
                  </span>
                </div>
              )}

              {isPiStructuredImportMode(importMode) && (
                <PIImportDuplicatePanel report={duplicateReport} onMergeDuplicates={handleMergeDuplicates} />
              )}
              {isPiStructuredImportMode(importMode) && <PIImportCatalogMismatchPanel report={mismatchReport} />}

              {documentFieldKeys.length > 0 && (
                <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
                  {documentFieldKeys.map((field) => renderDocumentFieldValue(field, parsed!))}
                </div>
              )}

              {parsed!.seaFreightPreview && (
                <div className="rounded-lg bg-indigo-50 px-3 py-2 text-sm text-indigo-800">
                  PI 匹配：{parsed!.seaFreightPreview.matchedLineCount} 行已匹配
                  {parsed!.seaFreightPreview.unmatchedLineCount > 0 &&
                    ` · ${parsed!.seaFreightPreview.unmatchedLineCount} 行未匹配`}
                  {parsed!.seaFreightPreview.affectedPiIds.length > 0 &&
                    ` · 涉及 ${parsed!.seaFreightPreview.affectedPiIds.length} 个 PI`}
                </div>
              )}

              {usesCurrency && (
                <ImportCurrencySelect
                  value={importCurrency}
                  presetCurrencies={currencySettings.presetCurrencies}
                  onChange={setImportCurrency}
                  hint="确认后将以此币种写入全部导入记录。"
                />
              )}

              <div className="max-h-60 overflow-auto rounded border">
                <table className="min-w-full text-xs">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr>
                      {targetFields.map((f) => (
                        <th key={f} className="border-b px-2 py-1 text-left">
                          {FIELD_LABELS[f] ?? f}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {editableRows.slice(0, PREVIEW_LIMIT).map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {targetFields.map((f) => (
                          <td key={f} className="border-b px-2 py-1">
                            {isPiStructuredImportMode(importMode) &&
                            (f === 'sku' ||
                              f === 'productCode' ||
                              f === 'supplierProductNo' ||
                              f === 'productName' ||
                              f === 'unitPrice') ? (
                              <input
                                value={String(row[f] ?? '')}
                                onChange={(e) => updateEditableRow(rowIndex, f, e.target.value)}
                                className={`w-full min-w-[88px] rounded px-1 py-0.5 text-xs ${
                                  isDuplicateImportCell(duplicateReport, rowIndex, f)
                                    ? 'bg-amber-50 ring-1 ring-amber-400'
                                    : isCatalogMismatchImportCell(mismatchReport, rowIndex, f)
                                      ? 'bg-sky-50 ring-1 ring-sky-400'
                                      : ''
                                }`}
                              />
                            ) : (
                              String(row[f] ?? '')
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {editableRows.length > PREVIEW_LIMIT && (
                <p className="text-xs text-slate-500">
                  仅展示前 {PREVIEW_LIMIT} 行，共 {editableRows.length.toLocaleString()} 行
                  {isPiStructuredImportMode(importMode) && duplicateReport?.hasDuplicates
                    ? '；重复项若在未展示行，请返回 Excel 修改源文件'
                    : ''}
                </p>
              )}
            </>
          )}

          {error && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 whitespace-pre-line">
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <Btn onClick={handleConfirm}>
              {isPiBatch
                ? `确认导入 ${parsedItems.length} 个 PI`
                : isSeaFreightBatch
                  ? `确认导入 ${parsedItems.length} 个出货柜`
                  : '确认导入'}
            </Btn>
            <Btn variant="secondary" onClick={() => setStep('upload')}>
              重新选择文件
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}
