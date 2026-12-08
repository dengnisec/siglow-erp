import { useMemo, useRef, useState, useEffect } from 'react'
import * as XLSX from 'xlsx'
import type { ImportPreviewRow } from '../types'
import { useWorkbench } from '../store/WorkbenchContext'
import {
  autoDetectColumnMapping,
  autoDetectFieldSheetMapping,
  applyColumnMapping,
  buildRowsFromMultiSheetMapping,
  collectNamingColumnCandidates,
  defaultSegmentFromSheetName,
  deriveSheetSegmentMap,
  LARGE_IMPORT_ROW_WARN,
  loadSheetMappingContext,
  mergeExcelSheets,
  parseExcelSheetsFromBuffer,
  parseExcelWorkbookMeta,
  pickCrossSheetJoinField,
  PREVIEW_ROW_LIMIT,
  totalRowCount,
  type ExcelParseRowOptions,
  type ExcelSheetInfo,
  type ExcelSheetMeta,
  type SheetNamingMode,
} from '../lib/excel'
import { FIELD_LABELS } from '../lib/importConverters'
import {
  DOCUMENT_FIELD_LABELS,
  defaultSheetNamesForMode,
  getDocumentFields,
  getImportWizardTitle,
  getLineTargetFields,
  supportsPerFieldSheetMapping,
  usesImportCurrency,
  usesSheetSegmentStep,
  type ExcelImportMode,
} from '../lib/importModes'
import { DEFAULT_DEMAND_IMPORT_CURRENCY } from '../lib/currencySettings'
import { formatMoney, importRowAmount, sumImportRowAmounts, totalInOneCurrency } from '../lib/amountTotals'
import { scanDocumentFieldsForImport, scanPiDocumentMetaFromSheet } from '../lib/structuredExcelImport'
import {
  confirmPIImportDespiteDuplicates,
  findPIImportDuplicates,
  isDuplicateImportCell,
  mergePIImportDuplicateRows,
  applyPIMergeToEditedRows,
} from '../lib/piImportDuplicates'
import {
  findPIImportCatalogMismatches,
  isCatalogMismatchImportCell,
} from '../lib/piImportCatalogMismatch'
import { PIImportDuplicatePanel } from './PIImportDuplicatePanel'
import { PIImportCatalogMismatchPanel } from './PIImportCatalogMismatchPanel'
import { ExcelMappingGrid } from './ExcelMappingGrid'
import { Modal } from './Modal'
import { Btn } from './DataCard'
import { ImportCurrencySelect } from './ImportCurrencySelect'

type Step = 'upload' | 'sheet' | 'mapping' | 'preview' | 'confirm'

interface ImportWizardProps {
  open: boolean
  onClose: () => void
  importMode: ExcelImportMode
  supplierName?: string
  savedMapping?: Record<string, string>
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
      sheetNames?: string[]
      sheetSegmentMap?: Record<string, string>
      sheetPiDateMap?: Record<string, string>
      namingColumn?: string
      namingMode?: SheetNamingMode
      importCurrency?: string
    },
  ) => void
  onSaveTemplate?: (mapping: Record<string, string>) => void
}

export function ImportWizard({
  open,
  onClose,
  importMode,
  supplierName,
  savedMapping,
  onConfirm,
  onSaveTemplate,
}: ImportWizardProps) {
  const { currencySettings, products, exchangeRates } = useWorkbench()
  const workbookBufferRef = useRef<ArrayBuffer | null>(null)

  const [step, setStep] = useState<Step>('upload')
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({})
  const [editedRows, setEditedRows] = useState<ImportPreviewRow[]>([])
  const [documentFields, setDocumentFields] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [excelSheetMetas, setExcelSheetMetas] = useState<ExcelSheetMeta[]>([])
  const [selectedSheetNames, setSelectedSheetNames] = useState<string[]>([])
  const [sheetSegmentMap, setSheetSegmentMap] = useState<Record<string, string>>({})
  const [sheetPiDateMap, setSheetPiDateMap] = useState<Record<string, string>>({})
  const [namingColumn, setNamingColumn] = useState('')
  const [namingMode, setNamingMode] = useState<SheetNamingMode>(
    importMode === 'pi' || importMode === 'standardPi' ? 'documentScan' : 'columnHeader',
  )
  const [rawGrid, setRawGrid] = useState<string[][]>([])
  const [rawGridRowCount, setRawGridRowCount] = useState(0)
  const [rawGridSheetName, setRawGridSheetName] = useState('')
  const [headerRowIndex, setHeaderRowIndex] = useState(0)
  const [skipRowsAfterHeader, setSkipRowsAfterHeader] = useState(0)
  const [skipLeadingRows, setSkipLeadingRows] = useState(0)
  const [headerRowManual, setHeaderRowManual] = useState(false)
  const [activeMappingField, setActiveMappingField] = useState<string | null>(null)
  const [parsedSheetsByName, setParsedSheetsByName] = useState<Record<string, ExcelSheetInfo>>({})
  const [fieldSheetMapping, setFieldSheetMapping] = useState<Record<string, string>>({})
  const [previewSheetName, setPreviewSheetName] = useState('')
  const [baseSheetName, setBaseSheetName] = useState('')
  const [sheetRowOptions, setSheetRowOptions] = useState<Record<string, ExcelParseRowOptions>>({})

  const perFieldSheet = supportsPerFieldSheetMapping(importMode)
  const multiSheetMapping = perFieldSheet && selectedSheetNames.length > 1

  const usesImportCurrencyFlag = usesImportCurrency(importMode)
  const defaultImportCurrency =
    importMode === 'product'
      ? currencySettings.defaultProductCurrency
      : importMode === 'pi' || importMode === 'standardPi'
        ? currencySettings.defaultPICurrency
        : importMode === 'demand' || importMode === 'demandList'
          ? DEFAULT_DEMAND_IMPORT_CURRENCY
          : currencySettings.defaultProductCurrency
  const [importCurrency, setImportCurrency] = useState(defaultImportCurrency)

  useEffect(() => {
    if (open) setImportCurrency(defaultImportCurrency)
  }, [open, defaultImportCurrency])

  const targetFields = getLineTargetFields(importMode)
  const documentFieldKeys = getDocumentFields(importMode)
  const isDemand = importMode === 'demand' || importMode === 'demandList'
  const isPi = importMode === 'pi' || importMode === 'standardPi'
  const usesSegment = usesSheetSegmentStep(importMode)
  const segmentLabel = isPi ? 'PI 号' : '号段'
  const showSheetStep = usesSegment || excelSheetMetas.length > 1
  const totalRows = editedRows.length
  const previewRows = editedRows.slice(0, PREVIEW_ROW_LIMIT)
  const estimatedTotalRows = totalRowCount(excelSheetMetas)

  const namingColumnCandidates = useMemo(
    () => collectNamingColumnCandidates(excelSheetMetas),
    [excelSheetMetas],
  )

  const stepFlow = useMemo(() => {
    const base: Step[] = ['upload']
    if (showSheetStep) base.push('sheet')
    base.push('mapping', 'preview', 'confirm')
    return base
  }, [showSheetStep])

  const reset = () => {
    workbookBufferRef.current = null
    setStep('upload')
    setFileName('')
    setHeaders([])
    setColumnMapping({})
    setEditedRows([])
    setDocumentFields({})
    setExcelSheetMetas([])
    setSelectedSheetNames([])
    setSheetSegmentMap({})
    setSheetPiDateMap({})
    setNamingColumn('')
    setNamingMode(isPi ? 'documentScan' : 'columnHeader')
    setRawGrid([])
    setRawGridRowCount(0)
    setRawGridSheetName('')
    setHeaderRowIndex(0)
    setSkipRowsAfterHeader(0)
    setSkipLeadingRows(0)
    setHeaderRowManual(false)
    setActiveMappingField(null)
    setParsedSheetsByName({})
    setFieldSheetMapping({})
    setPreviewSheetName('')
    setBaseSheetName('')
    setSheetRowOptions({})
    setImportCurrency(defaultImportCurrency)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const refreshSheetPiMeta = (buffer: ArrayBuffer, sheetNames: string[]) => {
    if (!isPi) return
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
    const dateNext: Record<string, string> = {}
    const segmentNext: Record<string, string> = {}
    for (const name of sheetNames) {
      const ws = workbook.Sheets[name]
      if (!ws) continue
      const meta = scanPiDocumentMetaFromSheet(ws)
      if (meta.piDate) dateNext[name] = meta.piDate
      if (meta.piNo) segmentNext[name] = meta.piNo
    }
    if (Object.keys(dateNext).length > 0) {
      setSheetPiDateMap((prev) => ({ ...prev, ...dateNext }))
    }
    if (Object.keys(segmentNext).length > 0) {
      setSheetSegmentMap((prev) => ({ ...prev, ...segmentNext }))
    }
  }

  const applyNamingRules = (column: string, mode: SheetNamingMode, sheets = excelSheetMetas) => {
    const buffer = workbookBufferRef.current
    if (mode === 'documentScan') {
      const names = sheets.map((s) => s.name)
      setSheetSegmentMap(
        Object.fromEntries(names.map((name) => [name, defaultSegmentFromSheetName(name)])),
      )
      if (buffer) refreshSheetPiMeta(buffer, names)
      return
    }
    if (mode === 'manual') return
    setSheetSegmentMap(deriveSheetSegmentMap(sheets, column, mode))
    if (buffer && isPi) {
      refreshSheetPiMeta(buffer, sheets.map((s) => s.name))
    }
  }

  const loadPreviewSheetGrid = (
    buffer: ArrayBuffer,
    sheetName: string,
    rowOpts?: ExcelParseRowOptions,
    syncRowControls = true,
  ) => {
    const ctx = loadSheetMappingContext(buffer, sheetName, importMode)
    setRawGrid(ctx.grid)
    setRawGridRowCount(ctx.rowCount)
    setRawGridSheetName(sheetName)
    if (syncRowControls) {
      const opts = rowOpts ?? sheetRowOptions[sheetName] ?? ctx.rowOptions
      setHeaderRowIndex(opts.headerRowIndex)
      setSkipRowsAfterHeader(opts.skipRowsAfterHeader ?? 0)
      setSkipLeadingRows(opts.headerRowIndex)
    }
  }

  const rebuildMergedRows = (
    cache: Record<string, ExcelSheetInfo>,
    base: string,
    colMap: Record<string, string>,
    fieldSheets: Record<string, string>,
  ) => {
    const rows = buildRowsFromMultiSheetMapping(cache, base, fieldSheets, colMap, targetFields)
    setHeaders([...targetFields])
    setEditedRows(rows)
  }

  const applySheetsToPreview = async (
    sheetNames: string[],
    segmentOverride?: Record<string, string>,
    rowOpts?: ExcelParseRowOptions,
    rowOptsBySheet?: Record<string, ExcelParseRowOptions>,
  ) => {
    const buffer = workbookBufferRef.current
    if (!buffer) return

    setLoading(true)
    try {
      if (usesSegment) {
        const effectiveRowOpts: ExcelParseRowOptions = rowOpts ?? {
          headerRowIndex,
          skipRowsAfterHeader,
        }
        const selected = parseExcelSheetsFromBuffer(buffer, sheetNames, {
          importMode,
          rowOptions: effectiveRowOpts,
        })
        const segments = segmentOverride ?? sheetSegmentMap
        const { headers: h, rows } = mergeExcelSheets(selected, segments, {
          injectSegment: usesSegment,
        })
        setHeaders(h)
        setEditedRows(rows)
        setColumnMapping((prev) => {
          const detected = autoDetectColumnMapping(h, targetFields)
          if (rowOpts) return { ...detected, ...prev }
          return savedMapping ? { ...detected, ...savedMapping } : detected
        })
        if (!activeMappingField && targetFields.length > 0) {
          setActiveMappingField(targetFields[0])
        }

        const primarySheet = sheetNames[0]
        if (primarySheet) {
          loadPreviewSheetGrid(buffer, primarySheet, effectiveRowOpts, !rowOpts)
        }

        if (primarySheet && documentFieldKeys.length > 0) {
          const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
          const ws = workbook.Sheets[primarySheet]
          if (ws) {
            setDocumentFields((prev) => ({
              ...scanDocumentFieldsForImport(ws, importMode, fileName),
              ...prev,
            }))
          }
        }
        return
      }

      const mergedRowOpts = { ...sheetRowOptions, ...rowOptsBySheet }
      const cache: Record<string, ExcelSheetInfo> = { ...parsedSheetsByName }
      const nextSheetRowOptions = { ...mergedRowOpts }

      for (const name of sheetNames) {
        let opts = nextSheetRowOptions[name]
        if (!opts) {
          const ctx = loadSheetMappingContext(buffer, name, importMode)
          opts = ctx.rowOptions
          nextSheetRowOptions[name] = opts
        }
        const [parsed] = parseExcelSheetsFromBuffer(buffer, [name], {
          importMode,
          rowOptions: opts,
        })
        cache[name] = parsed
      }

      setSheetRowOptions(nextSheetRowOptions)
      setParsedSheetsByName(cache)

      const base =
        baseSheetName && sheetNames.includes(baseSheetName) ? baseSheetName : sheetNames[0] ?? ''
      if (!baseSheetName || !sheetNames.includes(baseSheetName)) {
        setBaseSheetName(base)
      }

      const preview = previewSheetName && sheetNames.includes(previewSheetName) ? previewSheetName : base
      if (preview !== previewSheetName) setPreviewSheetName(preview)

      const useMultiSheetMerge = perFieldSheet && sheetNames.length > 1

      if (useMultiSheetMerge) {
        let colMap = columnMapping
        let fieldSheets = fieldSheetMapping
        const isInitialMapping =
          !rowOpts && !rowOptsBySheet && Object.keys(fieldSheetMapping).length === 0

        if (isInitialMapping) {
          const detected = autoDetectFieldSheetMapping(cache, sheetNames, targetFields, base)
          colMap = savedMapping ? { ...detected.columnMapping, ...savedMapping } : detected.columnMapping
          fieldSheets = detected.fieldSheetMapping
          setColumnMapping(colMap)
          setFieldSheetMapping(fieldSheets)
        } else if (rowOptsBySheet) {
          colMap = columnMapping
          fieldSheets = fieldSheetMapping
        }

        rebuildMergedRows(cache, base, colMap, fieldSheets)
      } else {
        const parsed = cache[base]
        if (parsed) {
          setHeaders(parsed.headers)
          setEditedRows(parsed.rows)
          const isInitialMapping =
            !rowOpts && !rowOptsBySheet && Object.keys(columnMapping).length === 0
          if (isInitialMapping) {
            const detected = autoDetectColumnMapping(parsed.headers, targetFields)
            const colMap = savedMapping ? { ...detected, ...savedMapping } : detected
            setColumnMapping(colMap)
            const fieldSheets: Record<string, string> = {}
            for (const f of targetFields) fieldSheets[f] = base
            setFieldSheetMapping(fieldSheets)
          }
        }
      }

      if (!activeMappingField && targetFields.length > 0) {
        setActiveMappingField(targetFields[0])
      }

      loadPreviewSheetGrid(
        buffer,
        preview,
        nextSheetRowOptions[preview],
        Boolean(rowOptsBySheet?.[preview] ?? rowOpts),
      )

      const docSheet = sheetNames.find((n) => n.toLowerCase() === 'ci') ?? base
      if (docSheet && documentFieldKeys.length > 0) {
        const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
        const ws = workbook.Sheets[docSheet]
        if (ws) {
          setDocumentFields((prev) => ({
            ...scanDocumentFieldsForImport(ws, importMode, fileName),
            ...prev,
          }))
        }
      }
    } finally {
      setLoading(false)
    }
  }

  const applyRowOptionsAndReparse = async (next: {
    headerRowIndex?: number
    skipRowsAfterHeader?: number
    skipLeadingRows?: number
    headerRowManual?: boolean
  }) => {
    const sheet = previewSheetName || selectedSheetNames[0]
    if (!sheet) return

    const leading = next.skipLeadingRows ?? skipLeadingRows
    const skipAfter = next.skipRowsAfterHeader ?? skipRowsAfterHeader
    let header = next.headerRowIndex ?? headerRowIndex
    header = Math.max(header, leading)

    setSkipLeadingRows(leading)
    setHeaderRowIndex(header)
    setSkipRowsAfterHeader(skipAfter)
    setHeaderRowManual(next.headerRowManual ?? (next.headerRowIndex != null ? true : headerRowManual))

    const rowOpts: ExcelParseRowOptions = {
      headerRowIndex: header,
      skipRowsAfterHeader: skipAfter,
    }

    if (usesSegment) {
      await applySheetsToPreview(selectedSheetNames, sheetSegmentMap, rowOpts)
      return
    }

    await applySheetsToPreview(selectedSheetNames, sheetSegmentMap, undefined, {
      [sheet]: rowOpts,
    })
  }

  const handlePreviewSheetChange = (sheetName: string) => {
    const buffer = workbookBufferRef.current
    if (!buffer) return
    setPreviewSheetName(sheetName)
    loadPreviewSheetGrid(buffer, sheetName, sheetRowOptions[sheetName], true)
    if (activeMappingField && !columnMapping[activeMappingField]) {
      setFieldSheetMapping((prev) => ({ ...prev, [activeMappingField]: sheetName }))
    }
  }

  const handleFieldSheetChange = (field: string, sheetName: string) => {
    const nextColMap = { ...columnMapping, [field]: '' }
    const nextFieldSheets = { ...fieldSheetMapping, [field]: sheetName }
    setFieldSheetMapping(nextFieldSheets)
    setColumnMapping(nextColMap)
    setPreviewSheetName(sheetName)
    const buffer = workbookBufferRef.current
    if (buffer) {
      loadPreviewSheetGrid(buffer, sheetName, sheetRowOptions[sheetName], true)
    }
    if (multiSheetMapping && parsedSheetsByName[baseSheetName]) {
      rebuildMergedRows(parsedSheetsByName, baseSheetName, nextColMap, nextFieldSheets)
    }
  }

  const handleBaseSheetChange = (sheetName: string) => {
    setBaseSheetName(sheetName)
    if (multiSheetMapping) {
      rebuildMergedRows(parsedSheetsByName, sheetName, columnMapping, fieldSheetMapping)
    }
  }

  const handleHeaderRowChange = (rowIndex: number) => {
    void applyRowOptionsAndReparse({
      headerRowIndex: rowIndex,
      skipLeadingRows: Math.min(skipLeadingRows, rowIndex),
      headerRowManual: true,
    })
  }

  const handleSkipLeadingRowsChange = (n: number) => {
    const safe = Math.max(0, Math.min(n, rawGrid.length - 1))
    void applyRowOptionsAndReparse({
      skipLeadingRows: safe,
      headerRowIndex: headerRowManual ? Math.max(headerRowIndex, safe) : safe,
      headerRowManual,
    })
  }

  const handleSkipAfterHeaderChange = (n: number) => {
    void applyRowOptionsAndReparse({ skipRowsAfterHeader: Math.max(0, n) })
  }

  const handleActiveFieldChange = (field: string) => {
    setActiveMappingField(field)
    const sheet = previewSheetName || baseSheetName || selectedSheetNames[0]
    if (sheet && !columnMapping[field]) {
      setFieldSheetMapping((prev) => ({ ...prev, [field]: sheet }))
    }
  }

  const handlePiDateChange = (sheetName: string, value: string) => {
    setSheetPiDateMap((prev) => ({ ...prev, [sheetName]: value }))
  }

  const handleColumnUnmap = (field: string) => {
    setActiveMappingField(field)
    const nextColMap = { ...columnMapping }
    delete nextColMap[field]
    setColumnMapping(nextColMap)
    if (multiSheetMapping && parsedSheetsByName[baseSheetName]) {
      rebuildMergedRows(parsedSheetsByName, baseSheetName, nextColMap, fieldSheetMapping)
    }
  }

  const handlePiNoChange = (sheetName: string, value: string) => {
    setNamingMode('manual')
    const nextSegments = { ...sheetSegmentMap, [sheetName]: value }
    setSheetSegmentMap(nextSegments)
    if (usesSegment) {
      void applySheetsToPreview(selectedSheetNames, nextSegments)
    }
  }

  const handleColumnMap = (_colIndex: number, headerName: string, field: string) => {
    const sheet = previewSheetName || baseSheetName || selectedSheetNames[0]
    setActiveMappingField(field)
    const nextColMap = { ...columnMapping, [field]: headerName }
    const nextFieldSheets = { ...fieldSheetMapping, [field]: sheet }
    setFieldSheetMapping(nextFieldSheets)
    setColumnMapping(nextColMap)
    if (multiSheetMapping && parsedSheetsByName[baseSheetName]) {
      rebuildMergedRows(parsedSheetsByName, baseSheetName, nextColMap, nextFieldSheets)
    }
    const idx = targetFields.indexOf(field)
    for (let i = idx + 1; i < targetFields.length; i++) {
      const f = targetFields[i]
      if (!nextColMap[f]) {
        setActiveMappingField(f)
        if (sheet) setFieldSheetMapping((prev) => ({ ...prev, [f]: prev[f] ?? sheet }))
        break
      }
    }
  }

  const processExcel = async (file: File) => {
    if (file.size > 30 * 1024 * 1024) {
      const ok = window.confirm(
        `文件较大（${(file.size / 1024 / 1024).toFixed(1)} MB），导入可能较慢或占用较多内存。是否继续？`,
      )
      if (!ok) return
    }

    setLoading(true)
    try {
      const { buffer, sheets } = await parseExcelWorkbookMeta(file)
      workbookBufferRef.current = buffer

      setFileName(file.name)
      setExcelSheetMetas(sheets)

      const segments: Record<string, string> = {}
      for (const s of sheets) {
        segments[s.name] = defaultSegmentFromSheetName(s.name)
      }

      const candidates = collectNamingColumnCandidates(sheets)
      const defaultCol = candidates[0] ?? ''
      setNamingColumn(defaultCol)
      setNamingMode(isPi ? 'documentScan' : 'columnHeader')

      const autoSegments =
        defaultCol && usesSegment && !isPi
          ? deriveSheetSegmentMap(sheets, defaultCol, 'columnHeader')
          : segments
      setSheetSegmentMap(autoSegments)
      const defaultSheets = defaultSheetNamesForMode(importMode, sheets.map((s) => s.name))
      const initialSheets = defaultSheets.length ? defaultSheets : sheets.map((s) => s.name)
      setSelectedSheetNames(initialSheets)
      if (isPi && usesSegment) {
        applyNamingRules(defaultCol, 'documentScan', sheets)
      } else {
        refreshSheetPiMeta(buffer, initialSheets)
      }

      if (defaultSheets[0] && documentFieldKeys.length > 0) {
        const workbook = XLSX.read(buffer, { type: 'array', cellDates: true })
        const ws = workbook.Sheets[defaultSheets[0]]
        if (ws) {
          setDocumentFields(scanDocumentFieldsForImport(ws, importMode, file.name))
        }
      }

      const rows = totalRowCount(sheets)
      if (rows > LARGE_IMPORT_ROW_WARN) {
        window.alert(
          `该文件约 ${rows.toLocaleString()} 行数据。预览仅展示前 ${PREVIEW_ROW_LIMIT} 行，确认后将导入全部数据。`,
        )
      }

      if (usesSegment || sheets.length > 1) {
        setStep('sheet')
      } else if (sheets[0]) {
        await applySheetsToPreview(defaultSheets.length ? defaultSheets : [sheets[0].name])
        setStep('mapping')
      }
    } finally {
      setLoading(false)
    }
  }

  const mappedPreview = useMemo(() => {
    if (multiSheetMapping) {
      return editedRows.map((row) => {
        const out: Record<string, string | number> = {}
        for (const f of targetFields) {
          const val = row[f]
          out[f] =
            val != null && typeof val !== 'boolean'
              ? val
              : val === true
                ? 'true'
                : val === false
                  ? 'false'
                  : ''
        }
        return out
      })
    }

    const mapped = applyColumnMapping(editedRows, columnMapping)
    return mapped.map((row, i) => {
      const src = editedRows[i]
      const enriched: Record<string, string | number> = { ...row }
      if (src?._piNo) enriched._piNo = String(src._piNo)
      if (src?._sheetName) enriched._sheetName = String(src._sheetName)
      if (src?.productImage) enriched.productImage = String(src.productImage)
      if (!usesSegment) return enriched
      const segment = src?._segmentNo ? String(src._segmentNo) : ''
      if (isDemand && !enriched.demandNo && segment) {
        return { ...enriched, demandNo: segment }
      }
      return enriched
    })
  }, [editedRows, columnMapping, usesSegment, isDemand, multiSheetMapping, targetFields])

  const duplicateReport = useMemo(() => {
    if (!isPi) return null
    return findPIImportDuplicates(mappedPreview)
  }, [isPi, mappedPreview])

  const mismatchReport = useMemo(() => {
    if (!isPi) return null
    const piCurrency = usesImportCurrencyFlag ? importCurrency : defaultImportCurrency
    return findPIImportCatalogMismatches(
      mappedPreview,
      products,
      piCurrency,
      exchangeRates,
      currencySettings.productPriceTolerancePercent,
    )
  }, [
    isPi,
    mappedPreview,
    products,
    exchangeRates,
    currencySettings.productPriceTolerancePercent,
    usesImportCurrencyFlag,
    importCurrency,
    defaultImportCurrency,
  ])

  const confirmPiCurrency = usesImportCurrencyFlag ? importCurrency : defaultImportCurrency

  const confirmDocumentTotal = useMemo(() => {
    if (!isPi) return 0
    return sumImportRowAmounts(mappedPreview, exchangeRates)
  }, [isPi, mappedPreview, exchangeRates])

  const piSheetTotals = useMemo(() => {
    if (!isPi || !usesSegment) return null
    const parts = new Map<string, { amount: number; currency?: string }[]>()
    for (const row of mappedPreview) {
      const sheet = String(row._sheetName ?? '')
      if (!sheet) continue
      const list = parts.get(sheet) ?? []
      const currency = row.currency != null && row.currency !== '' ? String(row.currency) : undefined
      list.push({ amount: importRowAmount(row), currency })
      parts.set(sheet, list)
    }
    const totals: Record<string, number> = {}
    for (const [sheet, sheetParts] of parts) {
      totals[sheet] = totalInOneCurrency(sheetParts, exchangeRates)
    }
    return totals
  }, [isPi, usesSegment, mappedPreview, exchangeRates])

  const joinFieldHint = useMemo(() => {
    if (!multiSheetMapping) return null
    const joinField = pickCrossSheetJoinField(fieldSheetMapping, columnMapping, baseSheetName)
    if (!joinField) return '跨 Sheet 字段默认按行号对齐；映射主 Sheet 上的条码/SKU/货号后可按关联键匹配'
    return `跨 Sheet 字段将优先按「${FIELD_LABELS[joinField] ?? joinField}」关联匹配，否则按行号对齐`
  }, [multiSheetMapping, fieldSheetMapping, columnMapping, baseSheetName])

  const handleMergeDuplicates = () => {
    if (!isPi || !duplicateReport?.hasDuplicates) return
    const mergeResult = mergePIImportDuplicateRows(mappedPreview)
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
    setEditedRows((prev) =>
      applyPIMergeToEditedRows(
        prev as Record<string, string | number>[],
        mergeResult,
        columnMapping,
        multiSheetMapping,
      ) as ImportPreviewRow[],
    )
  }

  const handleConfirm = () => {
    if (isPi && duplicateReport && !confirmPIImportDespiteDuplicates(duplicateReport)) {
      return
    }
    onConfirm(mappedPreview, {
      fileName,
      fileType: 'excel',
      importMode,
      headers,
      columnMapping,
      documentFields,
      workbookBuffer: workbookBufferRef.current ?? undefined,
      sheetNames: selectedSheetNames,
      sheetSegmentMap,
      sheetPiDateMap: isPi ? sheetPiDateMap : undefined,
      namingColumn,
      namingMode,
      importCurrency: usesImportCurrencyFlag ? importCurrency : undefined,
    })
    if (onSaveTemplate && supplierName) onSaveTemplate(columnMapping)
    handleClose()
  }

  const updateCell = (rowIndex: number, col: string, value: string) => {
    setEditedRows((prev) =>
      prev.map((r) => (r._rowIndex === rowIndex ? { ...r, [col]: value, _uncertain: false } : r)),
    )
  }

  const updateMappedField = (rowIndex: number, field: string, value: string) => {
    if (multiSheetMapping) {
      updateCell(rowIndex, field, value)
      return
    }
    const header = columnMapping[field]
    if (header) {
      updateCell(rowIndex, header, value)
    }
  }

  const previewDisplayFields = isPi || multiSheetMapping ? targetFields : headers
  const previewMappedSlice = mappedPreview.slice(0, PREVIEW_ROW_LIMIT)

  const toggleSheet = (name: string) => {
    setSelectedSheetNames((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
    )
  }

  const importAllSheets = async () => {
    const all = excelSheetMetas.map((s) => s.name)
    setSelectedSheetNames(all)
    const segments =
      namingColumn &&
      namingMode !== 'manual' &&
      namingMode !== 'documentScan'
        ? deriveSheetSegmentMap(excelSheetMetas, namingColumn, namingMode)
        : sheetSegmentMap
    setSheetSegmentMap(segments)
    await applySheetsToPreview(all, segments)
    setStep('mapping')
  }

  const proceedFromSheetStep = async () => {
    if (selectedSheetNames.length === 0) {
      window.alert('请至少选择一个 Sheet')
      return
    }
    const selectedSheets = excelSheetMetas.filter((s) => selectedSheetNames.includes(s.name))
    const segments =
      usesSegment &&
      namingMode !== 'manual' &&
      namingMode !== 'documentScan' &&
      namingColumn
        ? deriveSheetSegmentMap(selectedSheets, namingColumn, namingMode)
        : sheetSegmentMap
    setSheetSegmentMap(segments)
    const buffer = workbookBufferRef.current
    if (buffer) refreshSheetPiMeta(buffer, selectedSheetNames)
    await applySheetsToPreview(selectedSheetNames, segments)
    setStep('mapping')
  }

  const stepLabel = (s: Step) => {
    switch (s) {
      case 'upload':
        return '上传'
      case 'sheet':
        return '选择 Sheet'
      case 'mapping':
        return '字段映射'
      case 'preview':
        return '预览修正'
      case 'confirm':
        return '确认导入'
    }
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={getImportWizardTitle(importMode)}
      wide={step !== 'mapping'}
      extraWide={step === 'mapping'}
    >
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {stepFlow.map((s, i) => (
          <span
            key={s}
            className={`rounded-full px-3 py-1 ${step === s ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-500'}`}
          >
            {i + 1}. {stepLabel(s)}
          </span>
        ))}
      </div>

      {loading && step !== 'upload' && (
        <p className="mb-3 text-sm text-indigo-600">正在解析 Excel 数据，请稍候...</p>
      )}

      {step === 'upload' && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {usesSegment
              ? isPi
                ? '选择 Excel 文件，每个 Sheet 将导入为独立 PI，可指定命名列作为 PI 号'
                : '选择 Excel 文件，每个 Sheet 可指定命名列作为号段批量导入'
              : '选择 Excel 文件 (.xlsx / .xls)，多 Sheet 时可选择导入范围'}
          </p>
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={(e) => {
              const files = e.target.files
              if (!files?.length) return
              processExcel(files[0])
            }}
            className="block w-full text-sm"
          />
          {loading && <p className="text-sm text-indigo-600">正在读取 Excel...</p>}
        </div>
      )}

      {step === 'sheet' && (
        <div className="space-y-4">
          <div className="rounded-lg bg-indigo-50 px-3 py-2 text-sm text-indigo-800">
            {usesSegment
              ? isPi
                ? `每个 Sheet 将导入为独立 PI。默认从表头区域的 INV. NO. / DATE 自动识别 PI 号与日期；也可改用命名列规则。`
                : `每个 Sheet 可对应一个${segmentLabel}。选择命名列后，可按列名或列首行值自动填充各 Sheet 的${segmentLabel}。`
              : '请选择要导入的工作表；不同字段可来自不同 Sheet。'}
            {estimatedTotalRows > 0 && (
              <span className="ml-2 text-indigo-600">
                （共约 {estimatedTotalRows.toLocaleString()} 行，确认前仅加载元数据以节省内存）
              </span>
            )}
          </div>

          {usesSegment && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="mb-3 text-sm font-medium text-slate-700">{segmentLabel}命名规则</div>
              <div className="grid gap-3 sm:grid-cols-2">
                {!(isPi && namingMode === 'documentScan') ? (
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-slate-600">命名列</span>
                    <select
                      value={namingColumn}
                      onChange={(e) => {
                        const col = e.target.value
                        setNamingColumn(col)
                        applyNamingRules(col, namingMode)
                      }}
                      className="rounded border border-slate-300 px-2 py-1.5"
                      disabled={isPi && namingMode === 'documentScan'}
                    >
                      <option value="">— 请选择列 —</option>
                      {namingColumnCandidates.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-sm text-indigo-950">
                    <p className="font-medium">自动识别规则</p>
                    <p className="mt-1 text-xs leading-relaxed text-indigo-900">
                      扫描 Sheet 前 20 行：在 <strong>INV. NO.</strong> 旁取 PI 号，在{' '}
                      <strong>DATE</strong> 旁取 PI 日期。无需选择命名列。
                    </p>
                  </div>
                )}
                <fieldset className="text-sm">
                  <legend className="mb-1 text-slate-600">命名方式</legend>
                  <div className="space-y-1">
                    {(
                      isPi
                        ? ([
                            ['documentScan', '从 INV. NO. / DATE 自动识别（推荐）'],
                            ['columnHeader', '使用命名列的列名作为 PI 号'],
                            ['firstValue', '使用命名列首行值作为 PI 号'],
                            ['manual', '手动填写（在字段映射步骤）'],
                          ] as const)
                        : ([
                            ['columnHeader', '使用各 Sheet 同列位置的列名作为号段'],
                            ['firstValue', '使用列首行值作为号段'],
                            ['manual', '手动填写'],
                          ] as const)
                    ).map(([mode, label]) => (
                      <label key={mode} className="flex cursor-pointer items-center gap-2">
                        <input
                          type="radio"
                          name="namingMode"
                          checked={namingMode === mode}
                          onChange={() => {
                            setNamingMode(mode)
                            applyNamingRules(namingColumn, mode)
                          }}
                        />
                        <span>{label.replace('PI 号', segmentLabel)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
            </div>
          )}

          <div className="max-h-80 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3">
            {excelSheetMetas.map((sheet) => {
              const checked = selectedSheetNames.includes(sheet.name)
              return (
                <div
                  key={sheet.name}
                  className={`flex flex-wrap items-center gap-3 rounded-lg border p-3 ${checked ? 'border-indigo-300 bg-indigo-50/50' : 'border-slate-200'}`}
                >
                  <label className="flex min-w-[140px] cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSheet(sheet.name)}
                      className="rounded"
                    />
                    <span className="font-medium text-slate-800">{sheet.name}</span>
                    <span className="text-xs text-slate-500">({sheet.rowCount} 行)</span>
                  </label>
                  {usesSegment && (
                    <span className="text-xs text-slate-500">（PI 号在下一步填写）</span>
                  )}
                </div>
              )
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            <Btn onClick={() => void proceedFromSheetStep()} disabled={loading}>
              下一步：字段映射 ({selectedSheetNames.length} 个 Sheet)
            </Btn>
            {usesSegment && excelSheetMetas.length > 1 && (
              <Btn variant="secondary" onClick={() => void importAllSheets()} disabled={loading}>
                一次性导入全部 Sheet（按{segmentLabel}）
              </Btn>
            )}
            <Btn
              variant="secondary"
              onClick={() => setSelectedSheetNames(excelSheetMetas.map((s) => s.name))}
            >
              全选
            </Btn>
            <Btn variant="secondary" onClick={() => setStep('upload')}>
              重新上传
            </Btn>
          </div>
        </div>
      )}

      {step === 'mapping' && (
        <div className="space-y-4">
          {selectedSheetNames.length > 0 && (
            <p className="text-sm text-slate-600">
              已选 Sheet: <strong>{selectedSheetNames.join('、')}</strong>
              {multiSheetMapping && (
                <span className="ml-1 text-slate-500">
                  （各字段可指定不同 Sheet；行设置按当前预览 Sheet 独立配置）
                </span>
              )}
              {usesSegment && isPi && selectedSheetNames.length > 0 && (
                <span className="ml-1 text-slate-500">（请在下方填写 PI 号）</span>
              )}
              {!usesSegment || !isPi ? (
                usesSegment ? ` — 未映射时将使用各 Sheet 对应${segmentLabel}` : null
              ) : null}
              {totalRows > 0 && (
                <span className="ml-2 text-slate-500">（将导入 {totalRows.toLocaleString()} 行数据）</span>
              )}
            </p>
          )}
          <p className="text-sm text-slate-600">
            切换到目标 Sheet 后，直接点击列头即可匹配；也可先在左侧点选字段。行设置按当前预览 Sheet 独立配置。
          </p>

          {multiSheetMapping && (
            <div className="flex flex-wrap items-end gap-4 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium text-slate-700">数据主 Sheet（决定导入行数）</span>
                <select
                  value={baseSheetName}
                  onChange={(e) => handleBaseSheetChange(e.target.value)}
                  className="min-w-[160px] rounded border border-slate-300 px-2 py-1.5"
                >
                  {selectedSheetNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {joinFieldHint && <p className="text-xs text-indigo-800">{joinFieldHint}</p>}
            </div>
          )}

          {usesSegment && isPi && selectedSheetNames.length > 0 && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3">
              <div className="mb-2 text-sm font-medium text-slate-800">PI 信息</div>
              {selectedSheetNames.length === 1 ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-slate-600">{selectedSheetNames[0]} · PI 号</span>
                    <input
                      value={sheetSegmentMap[selectedSheetNames[0]!] ?? ''}
                      onChange={(e) => handlePiNoChange(selectedSheetNames[0]!, e.target.value)}
                      className="rounded border border-indigo-300 bg-white px-3 py-2"
                      placeholder="如 25XL067"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-slate-600">PI 日期</span>
                    <input
                      type="date"
                      value={sheetPiDateMap[selectedSheetNames[0]!] ?? ''}
                      onChange={(e) => handlePiDateChange(selectedSheetNames[0]!, e.target.value)}
                      className="rounded border border-indigo-300 bg-white px-3 py-2"
                    />
                  </label>
                </div>
              ) : (
                <div className="space-y-2">
                  {selectedSheetNames.map((sheetName) => (
                    <div key={sheetName} className="grid gap-2 sm:grid-cols-[5rem_1fr_1fr] sm:items-end">
                      <span className="text-sm font-medium text-slate-700">{sheetName}</span>
                      <label className="text-sm">
                        <span className="mb-1 block text-slate-500">PI 号</span>
                        <input
                          value={sheetSegmentMap[sheetName] ?? ''}
                          onChange={(e) => handlePiNoChange(sheetName, e.target.value)}
                          className="w-full rounded border border-indigo-300 bg-white px-3 py-2"
                          placeholder="PI 编号"
                        />
                      </label>
                      <label className="text-sm">
                        <span className="mb-1 block text-slate-500">PI 日期</span>
                        <input
                          type="date"
                          value={sheetPiDateMap[sheetName] ?? ''}
                          onChange={(e) => handlePiDateChange(sheetName, e.target.value)}
                          className="w-full rounded border border-indigo-300 bg-white px-3 py-2"
                        />
                      </label>
                    </div>
                  ))}
                </div>
              )}
              <p className="mt-2 text-xs text-slate-500">
                清关 CI 等格式：系统会从上方的 INV. NO. / DATE 自动填入 PI 号与日期；未识别到时请手动填写，或在「选择
                Sheet」步骤用命名列规则。
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="w-full text-xs font-medium text-slate-600">
              当前 Sheet「{previewSheetName || rawGridSheetName}」的行设置
            </p>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">跳过前 N 行（空白/标题，不导入）</span>
              <input
                type="number"
                min={0}
                max={Math.max(0, rawGrid.length - 1)}
                value={skipLeadingRows}
                onChange={(e) => handleSkipLeadingRowsChange(Number(e.target.value) || 0)}
                className="w-28 rounded border border-slate-300 px-2 py-1.5"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">表头行（1-based）</span>
              <input
                type="number"
                min={skipLeadingRows + 1}
                max={rawGrid.length || 1}
                value={headerRowIndex + 1}
                onChange={(e) => {
                  const row = Math.max(skipLeadingRows, (Number(e.target.value) || 1) - 1)
                  void applyRowOptionsAndReparse({ headerRowIndex: row, headerRowManual: true })
                }}
                className="w-28 rounded border border-slate-300 px-2 py-1.5"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">表头下再跳过 M 行</span>
              <input
                type="number"
                min={0}
                value={skipRowsAfterHeader}
                onChange={(e) => handleSkipAfterHeaderChange(Number(e.target.value) || 0)}
                className="w-28 rounded border border-slate-300 px-2 py-1.5"
              />
            </label>
            <p className="text-xs text-slate-500">
              数据从第 {headerRowIndex + skipRowsAfterHeader + 2} 行开始读取；整行空白、或第 3/4 列（Column3、Column4）均为空的行会自动跳过。
            </p>
          </div>

          {documentFieldKeys.length > 0 && (
            <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-3">
              <div className="mb-2 text-sm font-medium text-sky-900">单据信息</div>
              <div className="grid gap-3 sm:grid-cols-2">
                {documentFieldKeys.map((field) => (
                  <label key={field} className="flex flex-col gap-1 text-sm">
                    <span className="font-medium text-slate-700">
                      {DOCUMENT_FIELD_LABELS[field] ?? field}
                    </span>
                    <input
                      value={documentFields[field] ?? ''}
                      onChange={(e) =>
                        setDocumentFields((prev) => ({ ...prev, [field]: e.target.value }))
                      }
                      className="rounded border border-slate-300 px-2 py-1.5"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
          {usesImportCurrencyFlag && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3">
              <ImportCurrencySelect
                value={importCurrency}
                presetCurrencies={currencySettings.presetCurrencies}
                onChange={setImportCurrency}
                hint="币种从系统预留列表选取，Excel 中的币种列将被忽略。"
              />
            </div>
          )}

          <ExcelMappingGrid
            grid={rawGrid}
            headerRowIndex={headerRowIndex}
            skipRowsAfterHeader={skipRowsAfterHeader}
            skipLeadingRows={skipLeadingRows}
            targetFields={targetFields}
            columnMapping={columnMapping}
            fieldSheetMapping={fieldSheetMapping}
            availableSheets={selectedSheetNames}
            previewSheetName={previewSheetName || rawGridSheetName}
            activeField={activeMappingField}
            onActiveFieldChange={handleActiveFieldChange}
            onPreviewSheetChange={handlePreviewSheetChange}
            onFieldSheetChange={handleFieldSheetChange}
            onHeaderRowChange={handleHeaderRowChange}
            onColumnMap={handleColumnMap}
            onColumnUnmap={handleColumnUnmap}
            totalRowCount={rawGridRowCount}
          />

          <div className="flex gap-2">
            <Btn onClick={() => setStep('preview')} disabled={loading}>
              下一步：预览
            </Btn>
            {showSheetStep && (
              <Btn variant="secondary" onClick={() => setStep('sheet')}>
                返回 Sheet 选择
              </Btn>
            )}
            <Btn variant="secondary" onClick={() => setStep('upload')}>
              重新上传
            </Btn>
          </div>
        </div>
      )}

      {step === 'preview' && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">识别不确定的单元格已标红，可直接修改</p>
          {isPi && (
            <PIImportDuplicatePanel report={duplicateReport} onMergeDuplicates={handleMergeDuplicates} />
          )}
          {isPi && <PIImportCatalogMismatchPanel report={mismatchReport} />}
          {totalRows > PREVIEW_ROW_LIMIT && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              数据量较大（共 {totalRows.toLocaleString()} 行），预览仅展示前 {PREVIEW_ROW_LIMIT}{' '}
              行。确认导入时将处理全部 {totalRows.toLocaleString()} 行。
            </div>
          )}
          <div className="max-h-80 overflow-auto rounded border">
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  {previewDisplayFields.map((h) => (
                    <th key={h} className="border-b px-2 py-1 text-left">
                      {isPi || multiSheetMapping
                        ? FIELD_LABELS[h] ?? h
                        : h === '_sheetName'
                          ? 'Sheet'
                          : h === '_piNo'
                            ? segmentLabel
                            : h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map((row, previewIndex) => (
                  <tr key={row._rowIndex}>
                    {previewDisplayFields.map((h) => (
                      <td key={h} className="border-b px-1 py-0.5">
                        {h.startsWith('_') ? (
                          <span className="text-slate-500">{String(row[h] ?? '')}</span>
                        ) : isPi ? (
                          <input
                            value={String(previewMappedSlice[previewIndex]?.[h] ?? '')}
                            onChange={(e) =>
                              updateMappedField(row._rowIndex as number, h, e.target.value)
                            }
                            className={`w-full min-w-[80px] rounded px-1 py-0.5 ${
                              isDuplicateImportCell(duplicateReport, previewIndex, h)
                                ? 'bg-amber-50 ring-1 ring-amber-400'
                                : isCatalogMismatchImportCell(mismatchReport, previewIndex, h)
                                  ? 'bg-sky-50 ring-1 ring-sky-400'
                                  : row._uncertain
                                    ? 'bg-red-50 ring-1 ring-red-300'
                                    : ''
                            }`}
                          />
                        ) : (
                          <input
                            value={String(row[h] ?? '')}
                            onChange={(e) => updateCell(row._rowIndex as number, h, e.target.value)}
                            className={`w-full min-w-[80px] rounded px-1 py-0.5 ${
                              row._uncertain ? 'bg-red-50 ring-1 ring-red-300' : ''
                            }`}
                          />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2">
            <Btn onClick={() => setStep('confirm')}>下一步：确认</Btn>
            <Btn variant="secondary" onClick={() => setStep('mapping')}>
              返回映射
            </Btn>
          </div>
        </div>
      )}

      {step === 'confirm' && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            即将导入 <strong>{mappedPreview.length.toLocaleString()}</strong> 条记录（{fileName}
            {selectedSheetNames.length > 0 && ` · ${selectedSheetNames.length} 个 Sheet`}）
          </p>
          {isPi && confirmDocumentTotal > 0 && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-sm text-indigo-950">
              <span className="text-slate-600">单据总金额：</span>
              <span className="font-semibold tabular-nums">
                {formatMoney(confirmDocumentTotal, confirmPiCurrency)}
              </span>
            </div>
          )}
          {isPi && (
            <PIImportDuplicatePanel
              report={duplicateReport}
              editableHint={false}
              onMergeDuplicates={handleMergeDuplicates}
            />
          )}
          {isPi && <PIImportCatalogMismatchPanel report={mismatchReport} />}
          {usesImportCurrencyFlag && (
            <ImportCurrencySelect
              value={importCurrency}
              presetCurrencies={currencySettings.presetCurrencies}
              onChange={setImportCurrency}
              hint="确认后将以此币种写入全部导入记录。"
            />
          )}
          {usesSegment && selectedSheetNames.length > 0 && (
            <div className="rounded bg-slate-50 px-3 py-2 text-xs text-slate-600">
              {isPi ? 'PI 分配' : `${segmentLabel}分配`}：
              {selectedSheetNames.map((n) => (
                <span key={n} className="mr-3">
                  {n} → {sheetSegmentMap[n] || n}
                  {isPi && sheetPiDateMap[n] ? ` · ${sheetPiDateMap[n]}` : ''}
                  {isPi && piSheetTotals?.[n] != null && piSheetTotals[n] > 0
                    ? ` · ${formatMoney(piSheetTotals[n], confirmPiCurrency)}`
                    : ''}
                  {isPi && '（独立 PI）'}
                </span>
              ))}
              {namingMode === 'documentScan' && isPi && (
                <span className="ml-2 text-slate-400">（INV. NO. / DATE 自动识别）</span>
              )}
              {namingColumn && namingMode !== 'manual' && namingMode !== 'documentScan' && (
                <span className="ml-2 text-slate-400">
                  （命名列: {namingColumn} · {namingMode === 'columnHeader' ? '列名' : '首行值'}）
                </span>
              )}
            </div>
          )}
          <div className="max-h-60 overflow-auto rounded border">
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  {targetFields.map((f) => (
                    <th key={f} className="border-b px-2 py-1 text-left">
                      {FIELD_LABELS[f]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {mappedPreview.slice(0, 20).map((row, i) => (
                  <tr key={i}>
                    {targetFields.map((f) => (
                      <td key={f} className="border-b px-2 py-1">
                        {String(row[f] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mappedPreview.length > 20 && (
            <p className="text-xs text-slate-500">
              仅展示前 20 行，共 {mappedPreview.length.toLocaleString()} 行
            </p>
          )}
          <div className="flex gap-2">
            <Btn onClick={handleConfirm}>确认导入</Btn>
            <Btn variant="secondary" onClick={() => setStep('preview')}>
              返回修正
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  )
}
