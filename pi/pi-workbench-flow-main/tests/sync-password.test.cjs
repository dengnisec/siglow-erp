const test = require('node:test')
const assert = require('node:assert/strict')

const { hashPassword, verifyPassword } = require('../electron/syncPassword.cjs')

test('hashPassword creates a verifiable password record', async () => {
  const stored = await hashPassword('correct horse battery staple')

  assert.equal(Buffer.from(stored.salt, 'base64').length, 16)
  assert.equal(Buffer.from(stored.hash, 'base64').length, stored.keyLength)
  assert.deepEqual(Object.keys(stored).sort(), ['N', 'hash', 'keyLength', 'p', 'r', 'salt'])
  assert.equal(await verifyPassword('correct horse battery staple', stored), true)
})

test('verifyPassword rejects an incorrect password', async () => {
  const stored = await hashPassword('right password')

  assert.equal(await verifyPassword('wrong password', stored), false)
})

test('password functions reject an empty password', async () => {
  await assert.rejects(hashPassword(''), /password.*empty/i)
  await assert.rejects(verifyPassword('', {
    salt: Buffer.alloc(16).toString('base64'),
    hash: Buffer.alloc(32).toString('base64'),
    N: 16384,
    r: 8,
    p: 1,
    keyLength: 32,
  }), /password.*empty/i)
})

test('verifyPassword rejects invalid base64 in a stored hash', async () => {
  await assert.rejects(verifyPassword('password', {
    salt: 'not-base64',
    hash: Buffer.alloc(32).toString('base64'),
    N: 16384,
    r: 8,
    p: 1,
    keyLength: 32,
  }), /malformed.*hash/i)
})

test('verifyPassword rejects decoded salt and hash with incorrect lengths', async () => {
  await assert.rejects(verifyPassword('password', {
    salt: Buffer.alloc(15).toString('base64'),
    hash: Buffer.alloc(31).toString('base64'),
    N: 16384,
    r: 8,
    p: 1,
    keyLength: 32,
  }), /malformed.*hash/i)
})

test('hashPassword returns only supported scrypt fields', async () => {
  const stored = await hashPassword('password', { salt: 'overridden', extra: 1 })

  assert.equal(Buffer.from(stored.salt, 'base64').length, 16)
  assert.deepEqual(Object.keys(stored).sort(), ['N', 'hash', 'keyLength', 'p', 'r', 'salt'])
})

test('verifyPassword rejects a non-power-of-two N with PasswordValidationError', async () => {
  await assert.rejects(verifyPassword('password', {
    salt: Buffer.alloc(16).toString('base64'),
    hash: Buffer.alloc(32).toString('base64'),
    N: 3,
    r: 8,
    p: 1,
    keyLength: 32,
  }), { name: 'PasswordValidationError' })
})

test('verifyPassword rejects excessive scrypt parameters with PasswordValidationError', async () => {
  const base = {
    salt: Buffer.alloc(16).toString('base64'),
    hash: Buffer.alloc(32).toString('base64'),
    N: 16384,
    r: 8,
    p: 1,
    keyLength: 32,
  }

  for (const parameters of [
    { N: 2 ** 30 },
    { r: Number.MAX_SAFE_INTEGER },
    { p: Number.MAX_SAFE_INTEGER },
    { keyLength: Number.MAX_SAFE_INTEGER },
  ]) {
    await assert.rejects(verifyPassword('password', { ...base, ...parameters }), { name: 'PasswordValidationError' })
  }
})

test('hashPassword accepts valid explicit scrypt parameters', async () => {
  const stored = await hashPassword('password', { N: 8192, r: 8, p: 1, keyLength: 48 })

  assert.equal(stored.N, 8192)
  assert.equal(stored.keyLength, 48)
  assert.equal(await verifyPassword('password', stored), true)
})
