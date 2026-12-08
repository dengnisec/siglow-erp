import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { PILine, SeaShipment, SeaShipmentLine, StatusSummaryRow } from '../src/types/index.ts'
import { consolidateStatusRowsBySku, computeStatusSummary } from '../src/lib/statusCalculation.ts'
import { enrichStatusRowsWithShipments } from '../src/lib/shipmentSummary.ts'
import {
  activeShippedQtyOf,
  arrivedShippedQtyOf,
  coveredShippedQtyOf,
  isShipShort,
  isVisibleShipmentShort,
  pendingShipmentBatches,
  rowNeedsTracking,
  shipmentTargetQty,
  shipShortQty,
  visibleShipmentShortQty,
} from '../src/lib/fulfillmentTracking.ts'
import {
  detectAliasBarcodeConflicts,
  detectGlobalAliasEanConflicts,
  EMPTY_SKU_ALIAS_INDEX,
  matchSeaLineToPiLines,
} from '../src/lib/skuAlias.ts'

const EAN_977 = '8053291560977'
const EAN_953 = '8053291560953'

function piLine(
  id: string,
  piId: string,
  piNo: string,
  qty: number,
  productCode: string,
  sku = '',
): PILine {
  return {
    id,
    piId,
    rowNo: 1,
    sku,
    productCode,
    supplierProductNo: '',
    productName: 'Test Product',
    quantity: qty,
    unitPrice: 1,
    currency: 'USD',
    deliveryDate: '2026-06-01',
    recognitionStatus: 'ok',
    processMeta: {},
  }
}

function piHeader(id: string, piNo: string) {
  return { id, piNo, supplierName: 'SUP', piDate: '2026-01-01', currency: 'USD', sourceType: 'excel' as const, fileName: '', importedAt: '' }
}

describe('tracking accuracy — 8053291560977 acceptance', () => {
  const piHeaders = new Map([
    ['pi067', piHeader('pi067', '25XL067')],
    ['pi107', piHeader('pi107', '25XL107')],
    ['pi144', piHeader('pi144', '25XL144')],
    ['pi010', piHeader('pi010', '26XL010')],
  ])

  const piHeaderById = new Map(
    [...piHeaders.values()].map((h) => [
      h.id,
      {
        piNo: h.piNo,
        supplierName: h.supplierName,
        inTransitStatus: '',
        warehouseArrivalStatus: '',
        expectedArrivalDate: '',
        warehouseArrivalDate: '',
        shipmentDate: '',
        containerNo: '',
      },
    ]),
  )

  const allPiLines: PILine[] = [
    piLine('l067', 'pi067', '25XL067', 3576, EAN_977),
    piLine('l107', 'pi107', '25XL107', 24, EAN_977, '906097'),
    piLine('l144', 'pi144', '25XL144', 1200, EAN_977, '956097'),
    piLine('l010', 'pi010', '26XL010', 1056, EAN_953, '956098'),
  ]

  const shipments: SeaShipment[] = [
    {
      id: 'ship1',
      invoiceNo: '25XL144',
      containerNo: 'TEMU7257418',
      shipmentDate: '2026-02-08',
      fileName: 'a.xlsx',
      importedAt: '',
      expectedArrivalDate: '2026-03-30',
    },
    {
      id: 'ship2',
      invoiceNo: '26XL010',
      containerNo: 'TEMU6923443',
      shipmentDate: '2026-04-18',
      fileName: 'b.xlsx',
      importedAt: '',
      expectedArrivalDate: '2026-06-18',
    },
  ]

  const seaLines: SeaShipmentLine[] = [
    {
      id: 'sl1',
      shipmentId: 'ship1',
      rowNo: 1,
      barcode: EAN_977,
      artNo: '560977',
      productName: 'P977',
      quantity: 1200,
      matchedPiLineIds: ['l067', 'l107', 'l144'],
      matchedPiIds: ['pi067', 'pi107', 'pi144'],
      matchConfidence: 'exact_barcode',
    },
    {
      id: 'sl2',
      shipmentId: 'ship2',
      rowNo: 1,
      barcode: EAN_953,
      artNo: '560953',
      productName: 'P953',
      quantity: 1056,
      matchedPiLineIds: ['l010'],
      matchedPiIds: ['pi010'],
      matchConfidence: 'exact_barcode',
    },
  ]

  it('merges same-barcode PI rows with total 4800 and all PI numbers', () => {
    const raw = computeStatusSummary({
      piLines: allPiLines,
      demands: [],
      products: [],
      lineMatches: new Map(),
      manualBindings: new Map(),
      piHeaderById,
      aliasIndex: EMPTY_SKU_ALIAS_INDEX,
    })
    const merged = consolidateStatusRowsBySku(raw, allPiLines, EMPTY_SKU_ALIAS_INDEX, piHeaderById)
    const row = merged.find((r) => r.productCode === EAN_977 || r.sku === EAN_977)
    assert.ok(row, 'expected merged row for 8053291560977')
    assert.equal(row!.piTotalQty, 4800)
    assert.deepEqual(row!.piNos?.sort(), ['25XL067', '25XL107', '25XL144'])
  })

  it('shows only TEMU7257418=1200 and excludes TEMU6923443', () => {
    const raw = computeStatusSummary({
      piLines: allPiLines,
      demands: [],
      products: [],
      lineMatches: new Map(),
      manualBindings: new Map(),
      piHeaderById,
      aliasIndex: EMPTY_SKU_ALIAS_INDEX,
    })
    const merged = consolidateStatusRowsBySku(raw, allPiLines, EMPTY_SKU_ALIAS_INDEX, piHeaderById)
    const enriched = enrichStatusRowsWithShipments(merged, shipments, seaLines, allPiLines)
    const row = enriched.find((r) => r.productCode === EAN_977)!
    const containers = row.shipmentBreakdown?.map((b) => b.containerNo) ?? []
    assert.ok(containers.includes('TEMU7257418'))
    assert.ok(!containers.includes('TEMU6923443'))
    const temu725 = row.shipmentBreakdown?.find((b) => b.containerNo === 'TEMU7257418')
    assert.equal(temu725?.quantity, 1200)
  })

  it('computes ship short 3600 and keeps row in tracking', () => {
    const row: StatusSummaryRow = {
      id: 't1',
      piLineIds: ['l067', 'l107', 'l144'],
      sku: '',
      productCode: EAN_977,
      productName: 'P',
      supplierProductNo: '',
      piTotalQty: 4800,
      qtyDiff: 4800,
      quantityStatus: 'pi_new',
      priceStatus: 'display_only',
      deliveryStatus: 'display_only',
      matchStatus: 'no_match',
      finalStatus: 'pi_new',
      exceptionTags: [],
      matchMethod: 'none',
      isResolved: false,
      piNos: ['25XL067', '25XL107', '25XL144'],
      shipmentBreakdown: [
        {
          containerNo: 'TEMU7257418',
          quantity: 1200,
          expectedArrivalDate: '2026-03-30',
          inTransitStatus: 'in_transit',
        },
      ],
      shippedQtyTotal: 1200,
    }
    assert.equal(coveredShippedQtyOf(row), 1200)
    assert.equal(isShipShort(row), true)
    assert.equal(shipShortQty(row), 3600)
    assert.equal(visibleShipmentShortQty(row), 3600)
    assert.equal(rowNeedsTracking(row), true)
  })

  it('hides arrived container from pending but counts in covered', () => {
    const row: StatusSummaryRow = {
      id: 't2',
      piLineIds: ['l067', 'l107', 'l144'],
      sku: '',
      productCode: EAN_977,
      productName: 'P',
      supplierProductNo: '',
      piTotalQty: 4800,
      qtyDiff: 4800,
      quantityStatus: 'pi_new',
      priceStatus: 'display_only',
      deliveryStatus: 'display_only',
      matchStatus: 'no_match',
      finalStatus: 'pi_new',
      exceptionTags: [],
      matchMethod: 'none',
      isResolved: false,
      shipmentBreakdown: [
        {
          containerNo: 'TEMU7257418',
          quantity: 1200,
          warehouseArrivalStatus: 'arrived',
          expectedArrivalDate: '2026-03-30',
        },
      ],
      shippedQtyTotal: 1200,
    }
    assert.equal(pendingShipmentBatches(row).length, 0)
    assert.equal(coveredShippedQtyOf(row), 1200)
  })
})

describe('sea freight import matching', () => {
  it('only confirms exact barcode PI lines', () => {
    const piLines: PILine[] = [
      piLine('a', 'pi067', '25XL067', 3576, EAN_977),
      piLine('b', 'pi010', '26XL010', 1056, EAN_953),
    ]
    const result = matchSeaLineToPiLines(EAN_977, '560977', piLines, EMPTY_SKU_ALIAS_INDEX)
    assert.equal(result.confirmedPiLines.length, 1)
    assert.equal(result.confirmedPiLines[0].id, 'a')
    assert.equal(result.matchConfidence, 'exact_barcode')
    assert.equal(result.candidatePiLines.length, 0)
  })

  it('suffix-only match stays candidate, not confirmed', () => {
    const piLines: PILine[] = [piLine('c', 'pi107', '25XL107', 24, '', '906097')]
    const result = matchSeaLineToPiLines(EAN_977, '560977', piLines, EMPTY_SKU_ALIAS_INDEX)
    assert.equal(result.confirmedPiLines.length, 0)
    assert.ok(result.candidatePiLines.length > 0 || result.matchConfidence !== 'exact_barcode')
  })
})

describe('ship short formula — 8053630050169', () => {
  function shipRow(
    breakdown: StatusSummaryRow['shipmentBreakdown'],
    piTotalQty = 8000,
    requiredQty?: number,
  ): StatusSummaryRow {
    return {
      id: 'ship-short',
      piLineIds: ['l1'],
      sku: '',
      productCode: '8053630050169',
      productName: 'P',
      supplierProductNo: '',
      piTotalQty,
      requiredQty,
      qtyDiff: piTotalQty,
      quantityStatus: 'pi_new',
      priceStatus: 'display_only',
      deliveryStatus: 'display_only',
      matchStatus: 'no_match',
      finalStatus: 'pi_new',
      exceptionTags: [],
      matchMethod: 'none',
      isResolved: false,
      shipmentBreakdown: breakdown,
      shippedQtyTotal: breakdown?.reduce((sum, b) => sum + b.quantity, 0),
    }
  }

  it('case A: pi 8000, pending 3000 → ship short 5000 (方案 B)', () => {
    const row = shipRow([{ containerNo: 'C1', quantity: 3000, warehouseArrivalStatus: 'pending' }])
    assert.equal(shipmentTargetQty(row), 8000)
    assert.equal(activeShippedQtyOf(row), 3000)
    assert.equal(coveredShippedQtyOf(row), 3000)
    assert.equal(shipShortQty(row), 5000)
    assert.equal(visibleShipmentShortQty(row), 5000)
    assert.equal(isVisibleShipmentShort(row), true)
    assert.equal(isShipShort(row), true)
  })

  it('case B: arrived only 3000 of 8000 → ship short 5000（已到仓计入覆盖）', () => {
    const row = shipRow([{ containerNo: 'C1', quantity: 3000, warehouseArrivalStatus: 'arrived' }])
    assert.equal(arrivedShippedQtyOf(row), 3000)
    assert.equal(activeShippedQtyOf(row), 0)
    assert.equal(shipShortQty(row), 5000)
    assert.equal(visibleShipmentShortQty(row), 5000)
    assert.equal(pendingShipmentBatches(row).length, 0)
  })

  it('case C: pi 8000 fully covered by pending 8000 → no ship short', () => {
    const row = shipRow([{ containerNo: 'C1', quantity: 8000, warehouseArrivalStatus: 'pending' }])
    assert.equal(shipShortQty(row), 0)
    assert.equal(visibleShipmentShortQty(row), 0)
    assert.equal(isVisibleShipmentShort(row), false)
    assert.equal(isShipShort(row), false)
  })

  it('case D: arrived 2000 + pending 3000 → ship short 3000（方案 B）', () => {
    const row = shipRow([
      { containerNo: 'C1', quantity: 2000, warehouseArrivalStatus: 'arrived' },
      { containerNo: 'C2', quantity: 3000, warehouseArrivalStatus: 'pending' },
    ])
    assert.equal(activeShippedQtyOf(row), 3000)
    assert.equal(coveredShippedQtyOf(row), 5000)
    assert.equal(shipShortQty(row), 3000)
    assert.equal(visibleShipmentShortQty(row), 3000)
  })

  it('real page row 8053630050169: arrived 2000 + pending 3000 → ship short 3000', () => {
    const row: StatusSummaryRow = {
      id: 'real-50169',
      piLineIds: ['l1'],
      sku: '8053630050169',
      productCode: '8053630050169',
      productName: 'P',
      supplierProductNo: '',
      piTotalQty: 8000,
      requiredQty: 0,
      qtyDiff: 8000,
      quantityStatus: 'pi_new',
      priceStatus: 'display_only',
      deliveryStatus: 'display_only',
      matchStatus: 'no_match',
      finalStatus: 'pi_new',
      exceptionTags: [],
      matchMethod: 'none',
      isResolved: false,
      shipmentBreakdown: [
        {
          containerNo: 'OLD_ARRIVED',
          quantity: 2000,
          warehouseArrivalStatus: 'arrived',
        },
        {
          containerNo: 'TEMU6923443',
          quantity: 3000,
          warehouseArrivalStatus: 'pending',
        },
      ],
    }
    assert.equal(activeShippedQtyOf(row), 3000)
    assert.equal(arrivedShippedQtyOf(row), 2000)
    assert.equal(coveredShippedQtyOf(row), 5000)
    assert.equal(shipShortQty(row), 3000)
    assert.equal(visibleShipmentShortQty(row), 3000)
    assert.equal(isShipShort(row), true)
  })
})

describe('alias barcode conflicts', () => {
  it('warns when one alias group contains multiple EANs', () => {
    const conflicts = detectAliasBarcodeConflicts([
      {
        id: '1',
        oldSku: EAN_977,
        oldProductCode: EAN_977,
        newSku: EAN_953,
        newProductCode: EAN_953,
        createdAt: '',
        updatedAt: '',
      },
    ])
    assert.equal(conflicts.length, 1)
    assert.ok(conflicts[0].eans.includes(EAN_977))
    assert.ok(conflicts[0].eans.includes(EAN_953))
  })

  it('detects global alias graph linking different EANs', () => {
    const warnings = detectGlobalAliasEanConflicts([
      {
        id: '1',
        oldSku: EAN_977,
        oldProductCode: EAN_977,
        newSku: '906097',
        newProductCode: '906097',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: '2',
        oldSku: '906097',
        oldProductCode: '906097',
        newSku: EAN_953,
        newProductCode: EAN_953,
        createdAt: '',
        updatedAt: '',
      },
    ])
    assert.ok(warnings.some((w) => w.includes(EAN_977) && w.includes(EAN_953)))
  })
})
