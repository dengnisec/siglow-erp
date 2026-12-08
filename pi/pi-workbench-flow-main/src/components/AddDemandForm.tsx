import { FileSpreadsheet, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { uid } from '../db'
import { useWorkbench } from '../store/WorkbenchContext'
import type { OrderDemand, ProductMaster } from '../types'
import { normalizeCurrency } from '../lib/exchangeRate'
import { findProductBySkuOrCode } from '../lib/productImage'
import { DEMAND_ORIGINAL_QTY_HINT, DEMAND_ORIGINAL_QTY_LABEL } from '../lib/labels'
import { Btn } from './DataCard'

interface DemandLineDraft {
  key: string
  sku: string
  productCode: string
  productName: string
  requiredQty: string
  targetPrice: string
  requiredDeliveryDate: string
  priceTolerancePercent: string
  remark: string
}

function emptyLine(defaultDelivery: string, tolerance: string): DemandLineDraft {
  return {
    key: uid('draft'),
    sku: '',
    productCode: '',
    productName: '',
    requiredQty: '',
    targetPrice: '',
    requiredDeliveryDate: defaultDelivery,
    priceTolerancePercent: tolerance,
    remark: '',
  }
}

function fillFromProduct(line: DemandLineDraft, product: ProductMaster): DemandLineDraft {
  return {
    ...line,
    sku: product.sku,
    productCode: product.productCode,
    productName: product.productName,
    targetPrice: product.unitPrice != null ? String(product.unitPrice) : line.targetPrice,
  }
}

function draftsToDemands(
  demandNo: string,
  currency: string,
  lines: DemandLineDraft[],
): OrderDemand[] {
  const normalizedCurrency = normalizeCurrency(currency)
  return lines
    .filter((line) => line.sku.trim() || line.productCode.trim())
    .map((line) => ({
      id: uid('dem'),
      demandNo: demandNo.trim(),
      sku: line.sku.trim(),
      productCode: line.productCode.trim(),
      supplierProductNo: '',
      productName: line.productName.trim(),
      requiredQty: Number(line.requiredQty) || 0,
      targetPrice: line.targetPrice.trim() ? Number(line.targetPrice) : undefined,
      currency: normalizedCurrency,
      requiredDeliveryDate: line.requiredDeliveryDate.trim(),
      priceTolerancePercent: Number(line.priceTolerancePercent) || 5,
      status: 'open',
      remark: line.remark.trim(),
    }))
}

interface AddDemandFormProps {
  onSaved?: () => void
  onImportListDemand?: () => void
  onImportExcel?: () => void
}

export function AddDemandForm({ onSaved, onImportListDemand, onImportExcel }: AddDemandFormProps) {
  const { products, currencySettings, addDemands } = useWorkbench()
  const defaultCurrency = currencySettings.defaultDemandCurrency
  const defaultTolerance = String(currencySettings.productPriceTolerancePercent)

  const [demandNo, setDemandNo] = useState('')
  const [defaultDeliveryDate, setDefaultDeliveryDate] = useState('')
  const [currency, setCurrency] = useState(defaultCurrency)
  const [lines, setLines] = useState<DemandLineDraft[]>(() => [
    emptyLine('', defaultTolerance),
  ])
  const [productPick, setProductPick] = useState('')
  const [saving, setSaving] = useState(false)

  const sortedPresets = useMemo(
    () => [...currencySettings.presetCurrencies].sort((a, b) => a.localeCompare(b)),
    [currencySettings.presetCurrencies],
  )

  const updateLine = (key: string, patch: Partial<DemandLineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  }

  const addEmptyLine = () => {
    setLines((prev) => [...prev, emptyLine(defaultDeliveryDate, defaultTolerance)])
  }

  const addFromProduct = () => {
    if (!productPick) return
    const product = products.find((p) => p.id === productPick)
    if (!product) return
    setLines((prev) => [...prev, fillFromProduct(emptyLine(defaultDeliveryDate, defaultTolerance), product)])
    setProductPick('')
  }

  const removeLine = (key: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)))
  }

  const applyDefaultDelivery = () => {
    if (!defaultDeliveryDate.trim()) return
    setLines((prev) =>
      prev.map((line) => ({ ...line, requiredDeliveryDate: defaultDeliveryDate.trim() })),
    )
  }

  const resetForm = () => {
    setDemandNo('')
    setDefaultDeliveryDate('')
    setCurrency(defaultCurrency)
    setLines([emptyLine('', defaultTolerance)])
    setProductPick('')
  }

  const handleSave = async () => {
    const items = draftsToDemands(demandNo, currency, lines)
    if (items.length === 0) {
      window.alert('请至少填写一行 SKU 或产品编号')
      return
    }
    const invalid = items.find((item) => !item.requiredQty)
    if (invalid) {
      window.alert('请填写有效的需求数量')
      return
    }

    setSaving(true)
    try {
      const { updated, added } = await addDemands(items)
      window.alert(`需求已保存：新增 ${added} 条，更新 ${updated} 条`)
      resetForm()
      onSaved?.()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-slate-600">{DEMAND_ORIGINAL_QTY_HINT}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">需求单号</span>
          <input
            value={demandNo}
            onChange={(e) => setDemandNo(e.target.value)}
            placeholder="如 PO-2025-001"
            className="rounded border border-slate-300 px-2 py-1.5"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">默认需求交期</span>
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
              <th className="px-2 py-2 font-medium">产品名称</th>
              <th className="px-2 py-2 font-medium">{DEMAND_ORIGINAL_QTY_LABEL}</th>
              <th className="px-2 py-2 font-medium">目标价</th>
              <th className="px-2 py-2 font-medium">交期</th>
              <th className="px-2 py-2 font-medium">容差%</th>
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
                    ['productName', 'text'],
                    ['requiredQty', 'number'],
                    ['targetPrice', 'number'],
                    ['requiredDeliveryDate', 'date'],
                    ['priceTolerancePercent', 'number'],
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
        {onImportListDemand && (
          <Btn
            variant="secondary"
            onClick={() => {
              onImportListDemand()
              onSaved?.()
            }}
          >
            <span className="inline-flex items-center gap-1">
              <FileSpreadsheet size={14} />
              需求清单导入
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
        <Btn variant="secondary" onClick={addEmptyLine}>
          <span className="inline-flex items-center gap-1">
            <Plus size={14} />
            添加一行
          </span>
        </Btn>
        <Btn onClick={() => void handleSave()} disabled={saving}>
          {saving ? '保存中...' : '保存需求'}
        </Btn>
      </div>
    </div>
  )
}
