import type { ExchangeRateSettings } from '../types'

export const COMMON_CURRENCIES = ['CNY', 'USD', 'EUR', 'GBP', 'HKD', 'JPY', 'AUD', 'CAD'] as const

export const DEFAULT_EXCHANGE_RATES: ExchangeRateSettings = {
  baseCurrency: 'CNY',
  rates: {
    USD: 7.25,
    EUR: 7.85,
    GBP: 9.15,
    HKD: 0.93,
    JPY: 0.048,
    AUD: 4.72,
    CAD: 5.32,
  },
  updatedAt: new Date().toISOString(),
}

export function normalizeCurrency(code?: string): string {
  return (code ?? '').trim().toUpperCase() || 'CNY'
}

/** 1 unit of `from` equals how many units of `to` */
export function getCrossRate(
  from: string,
  to: string,
  settings: ExchangeRateSettings,
): number | null {
  const f = normalizeCurrency(from)
  const t = normalizeCurrency(to)
  if (f === t) return 1

  const base = normalizeCurrency(settings.baseCurrency)
  const rateOf = (cur: string): number | null => {
    if (cur === base) return 1
    const r = settings.rates[cur]
    return r != null && r > 0 ? r : null
  }

  const fromToBase = rateOf(f)
  const toToBase = rateOf(t)
  if (fromToBase == null || toToBase == null) return null
  return fromToBase / toToBase
}

export function convertCurrency(
  amount: number,
  from: string,
  to: string,
  settings: ExchangeRateSettings,
): { value: number; converted: boolean } {
  const rate = getCrossRate(from, to, settings)
  if (rate == null) return { value: amount, converted: false }
  return { value: amount * rate, converted: normalizeCurrency(from) !== normalizeCurrency(to) }
}

export function formatExchangeHint(
  amount: number,
  from: string,
  to: string,
  settings: ExchangeRateSettings,
  digits = 4,
): string | null {
  const { value, converted } = convertCurrency(amount, from, to, settings)
  if (!converted) return null
  return `≈${value.toFixed(digits)} ${normalizeCurrency(to)}`
}
