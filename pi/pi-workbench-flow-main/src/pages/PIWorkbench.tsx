import { lazy, Suspense, useState } from 'react'
import logoMark from '../assets/logo-mark.png'
import {
  mappedRowsToDemands,
  mappedRowsToProducts,
} from '../lib/importConverters'
import {
  formatPriceChangeAlert,
  formatProductImportSummary,
  mergeProductImports,
} from '../lib/productImport'
import { groupRowsForPIImport, countEffectivePiHeaders } from '../lib/piImport'
import {
  collectMissingProductsFromPIRows,
  formatMissingProductsPrompt,
} from '../lib/piMissingProducts'
import {
  confirmPIImportDespiteCatalogMismatches,
  findPIImportCatalogMismatches,
} from '../lib/piImportCatalogMismatch'
import { DEFAULT_DEMAND_IMPORT_CURRENCY, STANDARD_IMPORT_CURRENCY } from '../lib/currencySettings'
import {
  buildSeaFreightParseResultFromMapped,
  buildSeaFreightPreview,
  type SeaFreightImportPreview,
} from '../lib/seaFreightCore'
import { SkuAliasIndex } from '../lib/skuAlias'
import { templateSourceType, isStructuredImportMode, type ExcelImportMode } from '../lib/importModes'
import type { SheetNamingMode } from '../lib/excel'
import { useWorkbench } from '../store/WorkbenchContext'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { excelImportStep, imageImportStep } from '../lib/workbenchRole'
import { DataRefreshButton } from '../components/DataRefreshButton'
import { DatabaseExportButton } from '../components/DatabaseExportButton'
import { HeaderUpdateBanner, HeaderVersionControls } from '../components/HeaderVersionBar'
import type { DataSourceType } from '../types'

const ImportWizard = lazy(() =>
  import('../components/ImportWizard').then((m) => ({ default: m.ImportWizard })),
)
const StructuredExcelImport = lazy(() =>
  import('../components/StructuredExcelImport').then((m) => ({ default: m.StructuredExcelImport })),
)
const ImageImportWizard = lazy(() =>
  import('../components/ImageImportWizard').then((m) => ({ default: m.ImageImportWizard })),
)
const PiProcessPanel = lazy(() =>
  import('../components/PiProcessPanel').then((m) => ({ default: m.PiProcessPanel })),
)
const SystemSettingsModal = lazy(() =>
  import('../components/SystemSettingsModal').then((m) => ({ default: m.SystemSettingsModal })),
)

type PiProcessStepId = import('../components/PiProcessNav').PiProcessStepId

function PanelFallback({ label }: { label: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-6 py-10 text-center text-slate-500 shadow-sm">
      {label}加载中…
    </div>
  )
}

type ImportTarget =
  | { fileType: 'image'; sourceType: DataSourceType }
  | { fileType: 'excel'; importMode: ExcelImportMode; structured?: boolean }

export function PIWorkbench() {
  const {
    products,
    demands,
    piHeader,
    piHeaders,
    piLineCounts,
    allPiLines,
    piImages,
    addProducts,
    addDemands,
    importPIBatch,
    setPIImages,
    saveMappingTemplate,
    getTemplateForSupplier,
    loading,
    refreshing,
    importProductImages,
    importPIImages,
    importSeaFreightPreview,
    currencySettings,
    exchangeRates,
    skuAliases,
    seaShipments,
  } = useWorkbench()
  const { canEditStep, displayName, roleLabel, logout } = useWorkbenchRole()

  const [importTarget, setImportTarget] = useState<ImportTarget | null>(null)
  const [exceptionFilter, setExceptionFilter] = useState<string | null>(null)
  const [systemSettingsOpen, setSystemSettingsOpen] = useState(false)
  const [processStep, setProcessStep] = useState<PiProcessStepId>('basic')

  const openExcelImport = (importMode: ExcelImportMode, options?: { structured?: boolean }) => {
    const step = excelImportStep(importMode)
    if (step && !canEditStep(step)) {
      window.alert('当前身份无权修改此模块，请在系统设置中确认工作台身份。')
      return
    }
    setImportTarget({ fileType: 'excel', importMode, structured: options?.structured })
  }

  const openImageImport = (sourceType: DataSourceType) => {
    const step = imageImportStep(sourceType)
    if (!canEditStep(step)) {
      window.alert('当前身份无权修改此模块，请在系统设置中确认工作台身份。')
      return
    }
    setImportTarget({ fileType: 'image', sourceType })
  }

  const handleImageImportConfirm = async (
    rows: Record<string, string | number>[],
    meta: { fileName: string; fileType: 'image'; images: string[] },
  ) => {
    if (!importTarget || importTarget.fileType !== 'image') return

    if (importTarget.sourceType === 'product') {
      const { updated, skipped, skippedHasImage } = await importProductImages(rows)
      if (skipped > 0 && updated === 0 && skippedHasImage === 0) {
        window.alert(`未能匹配到已导入产品：${skipped} 张图片未关联。请确保文件名包含 SKU 或产品编号，或先导入产品明细 Excel。`)
      } else if (updated > 0 || skippedHasImage > 0) {
        const parts = [`已成功为 ${updated} 个产品关联图片`]
        if (skippedHasImage > 0) parts.push(`${skippedHasImage} 张已跳过（产品已有图片）`)
        if (skipped > 0) parts.push(`${skipped} 张未匹配`)
        window.alert(parts.join('，'))
      }
    } else if (importTarget.sourceType === 'pi') {
      if (!piHeader) return
      const piRows = rows.filter((r) => String(r.matchedPILineId ?? ''))
      const productRows = rows.filter((r) => !String(r.matchedPILineId ?? ''))
      const piResult = piRows.length ? await importPIImages(piRows) : { updated: 0, skipped: 0, skippedHasImage: 0 }
      const prodResult = productRows.length
        ? await importProductImages(productRows)
        : { updated: 0, skipped: 0, skippedHasImage: 0 }
      if (meta.images?.length) {
        setPIImages([...piImages, ...meta.images])
      }
      const updated = piResult.updated + prodResult.updated
      const skipped = piResult.skipped + prodResult.skipped
      const skippedHasImage = piResult.skippedHasImage + prodResult.skippedHasImage
      if (updated > 0 || skipped > 0) {
        const parts: string[] = []
        if (piResult.updated > 0) parts.push(`${piResult.updated} 行 PI 明细`)
        if (prodResult.updated > 0) parts.push(`${prodResult.updated} 个产品明细`)
        const head = parts.length ? `已为 ${parts.join('、')}关联图片` : '导入完成'
        const tail: string[] = []
        if (skipped > 0) tail.push(`${skipped} 张未匹配`)
        if (skippedHasImage > 0) tail.push(`${skippedHasImage} 张已有图片已跳过`)
        window.alert(tail.length ? `${head}，${tail.join('，')}` : head)
      } else if (skippedHasImage > 0) {
        window.alert('所有图片对应 PI 明细或产品明细已有图片，未更新任何记录。')
      }
    }
  }

  const enrichStandardPiRows = async (
    rows: Record<string, string | number>[],
    meta: { workbookBuffer?: ArrayBuffer; fileName: string },
  ) => {
    if (!meta.workbookBuffer) return rows
    try {
      const { parseSiglowPIFromBuffer } = await import('../lib/siglowPiImport')
      const parsed = await parseSiglowPIFromBuffer(meta.workbookBuffer, meta.fileName)
      const imageBySku = new Map(parsed.rows.map((row) => [String(row.sku), row.productImage]))
      return rows.map((row) => ({
        ...row,
        productImage: row.productImage || imageBySku.get(String(row.sku)) || '',
      }))
    } catch {
      return rows
    }
  }

  const handleExcelImportConfirm = async (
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
      standardPiBatch?: Array<{
        fileName: string
        rows: Record<string, string | number>[]
        documentFields: Record<string, string>
        workbookBuffer?: ArrayBuffer
      }>
      seaFreightBatch?: Array<{
        fileName: string
        rows: Record<string, string | number>[]
        documentFields: Record<string, string>
        seaFreightPreview: SeaFreightImportPreview
      }>
      seaFreightPreview?: SeaFreightImportPreview
    },
  ) => {
    const { importMode, documentFields = {} } = meta

    if (importMode === 'product') {
      const currency = meta.importCurrency ?? currencySettings.defaultProductCurrency
      const result = await addProducts(mappedRowsToProducts(rows, currency))
      if (result.priceChanges.length > 0) {
        window.alert(
          `${formatPriceChangeAlert(result.priceChanges)}\n\n产品明细导入完成：${formatProductImportSummary(result)}`,
        )
      } else {
        window.alert(`产品明细导入完成：${formatProductImportSummary(result)}`)
      }
      return
    }

    if (importMode === 'demand' || importMode === 'demandList') {
      const currency = meta.importCurrency ?? DEFAULT_DEMAND_IMPORT_CURRENCY
      const demandRows = rows.map((row) => ({
        ...row,
        demandNo: documentFields.demandNo || row.demandNo,
        sku: row.sku || row.productCode,
        productCode: row.productCode || row.sku,
      }))
      const { updated, added } = await addDemands(mappedRowsToDemands(demandRows, currency))
      window.alert(
        importMode === 'demandList'
          ? `需求清单导入完成：单号 ${documentFields.demandNo || '—'}，更新 ${updated} 条，新增 ${added} 条`
          : `需求导入完成：更新 ${updated} 条，新增 ${added} 条`,
      )
      return
    }

    if (importMode === 'pi' || importMode === 'standardPi' || importMode === 'standardCi') {
      if (!piHeader) return
      const importCurrency =
        meta.importCurrency ??
        (importMode === 'standardPi' || importMode === 'standardCi'
          ? STANDARD_IMPORT_CURRENCY
          : currencySettings.defaultPICurrency)
      let productCatalog = products

      if (importMode === 'standardPi' || importMode === 'standardCi') {
        const batchItems =
          meta.standardPiBatch ??
          [
            {
              fileName: meta.fileName,
              rows,
              documentFields,
              workbookBuffer: meta.workbookBuffer,
            },
          ]

        const packages = []
        const allPiRows: Record<string, string | number>[] = []
        const importLabel = importMode === 'standardCi' ? '标准 CI' : '标准 PI'

        for (const item of batchItems) {
          const itemFields = item.documentFields ?? {}
          const piRows =
            importMode === 'standardPi'
              ? await enrichStandardPiRows(item.rows, item)
              : item.rows
          allPiRows.push(...piRows)
          packages.push({
            piNo: itemFields.piNo || item.fileName.replace(/\.xlsx?$/i, ''),
            fileName: item.fileName,
            sourceType: 'excel' as const,
            rows: piRows,
            currency: importCurrency,
            supplierName: itemFields.supplierName,
            piDate: itemFields.piDate,
            remark: itemFields.remark,
          })
        }

        const missing = collectMissingProductsFromPIRows(allPiRows, productCatalog, importCurrency)
        if (missing.length > 0 && window.confirm(formatMissingProductsPrompt(missing))) {
          await addProducts(missing)
          productCatalog = mergeProductImports(productCatalog, missing).products
        }

        const mismatchReport = findPIImportCatalogMismatches(
          allPiRows,
          productCatalog,
          importCurrency,
          exchangeRates,
          currencySettings.productPriceTolerancePercent,
        )
        if (!confirmPIImportDespiteCatalogMismatches(mismatchReport)) {
          return
        }

        await importPIBatch(packages, productCatalog)
        const totalLines = packages.reduce((sum, pkg) => sum + pkg.rows.length, 0)
        window.alert(
          packages.length > 1
            ? `${importLabel} 批量导入完成：${packages.length} 个 PI，共 ${totalLines} 行明细`
            : `${importLabel} 导入完成：${packages[0]?.piNo || '—'}，共 ${totalLines} 行明细`,
        )
        return
      }

      let piRows = rows

      const missing = collectMissingProductsFromPIRows(piRows, productCatalog, importCurrency)
      if (missing.length > 0 && window.confirm(formatMissingProductsPrompt(missing))) {
        await addProducts(missing)
        productCatalog = mergeProductImports(productCatalog, missing).products
      }

      const mismatchReport = findPIImportCatalogMismatches(
        piRows,
        productCatalog,
        importCurrency,
        exchangeRates,
        currencySettings.productPriceTolerancePercent,
      )
      if (!confirmPIImportDespiteCatalogMismatches(mismatchReport)) {
        return
      }

      const packages = groupRowsForPIImport(piRows, meta.sheetSegmentMap).map((g) => ({
        piNo: g.piNo,
        sheetName: g.sheetName,
        fileName: meta.fileName,
        sourceType: 'excel' as const,
        rows: g.rows,
        currency: importCurrency,
        piDate:
          (g.sheetName && meta.sheetPiDateMap?.[g.sheetName]) ||
          meta.documentFields?.piDate ||
          undefined,
      }))
      const { created } = await importPIBatch(packages, productCatalog)
      if (created > 1) {
        window.alert(`已导入 ${created} 个独立 PI（每个 Sheet 对应一个 PI）。可在「PI 数据」区查看明细并切换。`)
      }
      return
    }

    if (importMode === 'seaFreight') {
      try {
        if (meta.seaFreightBatch?.length) {
          const results = []
          for (const item of meta.seaFreightBatch) {
            results.push(await importSeaFreightPreview(item.seaFreightPreview))
          }
          const totalMatched = results.reduce((sum, r) => sum + r.matchedLineCount, 0)
          const totalUnmatched = results.reduce((sum, r) => sum + r.unmatchedLineCount, 0)
          const detail =
            results.length > 1
              ? results.map((r) => `· ${r.containerNo}：匹配 ${r.matchedLineCount} 行`).join('\n')
              : `柜号 ${results[0]?.containerNo ?? '—'}`
          window.alert(
            `海运出货批量导入完成：${results.length} 个柜，共匹配 ${totalMatched} 行${
              totalUnmatched > 0 ? ` · ${totalUnmatched} 行未匹配 PI` : ''
            }\n${detail}`,
          )
          return
        }

        if (meta.seaFreightPreview) {
          const result = await importSeaFreightPreview(meta.seaFreightPreview)
          window.alert(
            `海运出货导入完成：柜号 ${result.containerNo}\n` +
              `匹配 PI ${result.affectedPiCount} 个 · 明细 ${result.matchedLineCount} 行已匹配` +
              (result.unmatchedLineCount > 0 ? ` · ${result.unmatchedLineCount} 行未匹配 PI` : '') +
              (result.affectedPiCount > 0 ? `\n已同步更新关联 PI 的柜号、发货时间与在途状态` : ''),
          )
          return
        }

        const parsed = buildSeaFreightParseResultFromMapped(rows, {
          invoiceNo: documentFields.invoiceNo || '',
          containerNo: documentFields.containerNo || '',
          shipmentDate: documentFields.shipmentDate || '',
          fileName: meta.fileName,
        })
        const preview = buildSeaFreightPreview(parsed, allPiLines, SkuAliasIndex.build(skuAliases))
        const result = await importSeaFreightPreview(preview)
        window.alert(
          `海运出货导入完成：柜号 ${result.containerNo}\n` +
            `匹配 PI ${result.affectedPiCount} 个 · 明细 ${result.matchedLineCount} 行已匹配` +
            (result.unmatchedLineCount > 0 ? ` · ${result.unmatchedLineCount} 行未匹配 PI` : '') +
            (result.affectedPiCount > 0 ? `\n已同步更新关联 PI 的柜号、发货时间与在途状态` : ''),
        )
      } catch (err) {
        window.alert(err instanceof Error ? err.message : '海运出货导入失败')
      }
    }
  }

  const excelImportMode = importTarget?.fileType === 'excel' ? importTarget.importMode : null
  const structuredImportMode =
    importTarget?.fileType === 'excel' && isStructuredImportMode(importTarget.importMode)
      ? importTarget.importMode
      : null
  const useStructuredExcelImport =
    structuredImportMode != null &&
    importTarget?.fileType === 'excel' &&
    (importTarget.structured ?? true)
  const templateType = excelImportMode ? templateSourceType(excelImportMode) : 'pi'
  const savedMapping = piHeader?.supplierName
    ? getTemplateForSupplier(piHeader.supplierName, templateType)?.columnMappingJson
    : undefined

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col bg-slate-100">
        <header className="shrink-0 border-b border-orange-100 bg-gradient-to-r from-white via-white to-orange-50/40 px-6 py-3.5 shadow-sm">
          <div className="mx-auto flex max-w-[1680px] items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-orange-100">
                <img src={logoMark} alt="" className="h-8 w-8 object-contain" aria-hidden />
              </div>
              <div className="min-w-0 border-l border-slate-200 pl-4">
                <h1 className="text-xl font-semibold tracking-tight text-slate-800">PI 工作台</h1>
                <p className="text-sm text-slate-500">正在加载本地数据…</p>
              </div>
            </div>
          </div>
        </header>
        <main className="flex flex-1 items-center justify-center text-slate-500">请稍候</main>
      </div>
    )
  }

  return (
      <div className="flex min-h-screen flex-col bg-slate-100">
        <header className="shrink-0 border-b border-orange-100 bg-gradient-to-r from-white via-white to-orange-50/40 shadow-sm">
          <div className="mx-auto flex max-w-[1680px] items-center justify-between gap-4 px-6 py-3.5">
            <div className="flex min-w-0 items-center gap-4">
              <button
                type="button"
                onClick={() => setSystemSettingsOpen(true)}
                title="系统设置"
                aria-label="打开系统设置"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-orange-100 transition hover:bg-orange-50 hover:ring-orange-200"
              >
                <img src={logoMark} alt="" className="h-8 w-8 object-contain" aria-hidden />
              </button>
              <div className="min-w-0 border-l border-slate-200 pl-4">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <h1 className="text-xl font-semibold tracking-tight text-slate-800">PI 流程工作台</h1>
                  <span className="text-sm font-medium tracking-wide text-indigo-600">PALMEEDOR</span>
                </div>
                <p className="text-sm text-slate-500">需求 → PI → 出运 → 状态跟踪</p>
                <p className="text-xs text-violet-700">
                  {displayName} · {roleLabel}
                  <button
                    type="button"
                    onClick={() => void logout()}
                    className="ml-2 text-violet-600 underline-offset-2 hover:underline"
                  >
                    退出登录
                  </button>
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-3">
              <DatabaseExportButton />
              <DataRefreshButton />
              {refreshing && (
                <span className="hidden text-xs text-slate-500 sm:inline">正在刷新数据…</span>
              )}
              <HeaderVersionControls onOpenSettings={() => setSystemSettingsOpen(true)} />
            </div>
          </div>
          <HeaderUpdateBanner onOpenSettings={() => setSystemSettingsOpen(true)} />
        </header>

      <main className="min-w-0 flex-1 overflow-y-auto p-5 md:p-6">
        <div className="mx-auto max-w-[1680px] space-y-6">
          <Suspense fallback={<PanelFallback label="PI 流程" />}>
            <PiProcessPanel
              activeStep={processStep}
              onStepChange={setProcessStep}
              productCount={products.length}
              demandCount={demands.length}
              piHeaderCount={countEffectivePiHeaders(piHeaders, piLineCounts)}
              seaShipmentCount={seaShipments.length}
              onOpenExcelImport={openExcelImport}
              onOpenImageImport={openImageImport}
              onOpenSettings={() => setSystemSettingsOpen(true)}
              exceptionTagFilter={exceptionFilter}
              onExceptionTagFilter={setExceptionFilter}
            />
          </Suspense>
        </div>
      </main>

      {importTarget?.fileType === 'image' ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 text-white">
              正在加载图片导入...
            </div>
          }
        >
          <ImageImportWizard
            open
            onClose={() => setImportTarget(null)}
            sourceType={importTarget.sourceType}
            products={products}
            allPiLines={allPiLines}
            piHeaders={piHeaders}
            currentPiId={piHeader?.id}
            onConfirm={handleImageImportConfirm}
          />
        </Suspense>
      ) : structuredImportMode && useStructuredExcelImport ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 text-white">
              正在加载导入模块...
            </div>
          }
        >
          <StructuredExcelImport
            open
            onClose={() => setImportTarget(null)}
            importMode={structuredImportMode}
            onConfirm={(rows, meta) => {
              void handleExcelImportConfirm(rows, meta)
            }}
          />
        </Suspense>
      ) : excelImportMode ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 text-white">
              正在加载导入模块...
            </div>
          }
        >
          <ImportWizard
            open
            onClose={() => setImportTarget(null)}
            importMode={excelImportMode}
            supplierName={piHeader?.supplierName}
            savedMapping={
              excelImportMode === 'pi'
                ? savedMapping
                : getTemplateForSupplier(piHeader?.supplierName ?? '', templateType)?.columnMappingJson
            }
            onConfirm={(rows, meta) => {
              void handleExcelImportConfirm(rows, meta)
            }}
            onSaveTemplate={(mapping) => {
              if (piHeader?.supplierName) {
                void saveMappingTemplate({
                  supplierName: piHeader.supplierName,
                  sourceType: templateType,
                  columnMappingJson: mapping,
                })
              }
            }}
          />
        </Suspense>
      ) : null}

      {systemSettingsOpen ? (
        <Suspense fallback={null}>
          <SystemSettingsModal open={systemSettingsOpen} onClose={() => setSystemSettingsOpen(false)} />
        </Suspense>
      ) : null}
      </div>
  )
}
