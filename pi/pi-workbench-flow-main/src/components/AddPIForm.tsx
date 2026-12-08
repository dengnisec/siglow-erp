import { FileSpreadsheet, ImageIcon, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { uid } from '../db'
import { useWorkbench } from '../store/WorkbenchContext'
import type { ProductMaster } from '../types'
import { findProductBySkuOrCode } from '../lib/productImage'
import {
  collectMissingProductsFromPIRows,
  formatMissingProductsPrompt,
} from '../lib/piMissingProducts'
import {
  confirmPIImportDespiteCatalogMismatches,
  findPIImportCatalogMismatches,
} from '../lib/piImportCatalogMismatch'
import { normalizePILineMoney } from '../lib/amountTotals'
import { mergeProductImports } from '../lib/productImport'
import { Btn } from './DataCard'

interface PILineDraft {
  key: string
  sku: string
  productCode: string
  supplierProductNo: string
  productName: string
  quantity: string
  unitPrice: string
  deliveryDate: string
  packingInfo: string
  remark: string
}

function emptyLine(defaultDelivery: string): PILineDraft {
  return {
    key: uid('draft'),
    sku: '',
    productCode: '',
    supplierProductNo: '',
    productName: '',
    quantity: '',
    unitPrice: '',
    deliveryDate: defaultDelivery,
    packingInfo: '',
    remark: '',
  }
}

function fillFromProduct(line: PILineDraft, product: ProductMaster): PILineDraft {
  return {
    ...line,
    sku: product.sku,
    productCode: product.productCode,
    supplierProductNo: product.supplierProductNo,
    productName: product.productName,
    unitPrice: product.unitPrice != null ? String(product.unitPrice) : line.unitPrice,
  }
}

function draftsToRows(lines: PILineDraft[]): Record<string, string | number>[] {
  return lines
    .filter((line) => line.sku.trim() || line.productCode.trim())
    .map((line, i) => {
      const quantity = Number(line.quantity) || 0
      const { unitPrice, totalAmount } = normalizePILineMoney({
        quantity,
        unitPrice: Number(line.unitPrice) || 0,
      })
      return {
        rowNo: i + 1,
        sku: line.sku.trim(),
        productCode: line.productCode.trim(),
        supplierProductNo: line.supplierProductNo.trim(),
        productName: line.productName.trim(),
        quantity,
        unitPrice,
        totalAmount,
        deliveryDate: line.deliveryDate.trim(),
        packingInfo: line.packingInfo.trim(),
        remark: line.remark.trim(),
      }
    })
}

interface AddPIFormProps {
  onSaved?: () => void
  onImportStandardPI?: () => void
  onImportStandardCI?: () => void
  onImportExcel?: () => void
  onImportImage?: () => void
}

export function AddPIForm({
  onSaved,
  onImportStandardPI,
  onImportStandardCI,
  onImportExcel,
  onImportImage,
}: AddPIFormProps) {
  const { products, currencySettings, addProducts, createManualPI, exchangeRates } = useWorkbench()
  const defaultCurrency = currencySettings.defaultPICurrency
  const today = new Date().toISOString().slice(0, 10)

  const [piNo, setPiNo] = useState('')
  const [supplierName, setSupplierName] = useState('')
  const [piDate, setPiDate] = useState(today)
  const [currency, setCurrency] = useState(defaultCurrency)
  const [remark, setRemark] = useState('')
  const [defaultDeliveryDate, setDefaultDeliveryDate] = useState('')
  const [lines, setLines] = useState<PILineDraft[]>(() => [emptyLine('')])
  const [productPick, setProductPick] = useState('')
  const [saving, setSaving] = useState(false)

  const sortedPresets = useMemo(
    () => [...currencySettings.presetCurrencies].sort((a, b) => a.localeCompare(b)),
    [currencySettings.presetCurrencies],
  )

  const updateLine = (key: string, patch: Partial<PILineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  }

  const addEmptyLine = () => {
    setLines((prev) => [...prev, emptyLine(defaultDeliveryDate)])
  }

  const addFromProduct = () => {
    if (!productPick) return
    const product = products.find((p) => p.id === productPick)
    if (!product) return
    setLines((prev) => [...prev, fillFromProduct(emptyLine(defaultDeliveryDate), product)])
    setProductPick('')
  }

  const removeLine = (key: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)))
  }

  const applyDefaultDelivery = () => {
    if (!defaultDeliveryDate.trim()) return
    setLines((prev) =>
      prev.map((line) => ({ ...line, deliveryDate: defaultDeliveryDate.trim() })),
    )
  }

  const resetForm = () => {
    setPiNo('')
    setSupplierName('')
    setPiDate(today)
    setCurrency(defaultCurrency)
    setRemark('')
    setDefaultDeliveryDate('')
    setLines([emptyLine('')])
    setProductPick('')
  }

  const handleSave = async () => {
    if (!piNo.trim()) {
      window.alert('请填写 PI 号')
      return
    }
    const rowRecords = draftsToRows(lines)
    if (rowRecords.length === 0) {
      window.alert('请至少填写一行 SKU 或产品编号')
      return
    }
    const invalid = rowRecords.find((r) => !Number(r.quantity) || !Number(r.unitPrice))
    if (invalid) {
      window.alert('请为每行填写有效的数量和单价')
      return
    }

    setSaving(true)
    try {
      let productCatalog = products
      const missing = collectMissingProductsFromPIRows(rowRecords, productCatalog, currency)
      if (missing.length > 0 && window.confirm(formatMissingProductsPrompt(missing))) {
        await addProducts(missing)
        productCatalog = mergeProductImports(productCatalog, missing).products
      }

      const mismatchReport = findPIImportCatalogMismatches(
        rowRecords,
        productCatalog,
        currency,
        exchangeRates,
        currencySettings.productPriceTolerancePercent,
      )
      if (!confirmPIImportDespiteCatalogMismatches(mismatchReport)) {
        return
      }

      await createManualPI(
        {
          piNo,
          supplierName,
          piDate,
          currency,
          remark,
        },
        rowRecords,
        productCatalog,
      )
      window.alert(`PI「${piNo.trim()}」已创建，共 ${rowRecords.length} 行明细`)
      resetForm()
      onSaved?.()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">PI 号</span>
          <input
            value={piNo}
            onChange={(e) => setPiNo(e.target.value)}
            placeholder="如 PI-2025-001"
            className="rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">供应商名称</span>
          <input
            value={supplierName}
            onChange={(e) => setSupplierName(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">PI 日期</span>
          <input
            type="date"
            value={piDate}
            onChange={(e) => setPiDate(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">币种</span>
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5"
          >
            {sortedPresets.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-slate-500">备注</span>
          <input
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">默认交期</span>
          <div className="flex gap-2">
            <input
              type="date"
              value={defaultDeliveryDate}
              onChange={(e) => setDefaultDeliveryDate(e.target.value)}
              className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1.5"
            />
            <button
              type="button"
              onClick={applyDefaultDelivery}
              disabled={!defaultDeliveryDate}
              className="shrink-0 rounded border border-slate-300 px-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              应用到全部行
            </button>
          </div>
        </label>
        <label className="flex flex-col gap-1 text-sm lg:col-span-1">
          <span className="text-slate-500">从产品明细添加</span>
          <div className="flex gap-2">
            <select
              value={productPick}
              onChange={(e) => setProductPick(e.target.value)}
              className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
            >
              <option value="">选择产品...</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku || p.productCode || '—'} · {p.productName}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={addFromProduct}
              disabled={!productPick}
              className="shrink-0 rounded-lg bg-indigo-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              添加
            </button>
          </div>
        </label>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-2 py-2 font-medium">SKU</th>
              <th className="px-2 py-2 font-medium">产品编号</th>
              <th className="px-2 py-2 font-medium">供应商编号</th>
              <th className="px-2 py-2 font-medium">产品名称</th>
              <th className="px-2 py-2 font-medium">数量</th>
              <th className="px-2 py-2 font-medium">单价</th>
              <th className="px-2 py-2 font-medium">交期</th>
              <th className="px-2 py-2 font-medium">箱规</th>
              <th className="px-2 py-2 font-medium">备注</th>
              <th className="px-2 py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.key} className="border-t border-slate-100">
                {(
                  [
                    ['sku', 'text'],
                    ['productCode', 'text'],
                    ['supplierProductNo', 'text'],
                    ['productName', 'text'],
                    ['quantity', 'number'],
                    ['unitPrice', 'number'],
                    ['deliveryDate', 'date'],
                    ['packingInfo', 'text'],
                    ['remark', 'text'],
                  ] as const
                ).map(([field, type]) => (
                  <td key={field} className="px-1 py-1">
                    <input
                      type={type}
                      value={line[field]}
                      onChange={(e) => {
                        const value = e.target.value
                        updateLine(line.key, { [field]: value })
                        if (field === 'sku' || field === 'productCode') {
                          const product = findProductBySkuOrCode(
                            field === 'sku' ? value : line.sku,
                            field === 'productCode' ? value : line.productCode,
                            products,
                          )
                          if (product && !line.productName) {
                            updateLine(line.key, fillFromProduct({ ...line, [field]: value }, product))
                          }
                        }
                      }}
                      className="w-full min-w-[72px] rounded border border-slate-200 px-1.5 py-1"
                    />
                  </td>
                ))}
                <td className="px-1 py-1">
                  <button
                    type="button"
                    onClick={() => removeLine(line.key)}
                    disabled={lines.length <= 1}
                    className="rounded p-1 text-red-500 hover:bg-red-50 disabled:opacity-30"
                    title="删除行"
                  >
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap gap-2">
        {onImportStandardPI && (
          <Btn
            variant="secondary"
            onClick={() => {
              onImportStandardPI()
              onSaved?.()
            }}
          >
            <span className="inline-flex items-center gap-1">
              <FileSpreadsheet size={14} />
              标准 PI 导入
            </span>
          </Btn>
        )}
        {onImportStandardCI && (
          <Btn
            variant="secondary"
            onClick={() => {
              onImportStandardCI()
              onSaved?.()
            }}
          >
            <span className="inline-flex items-center gap-1">
              <FileSpreadsheet size={14} />
              标准 CI 导入
            </span>
          </Btn>
        )}
        {onImportExcel && (
          <Btn variant="secondary" onClick={onImportExcel}>
            <span className="inline-flex items-center gap-1">
              <FileSpreadsheet size={14} />
              导入 Excel
            </span>
          </Btn>
        )}
        {onImportImage && (
          <Btn variant="secondary" onClick={onImportImage}>
            <span className="inline-flex items-center gap-1">
              <ImageIcon size={14} />
              导入 PI 图片
            </span>
          </Btn>
        )}
        <Btn variant="secondary" onClick={addEmptyLine}>
          <span className="inline-flex items-center gap-1">
            <Plus size={14} />
            添加一行
          </span>
        </Btn>
        <Btn onClick={() => void handleSave()} disabled={saving}>
          {saving ? '保存中...' : '保存 PI'}
        </Btn>
      </div>
    </div>
  )
}
