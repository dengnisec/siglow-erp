import type { Locale } from '../i18n'

const localeMap: Record<Locale, string> = {
  zh: 'zh-CN',
  en: 'en-GB',
  it: 'it-IT',
}

export const localeTag = (locale: Locale) => localeMap[locale]

export const formatNumber = (value: number | string, locale: Locale, options: Intl.NumberFormatOptions = {}) =>
  new Intl.NumberFormat(localeTag(locale), options).format(Number(value) || 0)

export const formatMoney = (value: number | string, currency: string, locale: Locale) =>
  new Intl.NumberFormat(localeTag(locale), { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(value) || 0)

export const formatDateTime = (value: string | number | Date, locale: Locale, options: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat(localeTag(locale), options).format(new Date(value))
