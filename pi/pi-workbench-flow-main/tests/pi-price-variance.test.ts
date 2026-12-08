import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { PIHeader, PILine } from '../src/types/index.ts'
import {
  buildPriceVarianceExportRows,
} from '../src/lib/exportPiPriceVariance.ts'
import {
  buildProductPriceVarianceMap,
  filterVarianceList,
  formatPriceDiff,
  getPiPriceVarianceCount,
  getProductPriceVarianceList,
  piLineProductKey,
} from '../src/lib/piPriceVariance.ts'

function header(id: string, piNo: string, piDate: string): PIHeader {
  return {
    id,
    piNo,
    supplierName: 'SUP',
    piDate,
    currency: 'CNY',
    sourceType: 'excel',
    fileName: '',
    importedAt: '',
  }
}

function line(
  id: string,
  piId: string,
  productCode: string,
  qty: number,
  unitPrice: number,
): PILine {
  return {
    id,
    piId,
    rowNo: 1,
    sku: '',
    productCode,
    supplierProductNo: '',
    productName: 'Test Product',
    quantity: qty,
    unitPrice,
    totalAmount: qty * unitPrice,
    currency: 'CNY',
    recognitionStatus: 'ok',
  }
}

describe('piPriceVariance', () => {
  it('测试 1：同一产品跨 PI 价格不一致', () => {
    const headers = [header('pi-a', 'PI-A', '2026-01-01'), header('pi-b', 'PI-B', '2026-02-01')]
    const lines = [
      line('l1', 'pi-a', '905458', 100, 7.44),
      line('l2', 'pi-b', '905458', 200, 7.6),
    ]
    const map = buildProductPriceVarianceMap(headers, lines)
    const variance = map.get(piLineProductKey(lines[0]))!

    assert.equal(variance.hasVariance, true)
    assert.equal(variance.minPrice, 7.44)
    assert.equal(variance.maxPrice, 7.6)
    assert.equal(variance.maxDiffAmount, 0.16)
    assert.equal(variance.rows.length, 2)
  })

  it('测试 2：同一产品跨 PI 价格一致', () => {
    const headers = [header('pi-a', 'PI-A', '2026-01-01'), header('pi-b', 'PI-B', '2026-02-01')]
    const lines = [
      line('l1', 'pi-a', '905458', 100, 7.44),
      line('l2', 'pi-b', '905458', 200, 7.44),
    ]
    const map = buildProductPriceVarianceMap(headers, lines)
    const variance = map.get(piLineProductKey(lines[0]))!

    assert.equal(variance.hasVariance, false)
    assert.deepEqual(variance.uniquePrices, [7.44])
    assert.equal(variance.basePrice, 7.44)
  })

  it('测试 3：同一个 PI 内同一产品多行相同价格', () => {
    const headers = [header('pi-a', 'PI-A', '2026-01-01')]
    const lines = [
      line('l1', 'pi-a', '905458', 100, 7.44),
      line('l2', 'pi-a', '905458', 50, 7.44),
    ]
    const map = buildProductPriceVarianceMap(headers, lines)
    const variance = map.get(piLineProductKey(lines[0]))!
    const row = variance.rows[0]

    assert.equal(row.quantity, 150)
    assert.equal(row.unitPrice, 7.44)
    assert.equal(row.samePiMultiPrice, false)
    assert.equal(row.priceDisplay, '7.44')
  })

  it('测试 4：同一个 PI 内同一产品多行不同价格', () => {
    const headers = [header('pi-a', 'PI-A', '2026-01-01')]
    const lines = [
      line('l1', 'pi-a', '905458', 100, 7.44),
      line('l2', 'pi-a', '905458', 50, 7.6),
    ]
    const map = buildProductPriceVarianceMap(headers, lines)
    const variance = map.get(piLineProductKey(lines[0]))!
    const row = variance.rows[0]

    assert.equal(row.samePiMultiPrice, true)
    assert.equal(row.priceDisplay, '7.44 / 7.6')
    assert.deepEqual(row.unitPrices, [7.44, 7.6])
  })

  it('测试 5：搜索产品编号应能匹配 variance', () => {
    const headers = [
      header('pi-1', '26XL013', '2026-04-28'),
      header('pi-2', '27XL067', '2025-08-07'),
      header('pi-3', 'pi-3', '2026-05-20'),
    ]
    const lines = [
      line('l1', 'pi-1', '905458', 1000, 7.44),
      line('l2', 'pi-2', '905458', 1200, 7.6),
      line('l3', 'pi-3', '905458', 800, 7.44),
    ]
    const list = getProductPriceVarianceList(headers, lines)
    const variance = list.find((v) => v.productCode === '905458')!

    assert.equal(variance.hasVariance, true)
    assert.equal(variance.rows.length, 3)
    assert.equal(variance.uniquePrices.length, 2)
    assert.equal(variance.totalQuantity, 3000)

    const filtered = filterVarianceList(list, { keyword: '905458' })
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0].productCode, '905458')
  })

  it('测试 4（PI 筛选）：按 PI 号筛选异常产品', () => {
    const headers = [
      header('pi-1', '25XL049', '2026-01-01'),
      header('pi-2', '26XL013', '2026-02-01'),
      header('pi-3', '27XL067', '2026-03-01'),
    ]
    const lines = [
      line('l1', 'pi-1', '905458', 100, 7.44),
      line('l2', 'pi-2', '905458', 100, 7.6),
      line('l3', 'pi-3', '905458', 100, 7.44),
      line('l4', 'pi-1', '111111', 50, 1),
      line('l5', 'pi-2', '111111', 50, 2),
    ]
    const list = getProductPriceVarianceList(headers, lines)
    const piFiltered = filterVarianceList(list, { piNo: '25XL049' })
    assert.ok(piFiltered.some((v) => v.productCode === '905458'))
    assert.equal(getPiPriceVarianceCount('25XL049', list), 2)
  })

  it('测试 5（导出 Excel）：导出字段完整', () => {
    const headers = [
      header('pi-1', '26XL013', '2026-04-28'),
      header('pi-2', '27XL067', '2025-08-07'),
    ]
    const lines = [
      line('l1', 'pi-1', '905458', 1000, 7.44),
      line('l2', 'pi-2', '905458', 1200, 7.6),
    ]
    const list = getProductPriceVarianceList(headers, lines)
    const rows = buildPriceVarianceExportRows(list)

    assert.equal(rows.length, 2)
    const expectedKeys = [
      '产品Key',
      'SKU',
      '产品编号',
      '产品名称',
      'PI号',
      'PI日期',
      '供应商',
      '数量',
      '单价',
      '金额',
      '基准价',
      '最低价',
      '最高价',
      '差异金额',
      '差异百分比',
      '价格状态',
      '是否同PI多价格',
    ]
    for (const key of expectedKeys) {
      assert.ok(key in rows[0], `missing export column: ${key}`)
    }
    assert.ok(rows.every((r) => r['产品编号'] === '905458'))
    assert.deepEqual(
      rows.map((r) => r['PI号']).sort(),
      ['26XL013', '27XL067'],
    )
  })

  it('基准价差异格式', () => {
    assert.equal(formatPriceDiff(7.6, 7.44), '+0.16 / +2.15%')
    assert.equal(formatPriceDiff(7.44, 7.44), '同基准')
  })

  it('完整条码优先于 productCode 分组', () => {
    const headers = [header('pi-a', 'PI-A', '2026-01-01')]
    const eanLine: PILine = {
      ...line('l1', 'pi-a', '905458', 1, 1),
      sku: '8053630050169',
      productCode: '905458',
    }
    const map = buildProductPriceVarianceMap(headers, [eanLine])
    assert.equal(piLineProductKey(eanLine), 'ean:8053630050169')
    assert.equal(map.has('ean:8053630050169'), true)
    assert.equal(map.has('code:905458'), false)
  })

  it('PI 行按日期从旧到新排序', () => {
    const headers = [
      header('pi-1', '26XL013', '2026-04-28'),
      header('pi-2', '27XL067', '2025-08-07'),
    ]
    const lines = [
      line('l1', 'pi-1', '905458', 100, 7.44),
      line('l2', 'pi-2', '905458', 100, 7.6),
    ]
    const variance = getProductPriceVarianceList(headers, lines)[0]
    assert.equal(variance.rows[0].piNo, '27XL067')
    assert.equal(variance.rows[1].piNo, '26XL013')
  })
})
