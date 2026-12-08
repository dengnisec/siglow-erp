import type { ExchangeRateSettings } from '../types'
import type { OrderDemand, PILine } from '../types'
import { convertCurrency, normalizeCurrency } from './exchangeRate'

/** 四舍五入到指定小数位，消除浮点误差 */
export function roundDecimal(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

export function roundMoney(value: number): number {
  return roundDecimal(value, 2)
}

export function roundUnitPrice(value: number): number {
  return roundDecimal(value, 4)
}

export function formatUnitPrice(value: number | null | undefined): string {
  return formatDecimal(value, 4)
}

export function roundWeight(value: number): number {
  return roundDecimal(value, 3)
}

export function roundCbm(value: number): number {
  return roundDecimal(value, 4)
}

export function formatDecimal(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return ''
  return roundDecimal(value, decimals).toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  })
}

export function piLineAmount(line: Pick<PILine, 'quantity' | 'unitPrice'>): number {
  return roundMoney((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0))
}

export function lineAmount(qty: number, unitPrice?: number, totalAmount?: number): number {
  if (totalAmount != null && Number.isFinite(totalAmount)) return roundMoney(totalAmount)
  return roundMoney((qty || 0) * (unitPrice ?? 0))
}

export function totalInOneCurrency(
  parts: { amount: number; currency?: string }[],
  rates?: ExchangeRateSettings,
): number {
  if (parts.length === 0) return 0
  const currencies = parts.map((part) => normalizeCurrency(part.currency))
  const unique = [...new Set(currencies)]
  if (unique.length === 1) {
    return roundMoney(parts.reduce((sum, part) => sum + part.amount, 0))
  }

  const target = normalizeCurrency(rates?.baseCurrency)
  let sum = 0
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    const from = currencies[index] ?? target
    if (from === target) {
      sum += part.amount
      continue
    }
    if (!rates) continue
    const converted = convertCurrency(part.amount, from, target, rates)
    if (!converted.converted) continue
    sum += converted.value
  }
  return roundMoney(sum)
}

export function sumImportRowAmounts(
  rows: Record<string, string | number>[],
  rates?: ExchangeRateSettings,
): number {
  return totalInOneCurrency(
    rows.map((row) => ({
      amount: importRowAmount(row),
      currency: row.currency != null && row.currency !== '' ? String(row.currency) : undefined,
    })),
    rates,
  )
}

export function importRowAmount(row: Record<string, string | number>): number {
  const totalAmount = row.totalAmount
  if (totalAmount !== undefined && totalAmount !== '') {
    const n = Number(totalAmount)
    if (Number.isFinite(n)) return roundMoney(n)
  }
  const amount = row.amount
  if (amount !== undefined && amount !== '') {
    const n = Number(amount)
    if (Number.isFinite(n)) return roundMoney(n)
  }
  const unitPrice = row.unitPrice
  return lineAmount(
    Number(row.quantity) || 0,
    unitPrice !== undefined && unitPrice !== '' ? Number(unitPrice) : undefined,
  )
}

export function sumPILineAmounts(lines: Array<Pick<PILine, 'quantity' | 'unitPrice' | 'currency'>>, rates?: ExchangeRateSettings): number {
  return totalInOneCurrency(
    lines.map((line) => ({ amount: piLineAmount(line), currency: line.currency })),
    rates,
  )
}

export function sumDemandAmounts(rows: OrderDemand[], rates?: ExchangeRateSettings): number {
  return totalInOneCurrency(
    rows.map((row) => ({ amount: lineAmount(row.requiredQty, row.targetPrice), currency: row.currency })),
    rates,
  )
}

export function primaryCurrency(currencies: (string | undefined)[], fallback = 'CNY'): string {
  const valid = currencies.map((c) => (c ?? '').trim()).filter(Boolean)
  if (!valid.length) return fallback
  const unique = [...new Set(valid)]
  return unique.length === 1 ? unique[0] : unique.join('/')
}

export function formatMoney(amount: number, currency?: string): string {
  const formatted = roundMoney(amount).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return currency ? `${currency} ${formatted}` : formatted
}

export function normalizePILineMoney(line: Pick<PILine, 'quantity' | 'unitPrice'>): {
  unitPrice: number
  totalAmount: number
} {
  const unitPrice = roundUnitPrice(Number(line.unitPrice) || 0)
  const totalAmount = piLineAmount({ ...line, unitPrice })
  return { unitPrice, totalAmount }
}
