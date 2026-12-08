import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { db, subscribeWorkbench, uid } from '../db'
import { enrichStatusRowsWithShipments } from '../lib/shipmentSummary'
import { computeExceptionStats, computeStatusSummary, consolidateStatusRowsBySku } from '../lib/statusCalculation'
import { matchPILineToDemands, buildDemandLookup, type LineMatchResult } from '../lib/matching'
import { validatePILine, getRecognitionStatus } from '../lib/validation'
import { normalizeMatchKey, normalizeStr } from '../lib/utils'
import {
  SkuAliasIndex,
  rematchSeaShipmentLineToPI,
  validateSkuAliasMapping,
  findSkuAliasByOldKeys,
} from '../lib/skuAlias'
import type { SkuAliasImportRow, SkuAliasImportStats } from '../lib/skuAliasImport'
import { skuAliasImportRowToStorage } from '../lib/skuAliasImport'
import { mergeProductImports, type ProductImportResult } from '../lib/productImport'
import { mergeDemandImports } from '../lib/demandImport'
import {
  reconcileShipmentDemandSettlement,
  restoreDemandsFromSettlement,
} from '../lib/demandSettlement'
import {
  applyDatabaseBackup,
  buildSyncPackageFileName,
  collectDatabaseBackup,
  downloadBackupJson,
  mergeDatabaseBackup,
  parseBackupJson,
  readBackupFromFile,
  serializeBackup,
  type BackupSummary,
  type DatabaseBackupFile,
  type DatabaseImportMode,
} from '../lib/databaseBackup'
import { migrateLegacyEmbeddedImages, prepareBackupForSyncExport } from '../lib/sharedImageBackup'
import { persistProductImage } from '../lib/sharedImageClient'
import { normalizeSharedImageRef } from '../lib/sharedImage'
import {
  buildSeaShipmentRecords,
  type SeaFreightImportPreview,
} from '../lib/seaFreightCore'
import { piHeaderToLogisticsSnapshot, aggregatePiLogisticsFromShipments, piHeaderHasSeaFreightLogistics, collectPiIdsFromSeaShipmentLines } from '../lib/piLogistics'
import { isEmptyDraftPI } from '../lib/piImport'
import { mappedRowsToPILines } from '../lib/importConverters'
import { normalizePILineMoney, roundUnitPrice } from '../lib/amountTotals'
import {
  enrichPILinesWithProductImages,
  findProductBySkuCodeOrImageName,
  findProductBySkuOrCode,
  resolveProductImage,
} from '../lib/productImage'
import type {
  ImportTemplate,
  InventoryItem,
  OrderDemand,
  PIHeader,
  PILine,
  ProductMaster,
  SeaShipment,
  SeaShipmentLine,
  SourceType,
  StatusScope,
  StatusSummaryRow,
  ExchangeRateSettings,
  SupplierProductMapping,
  SkuAliasMapping,
  CurrencySettings,
} from '../types'
import { DEFAULT_EXCHANGE_RATES, normalizeCurrency } from '../lib/exchangeRate'
import {
  DEFAULT_CURRENCY_SETTINGS,
  ensurePresetCurrency,
  normalizePresetList,
  sanitizeCurrencySettings,
} from '../lib/currencySettings'

const ACTIVE_PI_KEY = 'pi-workbench-flow-activePiId'
const STATUS_SCOPE_KEY = 'pi-workbench-flow-statusScope'
const MANUAL_BINDINGS_KEY = 'pi-workbench-flow-manualBindings'
const EXCHANGE_SETTINGS_ID = 'default'
const CURRENCY_SETTINGS_ID = 'default'

function loadManualBindings(): Map<string, string> {
  try {
    const raw = sessionStorage.getItem(MANUAL_BINDINGS_KEY)
    if (!raw) return new Map()
    const parsed = JSON.parse(raw) as Record<string, string>
    return new Map(Object.entries(parsed))
  } catch {
    return new Map()
  }
}

function saveManualBindings(map: Map<string, string>) {
  sessionStorage.setItem(MANUAL_BINDINGS_KEY, JSON.stringify(Object.fromEntries(map)))
}

function replacePiLinesInAll(all: PILine[], piId: string, lines: PILine[]): PILine[] {
  return [...all.filter((l) => l.piId !== piId), ...lines]
}

export interface PIImportPackage {
  piNo: string
  sheetName?: string
  fileName: string
  sourceType: SourceType
  rows: Record<string, string | number>[]
  currency?: string
  supplierName?: string
  piDate?: string
  remark?: string
}

export interface SyncPackagePullSummary {
  imported: Array<{
    fileName: string
    exportedAt: string
    stats: DatabaseBackupFile['stats']
  }>
  skippedOlderCount: number
  pendingCount: number
}

interface WorkbenchState {
  products: ProductMaster[]
  inventory: InventoryItem[]
  demands: OrderDemand[]
  piHeaders: PIHeader[]
  piLineCounts: Record<string, number>
  allPiLines: PILine[]
  seaShipments: SeaShipment[]
  seaShipmentLines: SeaShipmentLine[]
  statusScope: StatusScope
  piHeader: PIHeader | null
  piLines: PILine[]
  mappings: SupplierProductMapping[]
  skuAliases: SkuAliasMapping[]
  templates: ImportTemplate[]
  manualBindings: Map<string, string>
  lineMatches: Map<string, LineMatchResult & { isUserConfirmed?: boolean }>
  statusRows: StatusSummaryRow[]
  exceptionStats: ReturnType<typeof computeExceptionStats>
  piImages: string[]
  loading: boolean
  refreshing: boolean
  exchangeRates: ExchangeRateSettings
  currencySettings: CurrencySettings
}

interface WorkbenchActions {
  refresh: () => Promise<void>
  setPIHeader: (header: Partial<PIHeader>) => void
  savePI: () => Promise<void>
  clearPI: () => Promise<void>
  setPILines: (lines: PILine[]) => void
  updatePILine: (id: string, patch: Partial<PILine>) => void
  confirmPILine: (id: string) => void
  confirmPILines: (ids: string[]) => void
  deletePILine: (id: string) => Promise<void>
  addProducts: (items: ProductMaster[]) => Promise<ProductImportResult>
  addInventory: (items: InventoryItem[]) => Promise<void>
  importInventoryFromExcel: (items: InventoryItem[]) => Promise<{ updated: number; added: number }>
  addDemands: (items: OrderDemand[]) => Promise<{ updated: number; added: number }>
  importPILines: (lines: PILine[]) => Promise<void>
  importPIBatch: (
    packages: PIImportPackage[],
    productCatalog?: ProductMaster[],
  ) => Promise<{ created: number }>
  switchPI: (piId: string) => Promise<void>
  updatePIHeaderById: (
    piId: string,
    fields: Pick<PIHeader, 'piNo' | 'supplierName' | 'piDate' | 'currency' | 'remark'>,
  ) => Promise<void>
  createNewPI: () => Promise<void>
  createManualPI: (
    header: Pick<PIHeader, 'piNo' | 'supplierName' | 'piDate' | 'currency' | 'remark'>,
    rows: Record<string, string | number>[],
    productCatalog?: ProductMaster[],
  ) => Promise<void>
  setStatusScope: (scope: StatusScope) => void
  setStatusSummaryActive: (active: boolean) => void
  confirmManualMatch: (piLineId: string, demandId: string) => Promise<void>
  saveMappingTemplate: (template: Omit<ImportTemplate, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
  getTemplateForSupplier: (supplierName: string, sourceType: ImportTemplate['sourceType']) => ImportTemplate | undefined
  recompute: () => Promise<void>
  setPIImages: (images: string[]) => void
  updateDemandTargetPrice: (demandId: string, targetPrice: number) => Promise<void>
  updateDemandDeliveryDate: (demandNo: string, sku: string, requiredDeliveryDate: string) => Promise<void>
  updateDemandGroupDeliveryDate: (demandNoKey: string, requiredDeliveryDate: string) => Promise<number>
  importProductImages: (rows: Record<string, string | number>[]) => Promise<{
    updated: number
    skipped: number
    skippedHasImage: number
  }>
  importPIImages: (rows: Record<string, string | number>[]) => Promise<{
    updated: number
    skipped: number
    skippedHasImage: number
  }>
  clearAllData: () => Promise<void>
  clearProducts: () => Promise<void>
  clearInventory: () => Promise<void>
  clearDemands: () => Promise<void>
  clearAllPIs: () => Promise<void>
  clearCurrentPILines: () => Promise<void>
  importSeaFreight: (file: File) => Promise<{
    matchedLineCount: number
    unmatchedLineCount: number
    affectedPiCount: number
    containerNo: string
  }>
  importSeaFreightPreview: (preview: SeaFreightImportPreview) => Promise<{
    matchedLineCount: number
    unmatchedLineCount: number
    affectedPiCount: number
    containerNo: string
  }>
  updateSeaShipmentLogistics: (
    shipmentId: string,
    patch: Partial<
      Pick<
        SeaShipment,
        | 'inTransitStatus'
        | 'warehouseArrivalStatus'
        | 'expectedArrivalDate'
        | 'warehouseArrivalDate'
        | 'shipmentDate'
        | 'remark'
        | 'freightCost'
        | 'freightCurrency'
      >
    >,
  ) => Promise<{ demandDeducted: number }>
  getSeaShipmentLines: (shipmentId: string) => Promise<SeaShipmentLine[]>
  deleteSeaShipment: (shipmentId: string) => Promise<void>
  clearAllSeaShipments: () => Promise<void>
  setExchangeBaseCurrency: (currency: string) => Promise<void>
  setExchangeRate: (currency: string, rate: number) => Promise<void>
  removeExchangeRate: (currency: string) => Promise<void>
  addPresetCurrency: (currency: string) => Promise<void>
  removePresetCurrency: (currency: string) => Promise<void>
  setDefaultProductCurrency: (currency: string) => Promise<void>
  setDefaultPICurrency: (currency: string) => Promise<void>
  setDefaultDemandCurrency: (currency: string) => Promise<void>
  setProductPriceTolerancePercent: (percent: number) => Promise<void>
  exportDatabaseBackup: () => Promise<BackupSummary>
  importDatabaseBackup: (file: File, mode: DatabaseImportMode) => Promise<BackupSummary>
  pullSyncPackagesFromNutstore: () => Promise<SyncPackagePullSummary>
  restoreDatabaseBackup: (file: File) => Promise<BackupSummary>
  addSkuAlias: (input: Omit<SkuAliasMapping, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
  updateSkuAlias: (
    id: string,
    input: Omit<SkuAliasMapping, 'id' | 'createdAt' | 'updatedAt'>,
  ) => Promise<void>
  deleteSkuAlias: (id: string) => Promise<void>
  importSkuAliases: (rows: SkuAliasImportRow[]) => Promise<SkuAliasImportStats>
}

const WorkbenchContext = createContext<(WorkbenchState & WorkbenchActions) | null>(null)

const defaultHeader = (currency = 'CNY'): PIHeader => ({
  id: uid('pi'),
  piNo: '',
  supplierName: '',
  piDate: new Date().toISOString().slice(0, 10),
  currency: normalizeCurrency(currency),
  sourceType: 'excel',
  fileName: '',
  importedAt: new Date().toISOString(),
  remark: '',
})

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [products, setProducts] = useState<ProductMaster[]>([])
  const [inventory, setInventory] = useState<InventoryItem[]>([])
  const [demands, setDemands] = useState<OrderDemand[]>([])
  const [piHeader, setPiHeaderState] = useState<PIHeader | null>(defaultHeader())
  const [piHeaders, setPiHeadersState] = useState<PIHeader[]>([])
  const [piLineCounts, setPiLineCounts] = useState<Record<string, number>>({})
  const [allPiLines, setAllPiLines] = useState<PILine[]>([])
  const [seaShipments, setSeaShipments] = useState<SeaShipment[]>([])
  const [seaShipmentLines, setSeaShipmentLines] = useState<SeaShipmentLine[]>([])
  const [statusScope, setStatusScopeState] = useState<StatusScope>(() => {
    const saved = sessionStorage.getItem(STATUS_SCOPE_KEY)
    return saved === 'all' ? 'all' : 'current'
  })
  const [piLines, setPiLinesState] = useState<PILine[]>([])
  const [mappings, setMappings] = useState<SupplierProductMapping[]>([])
  const [skuAliases, setSkuAliases] = useState<SkuAliasMapping[]>([])
  const [templates, setTemplates] = useState<ImportTemplate[]>([])
  const [manualBindings, setManualBindingsState] = useState<Map<string, string>>(() => loadManualBindings())
  const [piImages, setPIImages] = useState<string[]>([])
  const [exchangeRates, setExchangeRatesState] = useState<ExchangeRateSettings>(DEFAULT_EXCHANGE_RATES)
  const [currencySettings, setCurrencySettingsState] = useState<CurrencySettings>(DEFAULT_CURRENCY_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [statusSummaryActive, setStatusSummaryActiveState] = useState(false)
  const initialLoadDone = useRef(false)

  const EMPTY_LINE_MATCHES = useRef(
    new Map<string, LineMatchResult & { isUserConfirmed?: boolean }>(),
  ).current
  const EMPTY_EXCEPTION_STATS = useRef({
    notInPi: 0,
    partial: 0,
    over: 0,
    piNew: 0,
    pendingMatch: 0,
    priceAbnormal: 0,
    deliveryAbnormal: 0,
    infoMissing: 0,
  }).current

  const persistExchangeSettings = useCallback(async (settings: ExchangeRateSettings) => {
    const record = { id: EXCHANGE_SETTINGS_ID, ...settings }
    await db.exchangeSettings.put(record)
    setExchangeRatesState(settings)
  }, [])

  const persistCurrencySettings = useCallback(async (settings: CurrencySettings) => {
    const sanitized = sanitizeCurrencySettings(settings)
    const record = { id: CURRENCY_SETTINGS_ID, ...sanitized }
    await db.currencySettings.put(record)
    setCurrencySettingsState(sanitized)
  }, [])

  const setStatusScope = useCallback((scope: StatusScope) => {
    setStatusScopeState(scope)
    sessionStorage.setItem(STATUS_SCOPE_KEY, scope)
  }, [])

  const setStatusSummaryActive = useCallback((active: boolean) => {
    setStatusSummaryActiveState((prev) => (prev === active ? prev : active))
  }, [])

  const setManualBindings = useCallback((updater: Map<string, string> | ((prev: Map<string, string>) => Map<string, string>)) => {
    setManualBindingsState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      saveManualBindings(next)
      return next
    })
  }, [])

  const refresh = useCallback(async () => {
    const isInitialLoad = !initialLoadDone.current
    if (isInitialLoad) {
      setLoading(true)
    } else {
      setRefreshing(true)
    }
    const [p, inv, d, headers, lines, maps, aliases, tmpls, exchangeStored, currencyStored, shipments, shipmentLines] =
      await Promise.all([
      db.products.toArray(),
      db.inventory.toArray(),
      db.demands.toArray(),
      db.piHeaders.toArray(),
      db.piLines.toArray(),
      db.mappings.toArray(),
      db.skuAliases.toArray(),
      db.templates.toArray(),
      db.exchangeSettings.get(EXCHANGE_SETTINGS_ID),
      db.currencySettings.get(CURRENCY_SETTINGS_ID),
      db.seaShipments.toArray(),
      db.seaShipmentLines.toArray(),
    ])
    setProducts(p)
    setInventory(inv)
    setDemands(d)
    setMappings(maps)
    setSkuAliases(aliases)
    setTemplates(tmpls)
    if (exchangeStored) {
      const { id: _id, ...rest } = exchangeStored
      setExchangeRatesState(rest)
    } else {
      try {
        await db.exchangeSettings.put({ id: EXCHANGE_SETTINGS_ID, ...DEFAULT_EXCHANGE_RATES })
      } catch {
        /* non-admin cannot seed settings */
      }
      setExchangeRatesState(DEFAULT_EXCHANGE_RATES)
    }

    if (currencyStored) {
      const { id: _id, ...rest } = currencyStored
      setCurrencySettingsState(sanitizeCurrencySettings(rest))
    } else {
      try {
        await db.currencySettings.put({ id: CURRENCY_SETTINGS_ID, ...DEFAULT_CURRENCY_SETTINGS })
      } catch {
        /* non-admin cannot seed settings */
      }
      setCurrencySettingsState(DEFAULT_CURRENCY_SETTINGS)
    }

    const loadedCurrencySettings = currencyStored
      ? sanitizeCurrencySettings(currencyStored)
      : DEFAULT_CURRENCY_SETTINGS

    const sortedHeaders = [...headers].sort(
      (a, b) => new Date(a.importedAt).getTime() - new Date(b.importedAt).getTime(),
    )
    const lineCounts: Record<string, number> = {}
    for (const line of lines) {
      lineCounts[line.piId] = (lineCounts[line.piId] ?? 0) + 1
    }
    setPiLineCounts(lineCounts)
    setPiHeadersState(sortedHeaders)
    setSeaShipments(
      [...shipments].sort(
        (a, b) => new Date(b.importedAt).getTime() - new Date(a.importedAt).getTime(),
      ),
    )
    setSeaShipmentLines(shipmentLines)

    let allLines = [...lines]
    const { lines: enrichedAll, updated: imageUpdates } = enrichPILinesWithProductImages(allLines, p)
    allLines = enrichedAll
    setAllPiLines(allLines)

    const validLineIds = new Set(allLines.map((l) => l.id))
    setManualBindings((prev) => {
      const next = new Map<string, string>()
      for (const [lineId, demandId] of prev) {
        if (validLineIds.has(lineId)) next.set(lineId, demandId)
      }
      return next
    })

    const savedActiveId = sessionStorage.getItem(ACTIVE_PI_KEY)
    const active =
      sortedHeaders.find((h) => h.id === savedActiveId) ??
      sortedHeaders[sortedHeaders.length - 1]

    if (active) {
      setPiHeaderState(active)
      setPiLinesState(allLines.filter((l) => l.piId === active.id))
      sessionStorage.setItem(ACTIVE_PI_KEY, active.id)
    } else {
      const draft = defaultHeader(
        ensurePresetCurrency(
          loadedCurrencySettings.defaultPICurrency,
          loadedCurrencySettings.presetCurrencies,
        ),
      )
      try {
        await db.piHeaders.put(draft)
        setPiHeaderState(draft)
        setPiHeadersState([draft])
        setPiLineCounts({ [draft.id]: 0 })
        setPiLinesState([])
        sessionStorage.setItem(ACTIVE_PI_KEY, draft.id)
      } catch {
        setPiHeaderState(null)
        setPiHeadersState([])
        setPiLinesState([])
      }
    }
    initialLoadDone.current = true
    setLoading(false)
    setRefreshing(false)

    if (imageUpdates.length > 0) {
      void db.piLines.bulkPut(imageUpdates).catch(() => {})
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    let timer = 0
    const unsubscribe = subscribeWorkbench((event) => {
      if (event.selfWrite) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void refresh()
      }, 400)
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [refresh])

  const sharedImageMigrationDone = useRef(false)
  useEffect(() => {
    if (sharedImageMigrationDone.current || !window.desktop?.migrateSharedImage) return
    sharedImageMigrationDone.current = true
    void migrateLegacyEmbeddedImages().then((result) => {
      if (result.products > 0 || result.piLines > 0) {
        void refresh()
      }
    })
  }, [refresh])

  const piHeaderById = useMemo(
    () => new Map(piHeaders.map((h) => [h.id, piHeaderToLogisticsSnapshot(h)])),
    [piHeaders],
  )

  const skuAliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])

  const demandLookup = useMemo(() => buildDemandLookup(demands, skuAliasIndex), [demands, skuAliasIndex])

  const scopedPiLines = statusScope === 'all' ? allPiLines : piLines

  const statusSummary = useMemo(() => {
    if (!statusSummaryActive) {
      return {
        lineMatches: EMPTY_LINE_MATCHES,
        statusRows: [] as StatusSummaryRow[],
        exceptionStats: EMPTY_EXCEPTION_STATS,
      }
    }

    const headerById = new Map(piHeaders.map((h) => [h.id, h]))
    const lineMatches = new Map<string, LineMatchResult & { isUserConfirmed?: boolean }>()
    for (const line of allPiLines) {
      const header = headerById.get(line.piId)
      const supplierName = header?.supplierName ?? ''
      const result = matchPILineToDemands(
        line,
        demands,
        mappings,
        supplierName,
        demandLookup,
        skuAliasIndex,
      )
      const manual = manualBindings.get(line.id)
      if (manual) {
        lineMatches.set(line.id, { ...result, demandId: manual, isUserConfirmed: true, method: 'manual' })
      } else {
        lineMatches.set(line.id, result)
      }
    }

    if (statusScope === 'current' && !piHeader) {
      return { lineMatches, statusRows: [], exceptionStats: EMPTY_EXCEPTION_STATS }
    }
    if (scopedPiLines.length === 0 && demands.length === 0) {
      return { lineMatches, statusRows: [], exceptionStats: EMPTY_EXCEPTION_STATS }
    }

    const statusRows = enrichStatusRowsWithShipments(
      consolidateStatusRowsBySku(
        computeStatusSummary({
          piLines: scopedPiLines,
          demands,
          products,
          lineMatches,
          manualBindings,
          piHeaderById,
          exchangeRates,
          aliasIndex: skuAliasIndex,
        }),
        scopedPiLines,
        skuAliasIndex,
        piHeaderById,
      ),
      seaShipments,
      seaShipmentLines,
      allPiLines,
      skuAliasIndex,
    )
    const exceptionStats = computeExceptionStats(statusRows)
    return { lineMatches, statusRows, exceptionStats }
  }, [
    statusSummaryActive,
    allPiLines,
    piHeaders,
    demands,
    mappings,
    manualBindings,
    demandLookup,
    skuAliasIndex,
    statusScope,
    piHeader,
    scopedPiLines,
    products,
    piHeaderById,
    exchangeRates,
    seaShipments,
    seaShipmentLines,
    EMPTY_LINE_MATCHES,
    EMPTY_EXCEPTION_STATS,
  ])

  const { lineMatches, statusRows, exceptionStats } = statusSummary

  const recompute = useCallback(async () => {
    await refresh()
  }, [refresh])

  useEffect(() => {
    if (loading || !piHeader) return
    const timer = window.setTimeout(() => {
      void db.piHeaders.put(piHeader)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [piHeader, loading])

  const setPIHeader = useCallback((patch: Partial<PIHeader>) => {
    setPiHeaderState((prev) => (prev ? { ...prev, ...patch } : { ...defaultHeader(), ...patch }))
  }, [])

  const persistCurrentPI = useCallback(async () => {
    if (!piHeader) return
    await db.savePi(piHeader, piLines)
    setPiLineCounts((prev) => ({ ...prev, [piHeader.id]: piLines.length }))
    setPiHeadersState((prev) => {
      const idx = prev.findIndex((h) => h.id === piHeader.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = piHeader
        return next
      }
      return [...prev, piHeader]
    })
    setAllPiLines((prev) => replacePiLinesInAll(prev, piHeader.id, piLines))
  }, [piHeader, piLines])

  const savePI = useCallback(async () => {
    await persistCurrentPI()
  }, [persistCurrentPI])

  const clearPI = useCallback(async () => {
    if (piHeader) {
      const removedLineIds = allPiLines.filter((l) => l.piId === piHeader.id).map((l) => l.id)
      await db.adminClear('one_pi', piHeader.id)
      setPiHeadersState((prev) => prev.filter((h) => h.id !== piHeader.id))
      setPiLineCounts((prev) => {
        const next = { ...prev }
        delete next[piHeader.id]
        return next
      })
      setAllPiLines((prev) => prev.filter((l) => l.piId !== piHeader.id))
      if (removedLineIds.length) {
        setManualBindings((prev) => {
          const next = new Map(prev)
          for (const id of removedLineIds) next.delete(id)
          return next
        })
      }
    }

    const remaining = piHeaders.filter((h) => h.id !== piHeader?.id)
    if (remaining.length > 0) {
      const next = remaining[remaining.length - 1]
      const lines = await db.piLines.where('piId').equals(next.id).toArray()
      setPiHeaderState(next)
      setPiLinesState(lines)
      setAllPiLines((prev) => replacePiLinesInAll(prev, next.id, lines))
      sessionStorage.setItem(ACTIVE_PI_KEY, next.id)
    } else {
      const draft = defaultHeader(
        ensurePresetCurrency(currencySettings.defaultPICurrency, currencySettings.presetCurrencies),
      )
      await db.piHeaders.put(draft)
      setPiHeaderState(draft)
      setPiHeadersState([draft])
      setPiLinesState([])
      setPiLineCounts({ [draft.id]: 0 })
      sessionStorage.setItem(ACTIVE_PI_KEY, draft.id)
    }

    setPIImages([])
  }, [piHeader, piHeaders, allPiLines, setManualBindings, currencySettings])

  const switchPI = useCallback(
    async (piId: string) => {
      if (piHeader?.id === piId) return
      await persistCurrentPI()

      const header = piHeaders.find((h) => h.id === piId)
      if (!header) return

      const lines = await db.piLines.where('piId').equals(piId).toArray()
      const { lines: enriched } = enrichPILinesWithProductImages(lines, products)
      if (enriched.some((l, i) => l.productImage !== lines[i]?.productImage)) {
        const changed = enriched.filter((l, i) => l.productImage !== lines[i]?.productImage)
        await db.piLines.bulkPut(changed)
      }
      setPiHeaderState(header)
      setPiLinesState(enriched)
      setAllPiLines((prev) => replacePiLinesInAll(prev, piId, enriched))
      setPIImages([])
      sessionStorage.setItem(ACTIVE_PI_KEY, piId)
    },
    [piHeader, piHeaders, persistCurrentPI, products],
  )

  const updatePIHeaderById = useCallback(
    async (
      piId: string,
      fields: Pick<PIHeader, 'piNo' | 'supplierName' | 'piDate' | 'currency' | 'remark'>,
    ) => {
      const existing = piHeaders.find((h) => h.id === piId) ?? (piHeader?.id === piId ? piHeader : null)
      if (!existing) return

      const updated: PIHeader = {
        ...existing,
        piNo: fields.piNo.trim(),
        supplierName: fields.supplierName?.trim() ?? '',
        piDate: fields.piDate || new Date().toISOString().slice(0, 10),
        currency: ensurePresetCurrency(fields.currency, currencySettings.presetCurrencies),
        remark: fields.remark?.trim() ?? '',
      }

      await db.piHeaders.put(updated)
      setPiHeadersState((prev) => prev.map((h) => (h.id === piId ? updated : h)))
      if (piHeader?.id === piId) setPiHeaderState(updated)
    },
    [piHeaders, piHeader, currencySettings.presetCurrencies],
  )

  const createNewPI = useCallback(async () => {
    await persistCurrentPI()
    const header = defaultHeader(
      ensurePresetCurrency(currencySettings.defaultPICurrency, currencySettings.presetCurrencies),
    )
    await db.piHeaders.put(header)
    setPiHeadersState((prev) => [...prev, header])
    setPiLineCounts((prev) => ({ ...prev, [header.id]: 0 }))
    setPiHeaderState(header)
    setPiLinesState([])
    setPIImages([])
    sessionStorage.setItem(ACTIVE_PI_KEY, header.id)
  }, [persistCurrentPI, currencySettings])

  const createManualPI = useCallback(
    async (
      fields: Pick<PIHeader, 'piNo' | 'supplierName' | 'piDate' | 'currency' | 'remark'>,
      rows: Record<string, string | number>[],
      productCatalog?: ProductMaster[],
    ) => {
      await persistCurrentPI()
      const catalog = productCatalog ?? products
      const headerCurrency = ensurePresetCurrency(
        fields.currency,
        currencySettings.presetCurrencies,
      )
      const header: PIHeader = {
        id: uid('pi'),
        piNo: fields.piNo.trim(),
        supplierName: fields.supplierName?.trim() ?? '',
        piDate: fields.piDate || new Date().toISOString().slice(0, 10),
        currency: headerCurrency,
        sourceType: 'manual',
        fileName: 'manual-entry',
        importedAt: new Date().toISOString(),
        remark: fields.remark?.trim() ?? '',
      }
      const lines = mappedRowsToPILines(rows, header.id, header.currency, catalog).map((l) => {
        const issues = validatePILine(l)
        return { ...l, recognitionStatus: getRecognitionStatus(issues) }
      })

      await db.savePi(header, lines)

      const allHeaders = await db.piHeaders.toArray()
      const sorted = allHeaders.sort(
        (a, b) => new Date(a.importedAt).getTime() - new Date(b.importedAt).getTime(),
      )
      const allLines = await db.piLines.toArray()
      const lineCounts: Record<string, number> = {}
      for (const line of allLines) {
        lineCounts[line.piId] = (lineCounts[line.piId] ?? 0) + 1
      }

      setPiHeadersState(sorted)
      setPiLineCounts(lineCounts)
      setAllPiLines(allLines)
      setPiHeaderState(header)
      setPiLinesState(lines)
      setPIImages([])
      sessionStorage.setItem(ACTIVE_PI_KEY, header.id)
      await refresh()
    },
    [persistCurrentPI, products, currencySettings, refresh],
  )

  const setPILines = useCallback(
    (lines: PILine[]) => {
      const validated = lines.map((l) => {
        const issues = validatePILine(l)
        return { ...l, recognitionStatus: getRecognitionStatus(issues) }
      })
      setPiLinesState(validated)
      if (piHeader) {
        setAllPiLines((prev) => replacePiLinesInAll(prev, piHeader.id, validated))
        setPiLineCounts((prev) => ({ ...prev, [piHeader.id]: validated.length }))
        void db.savePi(piHeader, validated)
      }
    },
    [piHeader],
  )

  const applyPILinePatch = useCallback(
    (line: PILine, patch: Partial<PILine>): PILine => {
      let updated = { ...line, ...patch }
      if (patch.processMeta) {
        updated.processMeta = { ...line.processMeta, ...patch.processMeta }
      }
      if (
        !patch.userConfirmed &&
        Object.keys(patch).some((k) =>
          ['quantity', 'unitPrice', 'totalAmount', 'sku', 'productCode', 'currency', 'deliveryDate'].includes(k),
        )
      ) {
        updated.userConfirmed = false
      }
      if (!updated.productImage && (patch.sku !== undefined || patch.productCode !== undefined)) {
        const img = resolveProductImage(updated.sku, updated.productCode, products)
        if (img) updated = { ...updated, productImage: img }
      }
      updated = { ...updated, ...normalizePILineMoney(updated) }
      const issues = validatePILine(updated)
      if (updated.userConfirmed) {
        updated.recognitionStatus = issues.some((i) => i.severity === 'error') ? 'error' : 'manual'
      } else {
        updated.recognitionStatus = getRecognitionStatus(issues)
      }
      return updated
    },
    [products],
  )

  const updatePILine = useCallback(
    (id: string, patch: Partial<PILine>) => {
      let updatedLine: PILine | undefined
      setPiLinesState((prev) =>
        prev.map((l) => {
          if (l.id !== id) return l
          updatedLine = applyPILinePatch(l, patch)
          return updatedLine
        }),
      )
      setAllPiLines((prev) =>
        prev.map((l) => {
          if (l.id !== id) return l
          return updatedLine ?? applyPILinePatch(l, patch)
        }),
      )
      if (updatedLine) {
        void db.piLines.put(updatedLine)
      }
    },
    [applyPILinePatch],
  )

  const applyPILineConfirm = useCallback(
    (line: PILine): PILine => {
      const issues = validatePILine(line)
      if (issues.some((i) => i.severity === 'error')) return line
      return { ...line, userConfirmed: true, recognitionStatus: 'manual' }
    },
    [],
  )

  const confirmPILine = useCallback(
    (id: string) => {
      let updatedLine: PILine | undefined
      setPiLinesState((prev) =>
        prev.map((l) => {
          if (l.id !== id) return l
          updatedLine = applyPILineConfirm(l)
          return updatedLine
        }),
      )
      setAllPiLines((prev) =>
        prev.map((l) => {
          if (l.id !== id) return l
          return updatedLine ?? applyPILineConfirm(l)
        }),
      )
      if (updatedLine && updatedLine.userConfirmed) {
        void db.piLines.put(updatedLine)
      }
    },
    [applyPILineConfirm],
  )

  const confirmPILines = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return
      const idSet = new Set(ids)
      const updated: PILine[] = []
      setPiLinesState((prev) =>
        prev.map((l) => {
          if (!idSet.has(l.id)) return l
          const next = applyPILineConfirm(l)
          if (next.userConfirmed) updated.push(next)
          return next
        }),
      )
      setAllPiLines((prev) =>
        prev.map((l) => {
          if (!idSet.has(l.id)) return l
          const next = applyPILineConfirm(l)
          return next
        }),
      )
      if (updated.length) void db.piLines.bulkPut(updated)
    },
    [applyPILineConfirm],
  )

  const deletePILine = useCallback(
    async (id: string) => {
      const target = allPiLines.find((l) => l.id === id)
      await db.piLines.delete(id)
      setPiLinesState((prev) => {
        const next = prev.filter((l) => l.id !== id)
        if (target && piHeader?.id === target.piId) {
          setPiLineCounts((counts) => ({ ...counts, [target.piId]: next.length }))
        }
        return next
      })
      setAllPiLines((prev) => {
        const next = prev.filter((l) => l.id !== id)
        if (target) {
          const remaining = next.filter((l) => l.piId === target.piId).length
          setPiLineCounts((counts) => ({ ...counts, [target.piId]: remaining }))
        }
        return next
      })
      setManualBindings((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
    },
    [allPiLines, piHeader, setManualBindings],
  )

  const addInventory = useCallback(async (items: InventoryItem[]) => {
    await db.inventory.bulkPut(items)
    setInventory((prev) => [...prev, ...items])
  }, [])

  const importInventoryFromExcel = useCallback(async (items: InventoryItem[]) => {
    const bySku = new Map<string, InventoryItem>()
    const byCode = new Map<string, InventoryItem>()
    const resultMap = new Map<string, InventoryItem>()

    for (const item of inventory) {
      resultMap.set(item.id, { ...item })
      if (item.sku) bySku.set(normalizeStr(item.sku), item)
      if (item.productCode) byCode.set(normalizeStr(item.productCode), item)
    }

    let updated = 0
    let added = 0
    const now = new Date().toISOString()

    for (const item of items) {
      const existing =
        (item.sku && bySku.get(normalizeStr(item.sku))) ||
        (item.productCode && byCode.get(normalizeStr(item.productCode)))

      if (existing) {
        const merged: InventoryItem = {
          ...existing,
          sku: item.sku || existing.sku,
          productCode: item.productCode || existing.productCode,
          productName: item.productName || existing.productName,
          currentStock: item.currentStock,
          availableStock: item.availableStock,
          inboundStock: item.inboundStock,
          updatedAt: now,
        }
        resultMap.set(existing.id, merged)
        if (merged.sku) bySku.set(normalizeStr(merged.sku), merged)
        if (merged.productCode) byCode.set(normalizeStr(merged.productCode), merged)
        updated++
      } else {
        const newItem: InventoryItem = { ...item, updatedAt: now }
        resultMap.set(newItem.id, newItem)
        if (newItem.sku) bySku.set(normalizeStr(newItem.sku), newItem)
        if (newItem.productCode) byCode.set(normalizeStr(newItem.productCode), newItem)
        added++
      }
    }

    const records = Array.from(resultMap.values())
    await db.inventory.bulkPut(records)
    setInventory(records)
    await refresh()
    return { updated, added }
  }, [inventory, refresh])

  const addDemands = useCallback(async (items: OrderDemand[]) => {
    const { demands: merged, updated, added } = mergeDemandImports(demands, items)
    await db.demands.bulkPut(merged)
    setDemands(merged)
    await refresh()
    return { updated, added }
  }, [demands, refresh])

  /** 将所有 PI 明细行与产品主数据图片按 SKU / 产品编号对齐 */
  const syncAllPILineImagesFromProducts = useCallback(
    async (productList: ProductMaster[]) => {
      const allLines = await db.piLines.toArray()
      const { lines: enrichedAll, updated } = enrichPILinesWithProductImages(allLines, productList)
      if (updated.length === 0) return 0

      await db.piLines.bulkPut(updated)
      setAllPiLines(enrichedAll)
      if (piHeader) {
        const activeLines = enrichedAll.filter((l) => l.piId === piHeader.id)
        setPiLinesState(activeLines)
      }
      return updated.length
    },
    [piHeader],
  )

  const addProducts = useCallback(async (items: ProductMaster[]) => {
    const { products: merged, result } = mergeProductImports(products, items)
    await db.replaceProducts(merged)
    setProducts(merged)
    await syncAllPILineImagesFromProducts(merged)
    await refresh()
    return result
  }, [products, syncAllPILineImagesFromProducts, refresh])

  const importPILines = useCallback(
    async (lines: PILine[]) => {
      if (!piHeader) return
      const { lines: withImages } = enrichPILinesWithProductImages(lines, products)
      const withPiId = withImages.map((l) => {
        const issues = validatePILine({ ...l, piId: piHeader.id })
        return { ...l, piId: piHeader.id, recognitionStatus: getRecognitionStatus(issues) }
      })
      setPiLinesState(withPiId)
      await db.savePi(piHeader, withPiId)
      setPiLineCounts((prev) => ({ ...prev, [piHeader.id]: withPiId.length }))
      setAllPiLines((prev) => replacePiLinesInAll(prev, piHeader.id, withPiId))
      setPiHeadersState((prev) => {
        const idx = prev.findIndex((h) => h.id === piHeader.id)
        if (idx >= 0) return prev
        return [...prev, piHeader]
      })
      await refresh()
    },
    [piHeader, products, refresh],
  )

  const importPIBatch = useCallback(
    async (packages: PIImportPackage[], productCatalog?: ProductMaster[]) => {
      if (packages.length === 0) return { created: 0 }

      const catalog = productCatalog ?? products

      const baseSupplier = piHeader?.supplierName ?? ''
      const fallbackCurrency = ensurePresetCurrency(
        currencySettings.defaultPICurrency,
        currencySettings.presetCurrencies,
      )
      const basePiDate = piHeader?.piDate ?? new Date().toISOString().slice(0, 10)

      if (piHeader && isEmptyDraftPI(piHeader, piLines.length)) {
        await db.piHeaders.delete(piHeader.id)
        setPiHeadersState((prev) => prev.filter((h) => h.id !== piHeader.id))
        setPiLineCounts((prev) => {
          const next = { ...prev }
          delete next[piHeader.id]
          return next
        })
        setAllPiLines((prev) => prev.filter((l) => l.piId !== piHeader.id))
      } else {
        await persistCurrentPI()
      }

      const newHeaders: PIHeader[] = []
      const importedAt = new Date().toISOString()

      for (const pkg of packages) {
        const headerCurrency = ensurePresetCurrency(
          pkg.currency ?? fallbackCurrency,
          currencySettings.presetCurrencies,
        )
        const header: PIHeader = {
          id: uid('pi'),
          piNo: pkg.piNo,
          supplierName: pkg.supplierName?.trim() || baseSupplier,
          piDate: pkg.piDate || basePiDate,
          currency: headerCurrency,
          sourceType: pkg.sourceType,
          fileName: pkg.fileName,
          importedAt,
          remark: pkg.remark?.trim() || undefined,
        }
        const lines = mappedRowsToPILines(pkg.rows, header.id, header.currency, catalog).map((l) => {
          const issues = validatePILine(l)
          return { ...l, recognitionStatus: getRecognitionStatus(issues) }
        })
        await db.savePi(header, lines)
        newHeaders.push(header)
      }

      const allHeaders = await db.piHeaders.toArray()
      const sorted = allHeaders.sort(
        (a, b) => new Date(a.importedAt).getTime() - new Date(b.importedAt).getTime(),
      )
      const allLines = await db.piLines.toArray()
      const lineCounts: Record<string, number> = {}
      for (const line of allLines) {
        lineCounts[line.piId] = (lineCounts[line.piId] ?? 0) + 1
      }

      setPiHeadersState(sorted)
      setPiLineCounts(lineCounts)
      setAllPiLines(allLines)

      const first = newHeaders[0]
      setPiHeaderState(first)
      setPiLinesState(allLines.filter((l) => l.piId === first.id))
      setPIImages([])
      sessionStorage.setItem(ACTIVE_PI_KEY, first.id)
      if (newHeaders.length > 1) {
        setStatusScope('all')
      }

      await syncAllPILineImagesFromProducts(catalog)

      await refresh()
      return { created: newHeaders.length }
    },
    [piHeader, piLines, persistCurrentPI, setStatusScope, products, syncAllPILineImagesFromProducts, currencySettings, refresh],
  )

  const confirmManualMatch = useCallback(
    async (piLineId: string, demandId: string) => {
      if (!piHeader) return
      const piLine = piLines.find((l) => l.id === piLineId)
      const demand = demands.find((d) => d.id === demandId)
      if (!piLine || !demand) return

      setManualBindings((prev) => new Map(prev).set(piLineId, demandId))

      const mapping: SupplierProductMapping = {
        id: uid('map'),
        supplierName: piHeader.supplierName,
        supplierProductNo: piLine.supplierProductNo,
        piProductName: piLine.productName,
        mappedSku: demand.sku,
        mappedProductCode: demand.productCode,
        confirmedAt: new Date().toISOString(),
      }
      await db.mappings.put(mapping)
      setMappings((prev) => [
        ...prev.filter(
          (m) =>
            !(
              m.supplierName === mapping.supplierName &&
              m.supplierProductNo === mapping.supplierProductNo
            ),
        ),
        mapping,
      ])
    },
    [piHeader, piLines, demands, setManualBindings],
  )

  const saveMappingTemplate = useCallback(
    async (template: Omit<ImportTemplate, 'id' | 'createdAt' | 'updatedAt'>) => {
      const existing = templates.find(
        (t) => t.supplierName === template.supplierName && t.sourceType === template.sourceType,
      )
      const record: ImportTemplate = {
        id: existing?.id ?? uid('tpl'),
        ...template,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      await db.templates.put(record)
      setTemplates((prev) => [...prev.filter((t) => t.id !== record.id), record])
    },
    [templates],
  )

  const getTemplateForSupplier = useCallback(
    (supplierName: string, sourceType: ImportTemplate['sourceType']) =>
      templates.find((t) => t.supplierName === supplierName && t.sourceType === sourceType),
    [templates],
  )

  const updateDemandTargetPrice = useCallback(async (demandId: string, targetPrice: number) => {
    const rounded = roundUnitPrice(targetPrice)
    await db.demands.update(demandId, { targetPrice: rounded })
    setDemands((prev) => prev.map((d) => (d.id === demandId ? { ...d, targetPrice: rounded } : d)))
  }, [])

  const updateDemandDeliveryDate = useCallback(
    async (demandNo: string, sku: string, requiredDeliveryDate: string) => {
      const normalizedNo = normalizeStr(demandNo)
      const normalizedSku = normalizeStr(sku)
      const nextDate = requiredDeliveryDate.trim() || undefined
      const ids = new Set(
        demands
          .filter(
            (d) => normalizeStr(d.demandNo) === normalizedNo && normalizeStr(d.sku) === normalizedSku,
          )
          .map((d) => d.id),
      )
      if (ids.size === 0) return

      await db.demands.bulkUpdate(
        [...ids].map((id) => ({ key: id, changes: { requiredDeliveryDate: nextDate } })),
      )
      setDemands((prev) =>
        prev.map((d) => (ids.has(d.id) ? { ...d, requiredDeliveryDate: nextDate } : d)),
      )
    },
    [demands],
  )

  const updateDemandGroupDeliveryDate = useCallback(
    async (demandNoKey: string, requiredDeliveryDate: string) => {
      const nextDate = requiredDeliveryDate.trim() || undefined
      const ids = new Set(
        demands
          .filter((d) => {
            const no = normalizeStr(d.demandNo)
            if (demandNoKey === '__empty__') return !no
            return no === normalizeStr(demandNoKey)
          })
          .map((d) => d.id),
      )
      if (ids.size === 0) return 0

      await db.demands.bulkUpdate(
        [...ids].map((id) => ({ key: id, changes: { requiredDeliveryDate: nextDate } })),
      )
      setDemands((prev) =>
        prev.map((d) => (ids.has(d.id) ? { ...d, requiredDeliveryDate: nextDate } : d)),
      )
      return ids.size
    },
    [demands],
  )

  const importProductImages = useCallback(
    async (rows: Record<string, string | number>[]) => {
      let updated = 0
      let skipped = 0
      let skippedHasImage = 0
      let nextProducts = products

      for (const row of rows) {
        const rawImage = String(row.productImage ?? '')
        if (!rawImage) {
          skipped++
          continue
        }

        const sku = String(row.sku ?? '')
        const productCode = String(row.productCode ?? '')
        const imageName = String(row.imageName ?? '')
        const matchedId = String(row.matchedProductId ?? '')

        let existing = matchedId ? nextProducts.find((p) => p.id === matchedId) : undefined
        if (!existing) {
          existing = findProductBySkuCodeOrImageName(sku, productCode, imageName, nextProducts)
        }

        if (existing?.productImage) {
          skippedHasImage++
          continue
        }

        if (existing) {
          const image = normalizeSharedImageRef(
            await persistProductImage(existing.sku, existing.productCode, rawImage),
          )
          await db.products.update(existing.id, { productImage: image })
          nextProducts = nextProducts.map((p) =>
            p.id === existing!.id ? { ...p, productImage: image } : p,
          )
          updated++
        } else {
          skipped++
        }
      }

      setProducts(nextProducts)
      await syncAllPILineImagesFromProducts(nextProducts)
      await refresh()

      return { updated, skipped, skippedHasImage }
    },
    [products, syncAllPILineImagesFromProducts, refresh],
  )

  const importPIImages = useCallback(
    async (rows: Record<string, string | number>[]) => {
      if (!piHeader) return { updated: 0, skipped: 0, skippedHasImage: 0 }

      let updated = 0
      let skipped = 0
      let skippedHasImage = 0
      let nextAll = allPiLines

      for (const row of rows) {
        const rawImage = String(row.productImage ?? '')
        if (!rawImage) {
          skipped++
          continue
        }

        const sku = String(row.sku ?? '')
        const productCode = String(row.productCode ?? '')
        const matchedLineId = String(row.matchedPILineId ?? '')

        let line = matchedLineId ? nextAll.find((l) => l.id === matchedLineId) : undefined
        if (!line) {
          const skuNorm = normalizeMatchKey(sku)
          const codeNorm = normalizeMatchKey(productCode)
          line = nextAll.find(
            (l) =>
              (skuNorm && normalizeMatchKey(l.sku) === skuNorm) ||
              (codeNorm && normalizeMatchKey(l.productCode) === codeNorm),
          )
        }

        if (!line) {
          skipped++
          continue
        }

        const linkedProduct = findProductBySkuOrCode(line.sku || sku, line.productCode || productCode, products)
        if (line.productImage || linkedProduct?.productImage) {
          skippedHasImage++
          continue
        }

        const imageRef = normalizeSharedImageRef(
          await persistProductImage(line.sku || sku, line.productCode || productCode, rawImage),
        )

        if (linkedProduct) {
          await db.products.update(linkedProduct.id, { productImage: imageRef })
          setProducts((prev) =>
            prev.map((p) => (p.id === linkedProduct.id ? { ...p, productImage: imageRef } : p)),
          )
        } else {
          const patched = { ...line, productImage: imageRef }
          const issues = validatePILine(patched)
          const updatedLine: PILine = {
            ...patched,
            recognitionStatus: getRecognitionStatus(issues),
          }
          await db.piLines.update(line.id, {
            productImage: imageRef,
            recognitionStatus: updatedLine.recognitionStatus,
          })
          nextAll = nextAll.map((l) => (l.id === line!.id ? updatedLine : l))
        }
        updated++
      }

      if (updated > 0) {
        setAllPiLines(nextAll)
        setPiLinesState(nextAll.filter((l) => l.piId === piHeader.id))
      }

      await refresh()
      return { updated, skipped, skippedHasImage }
    },
    [piHeader, allPiLines, products, refresh],
  )

  const setExchangeBaseCurrency = useCallback(
    async (currency: string) => {
      const baseCurrency = normalizeCurrency(currency)
      await persistExchangeSettings({
        ...exchangeRates,
        baseCurrency,
        updatedAt: new Date().toISOString(),
      })
    },
    [exchangeRates, persistExchangeSettings],
  )

  const setExchangeRate = useCallback(
    async (currency: string, rate: number) => {
      const code = normalizeCurrency(currency)
      if (code === normalizeCurrency(exchangeRates.baseCurrency)) return
      await persistExchangeSettings({
        ...exchangeRates,
        rates: { ...exchangeRates.rates, [code]: rate },
        updatedAt: new Date().toISOString(),
      })
    },
    [exchangeRates, persistExchangeSettings],
  )

  const removeExchangeRate = useCallback(
    async (currency: string) => {
      const code = normalizeCurrency(currency)
      const nextRates = { ...exchangeRates.rates }
      delete nextRates[code]
      await persistExchangeSettings({
        ...exchangeRates,
        rates: nextRates,
        updatedAt: new Date().toISOString(),
      })
    },
    [exchangeRates, persistExchangeSettings],
  )

  const addPresetCurrency = useCallback(
    async (currency: string) => {
      const code = normalizeCurrency(currency)
      if (!code) return
      const presetCurrencies = normalizePresetList([...currencySettings.presetCurrencies, code])
      await persistCurrencySettings({
        ...currencySettings,
        presetCurrencies,
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const removePresetCurrency = useCallback(
    async (currency: string) => {
      const code = normalizeCurrency(currency)
      const presetCurrencies = currencySettings.presetCurrencies.filter(
        (c) => normalizeCurrency(c) !== code,
      )
      if (presetCurrencies.length === 0) return
      await persistCurrencySettings({
        ...currencySettings,
        presetCurrencies,
        defaultProductCurrency: ensurePresetCurrency(currencySettings.defaultProductCurrency, presetCurrencies),
        defaultPICurrency: ensurePresetCurrency(currencySettings.defaultPICurrency, presetCurrencies),
        defaultDemandCurrency: ensurePresetCurrency(currencySettings.defaultDemandCurrency, presetCurrencies),
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const setDefaultProductCurrency = useCallback(
    async (currency: string) => {
      await persistCurrencySettings({
        ...currencySettings,
        defaultProductCurrency: ensurePresetCurrency(currency, currencySettings.presetCurrencies),
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const setDefaultPICurrency = useCallback(
    async (currency: string) => {
      await persistCurrencySettings({
        ...currencySettings,
        defaultPICurrency: ensurePresetCurrency(currency, currencySettings.presetCurrencies),
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const setDefaultDemandCurrency = useCallback(
    async (currency: string) => {
      await persistCurrencySettings({
        ...currencySettings,
        defaultDemandCurrency: ensurePresetCurrency(currency, currencySettings.presetCurrencies),
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const setProductPriceTolerancePercent = useCallback(
    async (percent: number) => {
      if (!Number.isFinite(percent) || percent < 0) return
      await persistCurrencySettings({
        ...currencySettings,
        productPriceTolerancePercent: percent,
        updatedAt: new Date().toISOString(),
      })
    },
    [currencySettings, persistCurrencySettings],
  )

  const clearAllData = useCallback(async () => {
    await db.adminClear('all')
    await db.exchangeSettings.put({ id: EXCHANGE_SETTINGS_ID, ...DEFAULT_EXCHANGE_RATES })
    await db.currencySettings.put({ id: CURRENCY_SETTINGS_ID, ...DEFAULT_CURRENCY_SETTINGS })

    const draft = defaultHeader(
      ensurePresetCurrency(
        DEFAULT_CURRENCY_SETTINGS.defaultPICurrency,
        DEFAULT_CURRENCY_SETTINGS.presetCurrencies,
      ),
    )
    await db.piHeaders.put(draft)

    setProducts([])
    setInventory([])
    setDemands([])
    setMappings([])
    setSkuAliases([])
    setTemplates([])
    setManualBindings(new Map())
    setPIImages([])
    setExchangeRatesState(DEFAULT_EXCHANGE_RATES)
    setCurrencySettingsState(DEFAULT_CURRENCY_SETTINGS)
    setAllPiLines([])
    setSeaShipments([])
    setSeaShipmentLines([])
    setPiLinesState([])
    setPiHeaderState(draft)
    setPiHeadersState([draft])
    setPiLineCounts({ [draft.id]: 0 })
    sessionStorage.setItem(ACTIVE_PI_KEY, draft.id)
  }, [setManualBindings])

  const clearProducts = useCallback(async () => {
    await db.adminClear('products')
    setProducts([])
  }, [])

  const clearInventory = useCallback(async () => {
    await db.adminClear('inventory')
    setInventory([])
  }, [])

  const clearDemands = useCallback(async () => {
    await db.adminClear('demands')
    setDemands([])
    setManualBindings(new Map())
  }, [setManualBindings])

  const clearAllPIs = useCallback(async () => {
    await db.adminClear('pi')

    const draft = defaultHeader(
      ensurePresetCurrency(currencySettings.defaultPICurrency, currencySettings.presetCurrencies),
    )
    await db.piHeaders.put(draft)

    setAllPiLines([])
    setPiLinesState([])
    setPiHeaderState(draft)
    setPiHeadersState([draft])
    setPiLineCounts({ [draft.id]: 0 })
    setManualBindings(new Map())
    setPIImages([])
    sessionStorage.setItem(ACTIVE_PI_KEY, draft.id)
  }, [setManualBindings, currencySettings])

  const clearCurrentPILines = useCallback(async () => {
    if (!piHeader) return
    const removedLineIds = piLines.map((l) => l.id)
    await db.adminClear('pi_lines', piHeader.id)
    setPiLinesState([])
    setAllPiLines((prev) => prev.filter((l) => l.piId !== piHeader.id))
    setPiLineCounts((prev) => ({ ...prev, [piHeader.id]: 0 }))
    setPIImages([])
    if (removedLineIds.length) {
      setManualBindings((prev) => {
        const next = new Map(prev)
        for (const id of removedLineIds) next.delete(id)
        return next
      })
    }
  }, [piHeader, piLines, setManualBindings])

  const reconcilePiLogisticsForPiIds = useCallback(
    async (piIds: string[], shipments: SeaShipment[], lines: SeaShipmentLine[]) => {
      const uniqueIds = [...new Set(piIds)]
      if (uniqueIds.length === 0) return

      const updatedHeaders: PIHeader[] = []

      for (const piId of uniqueIds) {
        const header = await db.piHeaders.get(piId)
        if (!header) continue

        const logistics = aggregatePiLogisticsFromShipments(piId, shipments, lines)
        const updated: PIHeader = {
          ...header,
          shipmentDate: logistics.shipmentDate,
          containerNo: logistics.containerNo,
          inTransitStatus: logistics.inTransitStatus,
          warehouseArrivalStatus: logistics.warehouseArrivalStatus,
          expectedArrivalDate: logistics.expectedArrivalDate,
          warehouseArrivalDate: logistics.warehouseArrivalDate,
        }
        await db.piHeaders.put(updated)
        updatedHeaders.push(updated)
      }

      if (updatedHeaders.length === 0) return

      setPiHeadersState((prev) => {
        const map = new Map(prev.map((h) => [h.id, h]))
        for (const header of updatedHeaders) map.set(header.id, header)
        return [...map.values()].sort(
          (a, b) => new Date(a.importedAt).getTime() - new Date(b.importedAt).getTime(),
        )
      })

      if (piHeader && uniqueIds.includes(piHeader.id)) {
        const current = updatedHeaders.find((h) => h.id === piHeader.id)
        if (current) setPiHeaderState(current)
      }
    },
    [piHeader],
  )

  const refreshPiLogisticsFromSeaFreight = useCallback(
    async (piIds: string[]) => {
      const [shipments, lines] = await Promise.all([
        db.seaShipments.toArray(),
        db.seaShipmentLines.toArray(),
      ])
      await reconcilePiLogisticsForPiIds(piIds, shipments, lines)
    },
    [reconcilePiLogisticsForPiIds],
  )

  const rematchSeaShipmentLines = useCallback(
    async (index: SkuAliasIndex) => {
      if (seaShipmentLines.length === 0) return
      const rematched = seaShipmentLines.map((line) => {
        const rematch = rematchSeaShipmentLineToPI(line, allPiLines, index)
        return { ...line, ...rematch }
      })
      await db.seaShipmentLines.bulkPut(rematched)
      setSeaShipmentLines(rematched)
      const piIds = [...new Set(rematched.flatMap((line) => line.matchedPiIds ?? []))]
      if (piIds.length > 0) {
        await refreshPiLogisticsFromSeaFreight(piIds)
      }
    },
    [allPiLines, seaShipmentLines, refreshPiLogisticsFromSeaFreight],
  )

  const persistSkuAliasesAndRematch = useCallback(
    async (nextAliases: SkuAliasMapping[]) => {
      setSkuAliases(nextAliases)
      const index = SkuAliasIndex.build(nextAliases)
      await rematchSeaShipmentLines(index)
    },
    [rematchSeaShipmentLines],
  )

  const addSkuAlias = useCallback(
    async (input: Omit<SkuAliasMapping, 'id' | 'createdAt' | 'updatedAt'>) => {
      const validationError = validateSkuAliasMapping(input)
      if (validationError) throw new Error(validationError)

      const now = new Date().toISOString()
      const mapping: SkuAliasMapping = {
        id: uid('alias'),
        oldSku: input.oldSku.trim(),
        oldProductCode: input.oldProductCode.trim(),
        newSku: input.newSku.trim(),
        newProductCode: input.newProductCode.trim(),
        remark: input.remark?.trim(),
        createdAt: now,
        updatedAt: now,
      }
      await db.skuAliases.put(mapping)
      await persistSkuAliasesAndRematch([...skuAliases, mapping])
    },
    [skuAliases, persistSkuAliasesAndRematch],
  )

  const updateSkuAlias = useCallback(
    async (id: string, input: Omit<SkuAliasMapping, 'id' | 'createdAt' | 'updatedAt'>) => {
      const validationError = validateSkuAliasMapping(input)
      if (validationError) throw new Error(validationError)

      const existing = skuAliases.find((item) => item.id === id)
      if (!existing) throw new Error('对照记录不存在')

      const updated: SkuAliasMapping = {
        ...existing,
        oldSku: input.oldSku.trim(),
        oldProductCode: input.oldProductCode.trim(),
        newSku: input.newSku.trim(),
        newProductCode: input.newProductCode.trim(),
        remark: input.remark?.trim(),
        updatedAt: new Date().toISOString(),
      }
      await db.skuAliases.put(updated)
      await persistSkuAliasesAndRematch(skuAliases.map((item) => (item.id === id ? updated : item)))
    },
    [skuAliases, persistSkuAliasesAndRematch],
  )

  const deleteSkuAlias = useCallback(
    async (id: string) => {
      await db.skuAliases.delete(id)
      await persistSkuAliasesAndRematch(skuAliases.filter((item) => item.id !== id))
    },
    [skuAliases, persistSkuAliasesAndRematch],
  )

  const importSkuAliases = useCallback(
    async (rows: SkuAliasImportRow[]): Promise<SkuAliasImportStats> => {
      const now = new Date().toISOString()
      const stats: SkuAliasImportStats = { added: 0, updated: 0, skipped: 0, errors: [] }
      const next = [...skuAliases]
      const toPut: SkuAliasMapping[] = []

      for (let i = 0; i < rows.length; i++) {
        const input = skuAliasImportRowToStorage(rows[i])
        const validationError = validateSkuAliasMapping(input)
        if (validationError) {
          stats.skipped++
          stats.errors.push(`第 ${i + 2} 行：${validationError}`)
          continue
        }

        const existing = findSkuAliasByOldKeys(next, input)
        if (existing) {
          const updated: SkuAliasMapping = {
            ...existing,
            ...input,
            updatedAt: now,
          }
          const index = next.findIndex((item) => item.id === existing.id)
          next[index] = updated
          toPut.push(updated)
          stats.updated++
        } else {
          const mapping: SkuAliasMapping = {
            id: uid('alias'),
            ...input,
            createdAt: now,
            updatedAt: now,
          }
          next.push(mapping)
          toPut.push(mapping)
          stats.added++
        }
      }

      if (toPut.length > 0) {
        await db.skuAliases.bulkPut(toPut)
        await persistSkuAliasesAndRematch(next)
      }

      await refresh()
      return stats
    },
    [skuAliases, persistSkuAliasesAndRematch, refresh],
  )

  const importSeaFreightPreview = useCallback(
    async (preview: SeaFreightImportPreview) => {
      let { shipment, lines } = buildSeaShipmentRecords(preview)

      if (lines.length === 0) {
        throw new Error('未解析到有效出货明细行，请确认 INV&PL 文件格式')
      }

      const existing = seaShipments.find(
        (s) => s.containerNo.trim().toLowerCase() === shipment.containerNo.trim().toLowerCase(),
      )

      let previouslyLinkedPiIds: string[] = []

      if (existing) {
        const oldLines = await db.seaShipmentLines.where('shipmentId').equals(existing.id).toArray()
        previouslyLinkedPiIds = collectPiIdsFromSeaShipmentLines(oldLines)

        if (existing.demandSettledBySku && Object.keys(existing.demandSettledBySku).length > 0) {
          const restored = restoreDemandsFromSettlement(demands, existing.demandSettledBySku)
          await db.demands.bulkPut(restored)
          setDemands(restored)
        }

        shipment.id = existing.id
        shipment.importedAt = new Date().toISOString()
        shipment.freightCost = existing.freightCost
        shipment.freightCurrency = existing.freightCurrency ?? shipment.freightCurrency
        shipment.inTransitStatus = existing.inTransitStatus || shipment.inTransitStatus || 'shipped'
        shipment.warehouseArrivalStatus = existing.warehouseArrivalStatus || ''
        shipment.expectedArrivalDate = existing.expectedArrivalDate
        shipment.warehouseArrivalDate = existing.warehouseArrivalDate
        shipment.remark = existing.remark ?? shipment.remark
        shipment.demandSettledBySku = undefined
        shipment.demandSettledAt = undefined
        for (const line of lines) {
          line.shipmentId = existing.id
        }
      }

      let nextDemands = demands
      if (existing?.demandSettledBySku) {
        nextDemands = await db.demands.toArray()
      }

      const settlement = reconcileShipmentDemandSettlement(shipment, lines, nextDemands, skuAliasIndex)
      shipment = settlement.shipment

      await db.saveShipment(shipment, lines)

      if (settlement.deductedTotal > 0) {
        await db.demands.bulkPut(settlement.demands)
        setDemands(settlement.demands)
      }

      const allLines = await db.seaShipmentLines.toArray()
      setSeaShipmentLines(allLines)

      const piIdsToRefresh = [
        ...new Set([
          ...preview.affectedPiIds,
          ...previouslyLinkedPiIds,
          ...collectPiIdsFromSeaShipmentLines(lines),
        ]),
      ]
      await refreshPiLogisticsFromSeaFreight(piIdsToRefresh)

      setSeaShipments((prev) => {
        const rest = prev.filter((s) => s.id !== shipment.id)
        return [shipment, ...rest].sort(
          (a, b) => new Date(b.importedAt).getTime() - new Date(a.importedAt).getTime(),
        )
      })

      await refresh()

      return {
        matchedLineCount: preview.matchedLineCount,
        unmatchedLineCount: preview.unmatchedLineCount,
        affectedPiCount: preview.affectedPiIds.length,
        containerNo: shipment.containerNo,
      }
    },
    [seaShipments, refreshPiLogisticsFromSeaFreight, demands, skuAliasIndex, refresh],
  )

  const importSeaFreight = useCallback(
    async (file: File) => {
      const { parseSeaFreightExcel } = await import('../lib/seaFreightImport')
      const { buildSeaFreightPreview } = await import('../lib/seaFreightCore')
      const parsed = await parseSeaFreightExcel(file)
      const preview = buildSeaFreightPreview(parsed, allPiLines, skuAliasIndex)
      return importSeaFreightPreview(preview)
    },
    [allPiLines, importSeaFreightPreview, skuAliasIndex],
  )

  const getSeaShipmentLines = useCallback(async (shipmentId: string) => {
    return db.seaShipmentLines.where('shipmentId').equals(shipmentId).toArray()
  }, [])

  const updateSeaShipmentLogistics = useCallback(
    async (
      shipmentId: string,
      patch: Partial<
        Pick<
          SeaShipment,
          | 'inTransitStatus'
          | 'warehouseArrivalStatus'
          | 'expectedArrivalDate'
          | 'warehouseArrivalDate'
          | 'shipmentDate'
          | 'remark'
          | 'freightCost'
          | 'freightCurrency'
        >
      >,
    ): Promise<{ demandDeducted: number }> => {
      const shipment = await db.seaShipments.get(shipmentId)
      if (!shipment) return { demandDeducted: 0 }

      const lines = await db.seaShipmentLines.where('shipmentId').equals(shipmentId).toArray()

      // 在途「已送达」时，到仓状态自动设为「已到仓」
      let normalizedPatch = { ...patch }
      if (normalizedPatch.inTransitStatus === 'delivered') {
        normalizedPatch.warehouseArrivalStatus = 'arrived'
      }

      const statusChanged =
        normalizedPatch.warehouseArrivalStatus !== undefined &&
        normalizedPatch.warehouseArrivalStatus !== shipment.warehouseArrivalStatus

      let finalShipment: SeaShipment = { ...shipment, ...normalizedPatch }

      if (finalShipment.warehouseArrivalStatus === 'arrived') {
        if (!finalShipment.warehouseArrivalDate?.trim()) {
          finalShipment = {
            ...finalShipment,
            warehouseArrivalDate: new Date().toISOString().slice(0, 10),
          }
        }
      } else if (normalizedPatch.warehouseArrivalStatus !== undefined) {
        finalShipment = { ...finalShipment, warehouseArrivalDate: undefined }
      }

      let nextDemands = demands
      let demandDeducted = 0

      if (statusChanged) {
        const settlement = reconcileShipmentDemandSettlement(finalShipment, lines, demands, skuAliasIndex)
        finalShipment = settlement.shipment
        nextDemands = settlement.demands
        demandDeducted = settlement.deductedTotal
        await db.demands.bulkPut(nextDemands)
        setDemands(nextDemands)
      } else {
        await db.seaShipments.put(finalShipment)
        setSeaShipments((prev) => prev.map((s) => (s.id === shipmentId ? finalShipment : s)))

        const piIds = [...new Set(lines.flatMap((line) => line.matchedPiIds))]
        await refreshPiLogisticsFromSeaFreight(piIds)
        return { demandDeducted: 0 }
      }

      await db.seaShipments.put(finalShipment)
      setSeaShipments((prev) => prev.map((s) => (s.id === shipmentId ? finalShipment : s)))

      const piIds = [...new Set(lines.flatMap((line) => line.matchedPiIds))]
      await refreshPiLogisticsFromSeaFreight(piIds)
      return { demandDeducted }
    },
    [demands, refreshPiLogisticsFromSeaFreight, skuAliasIndex],
  )

  const deleteSeaShipment = useCallback(
    async (shipmentId: string) => {
      const shipment = await db.seaShipments.get(shipmentId)
      const lines = await db.seaShipmentLines.where('shipmentId').equals(shipmentId).toArray()
      const affectedPiIds = [...new Set(lines.flatMap((line) => line.matchedPiIds))]

      if (shipment?.demandSettledBySku && Object.keys(shipment.demandSettledBySku).length > 0) {
        const restored = restoreDemandsFromSettlement(demands, shipment.demandSettledBySku)
        await db.demands.bulkPut(restored)
        setDemands(restored)
      }

      await db.seaShipmentLines.where('shipmentId').equals(shipmentId).delete()
      await db.seaShipments.delete(shipmentId)

      const [remainingShipments, remainingLines] = await Promise.all([
        db.seaShipments.toArray(),
        db.seaShipmentLines.toArray(),
      ])

      setSeaShipments(
        [...remainingShipments].sort(
          (a, b) => new Date(b.importedAt).getTime() - new Date(a.importedAt).getTime(),
        ),
      )
      setSeaShipmentLines(remainingLines)

      await reconcilePiLogisticsForPiIds(affectedPiIds, remainingShipments, remainingLines)
    },
    [demands, reconcilePiLogisticsForPiIds],
  )

  const clearAllSeaShipments = useCallback(async () => {
    const [allShipments, allLines, headers] = await Promise.all([
      db.seaShipments.toArray(),
      db.seaShipmentLines.toArray(),
      db.piHeaders.toArray(),
    ])

    let nextDemands = demands
    for (const shipment of allShipments) {
      if (shipment.demandSettledBySku && Object.keys(shipment.demandSettledBySku).length > 0) {
        nextDemands = restoreDemandsFromSettlement(nextDemands, shipment.demandSettledBySku)
      }
    }
    if (nextDemands !== demands) {
      await db.demands.bulkPut(nextDemands)
      setDemands(nextDemands)
    }

    const affectedPiIds = new Set(allLines.flatMap((line) => line.matchedPiIds))
    for (const header of headers) {
      if (piHeaderHasSeaFreightLogistics(header)) {
        affectedPiIds.add(header.id)
      }
    }

    await db.adminClear('sea')

    setSeaShipments([])
    setSeaShipmentLines([])

    await reconcilePiLogisticsForPiIds([...affectedPiIds], [], [])
  }, [demands, reconcilePiLogisticsForPiIds])

  const exportDatabaseBackup = useCallback(async () => {
    const collected = await collectDatabaseBackup(__APP_VERSION__)
    const backup =
      window.desktop?.saveSyncPackage != null
        ? await prepareBackupForSyncExport(collected)
        : collected
    const fileName = buildSyncPackageFileName(backup.exportedAt)
    const jsonText = serializeBackup(backup)

    if (window.desktop?.saveSyncPackage) {
      const result = await window.desktop.saveSyncPackage(jsonText, fileName)
      return {
        exportedAt: backup.exportedAt,
        stats: backup.stats,
        savedPath: result.savedPath,
        localBackupPath: result.localBackupPath,
      }
    }

    downloadBackupJson(backup)
    return { exportedAt: backup.exportedAt, stats: backup.stats }
  }, [])

  const importDatabaseBackup = useCallback(
    async (file: File, mode: DatabaseImportMode) => {
      const backup = await readBackupFromFile(file)
      if (mode === 'merge') {
        await mergeDatabaseBackup(backup)
        setStatusScope('all')
      } else {
        await applyDatabaseBackup(backup)
        const scope = backup.preferences.statusScope === 'all' ? 'all' : 'current'
        setStatusScopeState(scope)
        setManualBindings(new Map(Object.entries(backup.preferences.manualBindings ?? {})))
      }
      await refresh()
      return { exportedAt: backup.exportedAt, stats: backup.stats }
    },
    [refresh, setManualBindings, setStatusScope],
  )

  const pullSyncPackagesFromNutstore = useCallback(async (): Promise<SyncPackagePullSummary> => {
    const sync = window.desktop?.sync
    if (!sync?.scanPackages || !sync.readPackage || !sync.markPackageImported) {
      await refresh()
      return { imported: [], skippedOlderCount: 0, pendingCount: 0 }
    }

    const scan = await sync.scanPackages()
    const pending = scan.packages.filter((item) => item.isPending)
    const imported: SyncPackagePullSummary['imported'] = []
    let skippedOlderCount = 0

    if (pending.length > 0) {
      const latest = pending[pending.length - 1]
      const text = await sync.readPackage(latest.filePath)
      const backup = parseBackupJson(text)
      await mergeDatabaseBackup(backup)
      await sync.markPackageImported({ filePath: latest.filePath, fingerprint: latest.fingerprint })
      imported.push({
        fileName: latest.fileName,
        exportedAt: backup.exportedAt,
        stats: backup.stats,
      })

      const olderPending = pending.slice(0, -1)
      skippedOlderCount = olderPending.length
      for (const item of olderPending) {
        await sync.markPackageImported({ filePath: item.filePath, fingerprint: item.fingerprint })
      }
    } else {
      await refresh()
    }

    if (imported.length > 0) {
      setStatusScope('all')
      await refresh()
    }

    const afterScan = await sync.scanPackages()
    return { imported, skippedOlderCount, pendingCount: afterScan.pendingCount }
  }, [refresh, setStatusScope])

  const restoreDatabaseBackup = useCallback(
    async (file: File) => importDatabaseBackup(file, 'replace'),
    [importDatabaseBackup],
  )

  const value = useMemo(
    () => ({
      products,
      inventory,
      demands,
      piHeaders,
      piLineCounts,
      allPiLines,
      seaShipments,
      seaShipmentLines,
      statusScope,
      piHeader,
      piLines,
      mappings,
      skuAliases,
      templates,
      manualBindings,
      lineMatches,
      statusRows,
      exceptionStats,
      piImages,
      loading,
      refreshing,
      exchangeRates,
      currencySettings,
      refresh,
      setPIHeader,
      savePI,
      clearPI,
      setPILines,
      updatePILine,
      confirmPILine,
      confirmPILines,
      deletePILine,
      addProducts,
      addInventory,
      importInventoryFromExcel,
      addDemands,
      importPILines,
      importPIBatch,
      switchPI,
      updatePIHeaderById,
      createNewPI,
      createManualPI,
      setStatusScope,
      setStatusSummaryActive,
      confirmManualMatch,
      saveMappingTemplate,
      getTemplateForSupplier,
      recompute,
      setPIImages,
      updateDemandTargetPrice,
      updateDemandDeliveryDate,
      updateDemandGroupDeliveryDate,
      importProductImages,
      importPIImages,
      clearAllData,
      clearProducts,
      clearInventory,
      clearDemands,
      clearAllPIs,
      clearCurrentPILines,
      importSeaFreight,
      importSeaFreightPreview,
      updateSeaShipmentLogistics,
      getSeaShipmentLines,
      deleteSeaShipment,
      clearAllSeaShipments,
      setExchangeBaseCurrency,
      setExchangeRate,
      removeExchangeRate,
      addPresetCurrency,
      removePresetCurrency,
      setDefaultProductCurrency,
      setDefaultPICurrency,
      setDefaultDemandCurrency,
      setProductPriceTolerancePercent,
      exportDatabaseBackup,
      importDatabaseBackup,
      pullSyncPackagesFromNutstore,
      restoreDatabaseBackup,
      addSkuAlias,
      updateSkuAlias,
      deleteSkuAlias,
      importSkuAliases,
    }),
    [
      products,
      inventory,
      demands,
      piHeaders,
      piLineCounts,
      allPiLines,
      seaShipments,
      seaShipmentLines,
      statusScope,
      piHeader,
      piLines,
      mappings,
      skuAliases,
      templates,
      manualBindings,
      lineMatches,
      statusRows,
      exceptionStats,
      piImages,
      loading,
      refreshing,
      exchangeRates,
      currencySettings,
      refresh,
      setPIHeader,
      savePI,
      clearPI,
      setPILines,
      updatePILine,
      confirmPILine,
      confirmPILines,
      deletePILine,
      addProducts,
      addInventory,
      importInventoryFromExcel,
      addDemands,
      importPILines,
      importPIBatch,
      switchPI,
      updatePIHeaderById,
      createNewPI,
      createManualPI,
      setStatusScope,
      setStatusSummaryActive,
      confirmManualMatch,
      saveMappingTemplate,
      getTemplateForSupplier,
      recompute,
      setPIImages,
      updateDemandTargetPrice,
      updateDemandDeliveryDate,
      updateDemandGroupDeliveryDate,
      importProductImages,
      importPIImages,
      clearAllData,
      clearProducts,
      clearInventory,
      clearDemands,
      clearAllPIs,
      clearCurrentPILines,
      importSeaFreight,
      importSeaFreightPreview,
      updateSeaShipmentLogistics,
      getSeaShipmentLines,
      deleteSeaShipment,
      clearAllSeaShipments,
      setExchangeBaseCurrency,
      setExchangeRate,
      removeExchangeRate,
      addPresetCurrency,
      removePresetCurrency,
      setDefaultProductCurrency,
      setDefaultPICurrency,
      setDefaultDemandCurrency,
      setProductPriceTolerancePercent,
      exportDatabaseBackup,
      importDatabaseBackup,
      pullSyncPackagesFromNutstore,
      restoreDatabaseBackup,
      addSkuAlias,
      updateSkuAlias,
      deleteSkuAlias,
      importSkuAliases,
    ],
  )

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>
}

export function useWorkbench() {
  const ctx = useContext(WorkbenchContext)
  if (!ctx) throw new Error('useWorkbench must be used within WorkbenchProvider')
  return ctx
}
