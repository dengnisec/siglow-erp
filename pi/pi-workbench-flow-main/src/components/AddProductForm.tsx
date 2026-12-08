import { FileSpreadsheet, ImageIcon, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { uid } from '../db'
import { roundUnitPrice } from '../lib/amountTotals'
import { useWorkbench } from '../store/WorkbenchContext'
import type { ProductMaster } from '../types'
import { normalizeCurrency } from '../lib/exchangeRate'
import { Btn } from './DataCard'

interface ProductLineDraft {
  key: string
  sku: string
  productCode: string
  supplierProductNo: string
  productName: string
  unitPrice: string
  category: string
  unit: string
  remark: string
}

function emptyLine(): ProductLineDraft {
  return {
    key: uid('draft'),
    sku: '',
    productCode: '',
    supplierProductNo: '',
    productName: '',
    unitPrice: '',
    category: '',
    unit: '',
    remark: '',
  }
}

function draftsToProducts(lines: ProductLineDraft[], currency: string): ProductMaster[] {
  const importCurrency = normalizeCurrency(currency)
  return lines
    .filter((line) => line.sku.trim() || line.productCode.trim())
    .map((line) => {
      const unitPrice = line.unitPrice.trim() ? Number(line.unitPrice) : undefined
      return {
        id: uid('prod'),
        sku: line.sku.trim(),
        productCode: line.productCode.trim(),
        supplierProductNo: line.supplierProductNo.trim(),
        productName: line.productName.trim(),
        unitPrice:
          unitPrice !== undefined && Number.isFinite(unitPrice) ? roundUnitPrice(unitPrice) : undefined,
        currency: importCurrency,
        category: line.category.trim(),
        unit: line.unit.trim(),
        remark: line.remark.trim(),
      }
    })
}

interface AddProductFormProps {
  onSaved?: () => void
  onImportExcel?: () => void
  onImportImage?: () => void
}

export function AddProductForm({ onSaved, onImportExcel, onImportImage }: AddProductFormProps) {
  const { currencySettings, addProducts } = useWorkbench()
  const defaultCurrency = currencySettings.defaultProductCurrency

  const [currency, setCurrency] = useState(defaultCurrency)
  const [lines, setLines] = useState<ProductLineDraft[]>(() => [emptyLine()])
  const [saving, setSaving] = useState(false)

  const sortedPresets = useMemo(
    () => [...currencySettings.presetCurrencies].sort((a, b) => a.localeCompare(b)),
    [currencySettings.presetCurrencies],
  )

  const updateLine = (key: string, patch: Partial<ProductLineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  }

  const addEmptyLine = () => {
    setLines((prev) => [...prev, emptyLine()])
  }

  const removeLine = (key: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)))
  }

  const resetForm = () => {
    setCurrency(defaultCurrency)
    setLines([emptyLine()])
  }

  const handleSave = async () => {
    const items = draftsToProducts(lines, currency)
    if (items.length === 0) {
      window.alert('请至少填写一行 SKU 或产品编号')
      return
    }

    setSaving(true)
    try {
      const result = await addProducts(items)
      window.alert(`产品已保存：新增 ${result.added} 条，更新 ${result.updated} 条`)
      resetForm()
      onSaved?.()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <label className="flex max-w-xs flex-col gap-1 text-sm">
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

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-2 py-2 font-medium">SKU</th>
              <th className="px-2 py-2 font-medium">产品编号</th>
              <th className="px-2 py-2 font-medium">供应商编号</th>
              <th className="px-2 py-2 font-medium">产品名称</th>
              <th className="px-2 py-2 font-medium">单价</th>
              <th className="px-2 py-2 font-medium">分类</th>
              <th className="px-2 py-2 font-medium">单位</th>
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
                    ['unitPrice', 'number'],
                    ['category', 'text'],
                    ['unit', 'text'],
                    ['remark', 'text'],
                  ] as const
                ).map(([field, type]) => (
                  <td key={field} className="px-1 py-1">
                    <input
                      type={type}
                      value={line[field]}
                      onChange={(e) => updateLine(line.key, { [field]: e.target.value })}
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
              导入图片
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
          {saving ? '保存中...' : '保存产品'}
        </Btn>
      </div>
    </div>
  )
}
