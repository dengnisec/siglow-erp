import { normalizeCurrency } from '../lib/exchangeRate'

interface ImportCurrencySelectProps {
  label?: string
  value: string
  presetCurrencies: string[]
  onChange: (currency: string) => void
  hint?: string
  className?: string
}

export function ImportCurrencySelect({
  label = '导入币种',
  value,
  presetCurrencies,
  onChange,
  hint,
  className = '',
}: ImportCurrencySelectProps) {
  const options = presetCurrencies.map((c) => normalizeCurrency(c)).filter(Boolean)

  return (
    <label className={`flex flex-col gap-1 text-sm ${className}`}>
      <span className="font-medium text-slate-700">{label}</span>
      <select
        value={normalizeCurrency(value)}
        onChange={(e) => onChange(e.target.value)}
        className="rounded border border-slate-300 bg-white px-2 py-1.5"
      >
        {options.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      {hint && <span className="text-xs text-slate-500">{hint}</span>}
    </label>
  )
}
