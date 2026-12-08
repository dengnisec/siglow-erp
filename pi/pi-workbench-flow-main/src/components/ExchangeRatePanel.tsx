import { useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import { normalizeCurrency } from '../lib/exchangeRate'

export function ExchangeRatePanel({ readOnly = false }: { readOnly?: boolean }) {
  const { exchangeRates, currencySettings, setExchangeBaseCurrency, setExchangeRate, removeExchangeRate } =
    useWorkbench()
  const [newCurrency, setNewCurrency] = useState('')

  const sortedRates = useMemo(
    () =>
      Object.entries(exchangeRates.rates).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    [exchangeRates.rates],
  )

  const addCurrency = () => {
    const code = normalizeCurrency(newCurrency)
    if (!code || code === normalizeCurrency(exchangeRates.baseCurrency)) return
    if (exchangeRates.rates[code] != null) return
    setExchangeRate(code, 1)
    setNewCurrency('')
  }

  return (
    <div className="mt-4 border-t border-slate-100 pt-4">
      <h3 className="mb-1 text-sm font-semibold text-slate-700">货币汇率（手动）</h3>
      <p className="mb-3 text-xs text-slate-500">
        设定基准币后，填写「1 外币 = X 基准币」。价格对比时将 PI 单价换算到目标价币种后再判断异常。
      </p>

      <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-500">基准货币</span>
          <select
            value={exchangeRates.baseCurrency}
            onChange={(e) => setExchangeBaseCurrency(e.target.value)}
            disabled={readOnly}
            className="rounded border border-slate-300 px-2 py-1.5"
          >
            {currencySettings.presetCurrencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2 lg:col-span-3">
          <span className="text-slate-500">添加外币</span>
          {!readOnly ? (
            <div className="flex gap-2">
              <input
                value={newCurrency}
                onChange={(e) => setNewCurrency(e.target.value.toUpperCase())}
                placeholder="如 THB"
                className="flex-1 rounded border border-slate-300 px-2 py-1.5 uppercase"
              />
              <button
                type="button"
                onClick={addCurrency}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
              >
                添加
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500">只读身份不可修改汇率</p>
          )}
        </label>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {sortedRates.map(([currency, rate]) => (
          <label key={currency} className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm">
            <span className="flex items-center justify-between text-slate-600">
              <span>
                1 {currency} =
              </span>
              {!readOnly ? (
                <button
                  type="button"
                  onClick={() => removeExchangeRate(currency)}
                  className="text-xs text-red-500 hover:underline"
                >
                  删除
                </button>
              ) : null}
            </span>
            <div className="flex items-center gap-1">
              <input
                type="number"
                step="any"
                min="0"
                value={rate}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v) && v > 0) setExchangeRate(currency, v)
                }}
                disabled={readOnly}
                className="w-full rounded border border-slate-300 px-2 py-1.5 disabled:bg-slate-100"
              />
              <span className="shrink-0 text-slate-500">{exchangeRates.baseCurrency}</span>
            </div>
          </label>
        ))}
      </div>

      {sortedRates.length === 0 && (
        <p className="text-xs text-amber-600">尚未配置外币汇率，仅同币种价格可直接对比。</p>
      )}
    </div>
  )
}
