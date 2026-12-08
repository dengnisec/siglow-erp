import { useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import { normalizeCurrency } from '../lib/exchangeRate'
import { ExchangeRatePanel } from './ExchangeRatePanel'

interface SystemCurrencyPanelProps {
  embedded?: boolean
  readOnly?: boolean
}

export function SystemCurrencyPanel({ embedded = false, readOnly = false }: SystemCurrencyPanelProps) {
  const {
    currencySettings,
    addPresetCurrency,
    removePresetCurrency,
    setDefaultProductCurrency,
    setDefaultPICurrency,
    setDefaultDemandCurrency,
  } = useWorkbench()
  const [newCurrency, setNewCurrency] = useState('')

  const sortedPresets = useMemo(
    () => [...currencySettings.presetCurrencies].sort((a, b) => a.localeCompare(b)),
    [currencySettings.presetCurrencies],
  )

  const handleAdd = () => {
    const code = normalizeCurrency(newCurrency)
    if (!code) return
    addPresetCurrency(code)
    setNewCurrency('')
  }

  return (
    <div className={embedded ? '' : 'mt-4 border-t border-slate-100 pt-4'}>
      {!embedded && (
        <>
          <h3 className="mb-1 text-sm font-semibold text-slate-700">系统预留货币单位</h3>
          <p className="mb-3 text-xs text-slate-500">
            维护可用币种列表。产品 / PI / 下单需求导入时从此列表选择币种，不再从 Excel 读取币种列。
          </p>
        </>
      )}
      {embedded && (
        <p className="mb-3 text-sm text-slate-600">
          维护可用币种、默认导入币种及手动汇率。产品 / PI / 下单需求导入时从此列表选择币种；跨币种比价时将 PI 单价换算到目标价币种。
        </p>
      )}

      <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">产品导入默认币种</span>
          <select
            value={currencySettings.defaultProductCurrency}
            onChange={(e) => setDefaultProductCurrency(e.target.value)}
            disabled={readOnly}
            className="rounded border border-slate-300 px-2 py-1.5"
          >
            {sortedPresets.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">PI 导入默认币种</span>
          <select
            value={currencySettings.defaultPICurrency}
            onChange={(e) => setDefaultPICurrency(e.target.value)}
            disabled={readOnly}
            className="rounded border border-slate-300 px-2 py-1.5"
          >
            {sortedPresets.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">下单需求默认币种</span>
          <select
            value={currencySettings.defaultDemandCurrency}
            onChange={(e) => setDefaultDemandCurrency(e.target.value)}
            disabled={readOnly}
            className="rounded border border-slate-300 px-2 py-1.5"
          >
            {sortedPresets.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2 lg:col-span-1">
          <span className="text-slate-500">添加预留币种</span>
          <div className="flex gap-2">
            <input
              value={newCurrency}
              onChange={(e) => setNewCurrency(e.target.value.toUpperCase())}
              placeholder="如 THB"
              disabled={readOnly}
              className="flex-1 rounded border border-slate-300 px-2 py-1.5 uppercase disabled:bg-slate-100"
            />
            {!readOnly ? (
              <button
                type="button"
                onClick={handleAdd}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
              >
                添加
              </button>
            ) : null}
          </div>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        {sortedPresets.map((currency) => (
          <span
            key={currency}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700"
          >
            {currency}
            {sortedPresets.length > 1 && !readOnly ? (
              <button
                type="button"
                onClick={() => removePresetCurrency(currency)}
                className="text-red-500 hover:underline"
                title="从预留列表移除"
              >
                ×
              </button>
            ) : null}
          </span>
        ))}
      </div>

      <ExchangeRatePanel readOnly={readOnly} />
    </div>
  )
}
