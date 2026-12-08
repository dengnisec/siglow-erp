import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeForHash, stableHash } from '../src/sync/stableHash.ts'

test('stableHash ignores object property order recursively', async () => {
  const left = { z: 1, nested: { b: 2, a: 3 }, list: [{ y: 4, x: 5 }] }
  const right = { list: [{ x: 5, y: 4 }], nested: { a: 3, b: 2 }, z: 1 }

  assert.equal(await stableHash(left), await stableHash(right))
})

test('normalization excludes transient blob URLs without dropping ordinary fields', () => {
  assert.deepEqual(normalizeForHash({
    id: 'sku-1',
    preview: 'blob:https://example.test/temporary',
    name: 'Widget',
    details: { price: 12, label: 'kept' },
  }), {
    details: { label: 'kept', price: 12 },
    id: 'sku-1',
    name: 'Widget',
  })
})

test('stableHash keeps persisted product image data URLs', async () => {
  assert.notEqual(
    await stableHash({ id: 'sku-1', productImage: 'data:image/png;base64,AAAA' }),
    await stableHash({ id: 'sku-1', productImage: 'data:image/png;base64,BBBB' }),
  )
})

test('stableHash keeps persisted typed arrays and array buffers', async () => {
  assert.notEqual(
    await stableHash({ binary: new Uint8Array([1, 2, 3]) }),
    await stableHash({ binary: new Uint8Array([1, 2, 4]) }),
  )
  assert.notEqual(
    await stableHash(new Uint8Array([5, 6]).buffer),
    await stableHash(new Uint8Array([5, 7]).buffer),
  )
})

test('stableHash ignores blob URLs regardless of their field name', async () => {
  assert.equal(
    await stableHash({ id: 'sku-1', arbitrary: 'blob:https://example.test/one' }),
    await stableHash({ id: 'sku-1' }),
  )
})

test('stableHash preserves ordinary persisted data', async () => {
  assert.notEqual(
    await stableHash({ id: 'sku-1', price: 10, note: 'first' }),
    await stableHash({ id: 'sku-1', price: 11, note: 'first' }),
  )
})
