import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPIWorkbenchERPRecords, syncPIWorkbenchToERP } from '../src/services/erpWorkbenchSync.ts'

const emptyMappings = {
  productIds: { demand1: 11, line1: 11, seaLine1: 11 },
  supplierIds: { pi1: 21, product1: 21, demand1: 21 },
  purchaseOrderLineIds: { line1: 31 },
  inboundShipmentIds: { sea1: 41 },
  inboundShipmentLineIds: { seaLine1: 51 },
  erpProductIds: { product1: 11 },
  productCodeKinds: { product1: 'legacy_ean', demand1: 'legacy_ean', line1: 'legacy_ean' },
}

test('builds PI records using explicit ERP IDs and stable source relationships', () => {
  const records = buildPIWorkbenchERPRecords({
    products: [{ id: 'product1', sku: 'SKU', productCode: 'P', supplierProductNo: 'S', productName: 'Name' }],
    demands: [{ id: 'demand1', demandNo: 'D-1', sku: 'OLD', productCode: 'P', supplierProductNo: 'S', productName: 'Name', requiredQty: 4, currency: 'EUR', priceTolerancePercent: 2, status: 'open' }],
    piHeaders: [{ id: 'pi1', piNo: 'PI-1', supplierName: 'Supplier', piDate: '2026-01-01', currency: 'EUR', sourceType: 'excel', fileName: 'pi.xlsx', importedAt: '2026-01-01' }],
    piLines: [{ id: 'line1', piId: 'pi1', rowNo: 1, sku: 'OLD', productCode: 'P', supplierProductNo: 'S', productName: 'Name', quantity: 4, unitPrice: 1, totalAmount: 4, currency: 'EUR', recognitionStatus: 'ok' }],
    seaShipments: [{ id: 'sea1', invoiceNo: 'INV-1', containerNo: 'C-1', shipmentDate: '2026-01-02', fileName: 'sea.xlsx', importedAt: '2026-01-02' }],
    seaLines: [{ id: 'seaLine1', shipmentId: 'sea1', rowNo: 1, barcode: '8050000000209', artNo: 'OLD', productName: 'Name', quantity: 4, matchedPiLineIds: ['line1'], matchedPiIds: ['pi1'] }],
    mappings: emptyMappings,
  })
  assert.deepEqual(records.map((record) => record.entity), ['product', 'demand', 'pi', 'pi_line', 'sea_shipment', 'sea_line'])
  assert.equal(records[3]?.parentId, 'pi1')
  assert.equal(records[3]?.erpProductId, 11)
  assert.equal(records[3]?.erpPurchaseOrderLineId, 31)
  assert.deepEqual(records[3]?.externalIdentifiers, [
    { kind: 'legacy_sku', value: 'OLD' },
    { kind: 'legacy_ean', value: 'P' },
    { kind: 'supplier_sku', value: 'S' },
  ])
  assert.equal(records[5]?.erpInboundShipmentLineId, 51)
  assert.deepEqual(records[5]?.matchedPiLineIds, ['line1'])
})

test('refuses records without an explicit ERP product mapping', () => {
  assert.throws(() => buildPIWorkbenchERPRecords({
    products: [],
    demands: [{ id: 'unmapped', demandNo: 'D', sku: 'SKU', productCode: 'P', supplierProductNo: '', productName: 'Name', requiredQty: 1, currency: 'EUR', priceTolerancePercent: 0, status: 'open' }],
    piHeaders: [], piLines: [], seaShipments: [], seaLines: [],
    mappings: { ...emptyMappings, productIds: {}, erpProductIds: {}, productCodeKinds: { unmapped: 'legacy_ean' } },
  }), /Missing explicit ERP product ID mapping/)
})

test('requires a supplier mapping when source supplier SKU is present', () => {
  assert.throws(() => buildPIWorkbenchERPRecords({
    products: [],
    demands: [{ id: 'demand1', demandNo: 'D', sku: 'SKU', productCode: 'EAN', supplierProductNo: 'SUP-1', productName: 'Name', requiredQty: 1, currency: 'EUR', priceTolerancePercent: 0, status: 'open' }],
    piHeaders: [], piLines: [], seaShipments: [], seaLines: [],
    mappings: { ...emptyMappings, supplierIds: {} },
  }), /Missing explicit ERP supplier ID mapping/)
})

test('requires explicit productCode classification instead of assuming it is an EAN', () => {
  assert.throws(() => buildPIWorkbenchERPRecords({
    products: [{ id: 'product1', sku: 'SKU', productCode: 'CODE', supplierProductNo: '', productName: 'Name' }],
    demands: [], piHeaders: [], piLines: [], seaShipments: [], seaLines: [],
    mappings: { ...emptyMappings, productCodeKinds: {} },
  }), /Missing explicit legacy_sku or legacy_ean classification/)
})

test('posts through authenticated ERP API and returns the ERP receipt', async () => {
  let requestUrl = ''
  let requestInit: RequestInit | undefined
  const result = await syncPIWorkbenchToERP({
    apiBaseUrl: 'https://erp.example.test/', token: 'test-token', records: [],
    fetcher: async (input, init) => {
      requestUrl = String(input)
      requestInit = init
      return new Response(JSON.stringify({ results: [] }), { status: 200 })
    },
  })
  assert.equal(requestUrl, 'https://erp.example.test/api/v1/integrations/pi/workbench-sync/')
  assert.equal(new Headers(requestInit?.headers).get('authorization'), 'Token test-token')
  assert.deepEqual(result.results, [])
})
