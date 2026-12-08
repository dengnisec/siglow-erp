import { useMemo } from 'react'
import { formatUnitPrice } from '../lib/amountTotals'
import type { PILine } from '../types'
import { useWorkbench } from '../store/WorkbenchContext'
import { normalizeCurrency } from '../lib/exchangeRate'
import {
  comparePIPriceToProduct,
  findProductBySku,
} from '../lib/piProductPriceCompare'

interface PIUnitPriceCellProps {
  line: PILine
  convertMode: boolean
}

export function PIUnitPriceCell({ line, convertMode }: PIUnitPriceCellProps) {
  const { products, exchangeRates, currencySettings } = useWorkbench()

  const compare = useMemo(() => {
    const product = findProductBySku(line.sku, products)
    if (!product) return null
    return comparePIPriceToProduct(
      line,
      product,
      exchangeRates,
      currencySettings.productPriceTolerancePercent,
    )
  }, [line, products, exchangeRates, currencySettings.productPriceTolerancePercent])

  const currenciesDiffer =
    compare != null &&
    normalizeCurrency(line.currency) !== normalizeCurrency(compare.productCurrency)

  const showComparison = compare != null && (!currenciesDiffer || convertMode)
  const highlight = showComparison && compare.exceedsTolerance

  return (
    <div
      className={`min-w-[88px] ${highlight ? 'rounded bg-amber-100 px-1 py-0.5 ring-1 ring-amber-400' : ''}`}
      title={
        showComparison && compare.diffPercent != null
          ? `与产品明细价差 ${compare.diffPercent > 0 ? '+' : ''}${compare.diffPercent.toFixed(2)}%（容差 ±${currencySettings.productPriceTolerancePercent}%）`
          : undefined
      }
    >
      <div className={`tabular-nums ${highlight ? 'font-semibold text-amber-900' : ''}`}>
        {formatUnitPrice(line.unitPrice)} {line.currency}
      </div>

      {compare && (
        <div className="mt-0.5 space-y-0.5 text-[10px] leading-tight">
          <div className="text-slate-500">
            明细 {formatUnitPrice(compare.productUnitPrice)} {compare.productCurrency}
          </div>

          {convertMode && currenciesDiffer && compare.missingRate && (
            <div className="text-amber-600">缺汇率，无法换算对比</div>
          )}

          {convertMode && currenciesDiffer && !compare.missingRate && (
            <div className="text-indigo-700">
              ≈{compare.piComparePrice.toFixed(4)} {compare.comparisonCurrency}
            </div>
          )}

          {showComparison && compare.diffPercent != null && (
            <div className={highlight ? 'font-medium text-amber-800' : 'text-slate-500'}>
              价差 {compare.diffPercent > 0 ? '+' : ''}
              {compare.diffPercent.toFixed(1)}%
            </div>
          )}

          {currenciesDiffer && !convertMode && (
            <div className="text-slate-400">币种不同，请点「一键换算」</div>
          )}
        </div>
      )}
    </div>
  )
}
