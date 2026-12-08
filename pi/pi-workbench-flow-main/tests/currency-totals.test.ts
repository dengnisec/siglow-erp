import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { roundUnitPrice, totalInOneCurrency } from '../src/lib/amountTotals.ts'
import { DEFAULT_EXCHANGE_RATES, normalizeCurrency } from '../src/lib/exchangeRate.ts'

describe('currency totals', () => {
  it('treats a blank currency as CNY', () => {
    assert.equal(normalizeCurrency(''), 'CNY')
    assert.equal(normalizeCurrency('   '), 'CNY')
    assert.equal(normalizeCurrency(undefined), 'CNY')
  })

  it('keeps at least four decimal places on unit prices', () => {
    assert.equal(roundUnitPrice(1.23456), 1.2346)
    assert.equal(roundUnitPrice(1.2), 1.2)
  })

  it('sums a single currency directly', () => {
    assert.equal(
      totalInOneCurrency([
        { amount: 10, currency: 'USD' },
        { amount: 2.5, currency: 'usd' },
      ]),
      12.5,
    )
  })

  it('does not add mixed currencies without a conversion', () => {
    assert.equal(
      totalInOneCurrency([
        { amount: 10, currency: 'CNY' },
        { amount: 3, currency: 'USD' },
      ]),
      10,
    )
  })

  it('converts mixed currencies into the exchange base', () => {
    const total = totalInOneCurrency(
      [
        { amount: 10, currency: 'CNY' },
        { amount: 2, currency: 'USD' },
      ],
      DEFAULT_EXCHANGE_RATES,
    )
    assert.equal(total, 24.5)
  })
})
