import type { CurrencySettings } from '../types'
import { COMMON_CURRENCIES, normalizeCurrency } from './exchangeRate'

export const DEFAULT_CURRENCY_SETTINGS: CurrencySettings = {
  presetCurrencies: [...COMMON_CURRENCIES],
  defaultProductCurrency: 'CNY',
  defaultPICurrency: 'CNY',
  defaultDemandCurrency: 'EUR',
  productPriceTolerancePercent: 5,
  updatedAt: new Date().toISOString(),
}

/** 下单需求（含需求清单）导入时的默认币种 */
export const DEFAULT_DEMAND_IMPORT_CURRENCY = 'EUR'

/** 标准 PI / 海运 INV&PL 一键导入固定使用 CNY */
export const STANDARD_IMPORT_CURRENCY = 'CNY'

export function ensurePresetCurrency(code: string, presets: string[], fallback = 'CNY'): string {
  const normalized = normalizeCurrency(code)
  if (presets.some((c) => normalizeCurrency(c) === normalized)) return normalized
  return normalizeCurrency(presets[0] ?? fallback)
}

export function normalizePresetList(codes: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const code of codes) {
    const c = normalizeCurrency(code)
    if (!c || seen.has(c)) continue
    seen.add(c)
    result.push(c)
  }
  return result.length > 0 ? result : [...COMMON_CURRENCIES]
}

export function sanitizeCurrencySettings(raw: Partial<CurrencySettings>): CurrencySettings {
  const presetCurrencies = normalizePresetList(raw.presetCurrencies ?? DEFAULT_CURRENCY_SETTINGS.presetCurrencies)
  return {
    presetCurrencies,
    defaultProductCurrency: ensurePresetCurrency(
      raw.defaultProductCurrency ?? DEFAULT_CURRENCY_SETTINGS.defaultProductCurrency,
      presetCurrencies,
    ),
    defaultPICurrency: ensurePresetCurrency(
      raw.defaultPICurrency ?? DEFAULT_CURRENCY_SETTINGS.defaultPICurrency,
      presetCurrencies,
    ),
    defaultDemandCurrency: ensurePresetCurrency(
      raw.defaultDemandCurrency ?? DEFAULT_CURRENCY_SETTINGS.defaultDemandCurrency,
      presetCurrencies,
    ),
    productPriceTolerancePercent:
      raw.productPriceTolerancePercent != null && raw.productPriceTolerancePercent >= 0
        ? raw.productPriceTolerancePercent
        : DEFAULT_CURRENCY_SETTINGS.productPriceTolerancePercent,
    updatedAt: raw.updatedAt ?? new Date().toISOString(),
  }
}
