import type { ExchangeRateSettings, PILine, ProductMaster } from '../types'
import { convertCurrency, normalizeCurrency } from './exchangeRate'
import { normalizeMatchKey } from './utils'
import { findProductBySkuOrCode } from './productImage'

export function findProductBySku(sku: string, products: ProductMaster[]): ProductMaster | undefined {
  const key = normalizeMatchKey(sku)
  if (!key) return undefined
  return products.find((p) => normalizeMatchKey(p.sku) === key)
}

export function resolveReferenceTargetPrice(
  sku: string,
  productCode: string,
  demandTargetPrice: number | undefined,
  demandCurrency: string | undefined,
  products: ProductMaster[],
): {
  targetPrice?: number
  targetCurrency: string
  fromProduct: boolean
} {
  if (demandTargetPrice != null && demandTargetPrice !== 0) {
    return {
      targetPrice: demandTargetPrice,
      targetCurrency: normalizeCurrency(demandCurrency),
      fromProduct: false,
    }
  }

  const product =
    findProductBySku(sku, products) ?? findProductBySkuOrCode(sku, productCode, products)

  if (product?.unitPrice != null) {
    return {
      targetPrice: product.unitPrice,
      targetCurrency: normalizeCurrency(product.currency ?? demandCurrency),
      fromProduct: true,
    }
  }

  return {
    targetPrice: demandTargetPrice,
    targetCurrency: normalizeCurrency(demandCurrency),
    fromProduct: false,
  }
}

export interface PIProductPriceCompare {
  product: ProductMaster
  productUnitPrice: number
  productCurrency: string
  piComparePrice: number
  comparisonCurrency: string
  diffPercent?: number
  exceedsTolerance: boolean
  conversionApplied: boolean
  missingRate: boolean
}

export function comparePIPriceToProduct(
  line: Pick<PILine, 'unitPrice' | 'currency'>,
  product: ProductMaster,
  exchangeRates: ExchangeRateSettings,
  tolerancePercent: number,
): PIProductPriceCompare | null {
  if (product.unitPrice == null || !Number.isFinite(product.unitPrice)) return null

  const piCurrency = normalizeCurrency(line.currency)
  const productCurrency = normalizeCurrency(product.currency)
  const { value: piComparePrice, converted } = convertCurrency(
    line.unitPrice,
    piCurrency,
    productCurrency,
    exchangeRates,
  )

  const missingRate = piCurrency !== productCurrency && !converted

  let diffPercent: number | undefined
  let exceedsTolerance = false
  if (product.unitPrice !== 0) {
    diffPercent = ((piComparePrice - product.unitPrice) / product.unitPrice) * 100
    exceedsTolerance = Math.abs(diffPercent) > tolerancePercent
  }

  return {
    product,
    productUnitPrice: product.unitPrice,
    productCurrency,
    piComparePrice,
    comparisonCurrency: productCurrency,
    diffPercent,
    exceedsTolerance,
    conversionApplied: converted,
    missingRate,
  }
}
