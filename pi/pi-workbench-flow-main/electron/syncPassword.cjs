const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto')
const { promisify } = require('node:util')

const deriveKey = promisify(scrypt)
const DEFAULTS = { N: 16384, r: 8, p: 1, keyLength: 32 }
const LIMITS = { N: 16384, r: 8, p: 4, keyLength: 64 }

class PasswordValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PasswordValidationError'
  }
}

function requirePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new PasswordValidationError('Password must not be empty')
  }
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new PasswordValidationError('Malformed password hash')
  }
  const decoded = Buffer.from(value, 'base64')
  if (decoded.toString('base64') !== value) {
    throw new PasswordValidationError('Malformed password hash')
  }
  return decoded
}

function requireParameters(value) {
  const parameters = ['N', 'r', 'p', 'keyLength']
  if (!value || parameters.some((name) => !Number.isSafeInteger(value[name]) || value[name] <= 0)) {
    throw new PasswordValidationError('Malformed password hash parameters')
  }
  if ((value.N & (value.N - 1)) !== 0) {
    throw new PasswordValidationError('Malformed password hash parameters: N must be a power of two')
  }
  if (parameters.some((name) => value[name] > LIMITS[name])) {
    throw new PasswordValidationError('Malformed password hash parameters: limit exceeded')
  }
}

async function derivePassword(password, salt, parameters) {
  try {
    return await deriveKey(password, salt, parameters.keyLength, parameters)
  } catch {
    throw new PasswordValidationError('Invalid password hash parameters')
  }
}

async function hashPassword(password, options = {}) {
  requirePassword(password)
  const parameters = {
    N: options.N ?? DEFAULTS.N,
    r: options.r ?? DEFAULTS.r,
    p: options.p ?? DEFAULTS.p,
    keyLength: options.keyLength ?? DEFAULTS.keyLength,
  }
  requireParameters(parameters)
  const salt = randomBytes(16)
  const hash = await derivePassword(password, salt, parameters)
  return {
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
    ...parameters,
  }
}

async function verifyPassword(password, stored) {
  requirePassword(password)
  requireParameters(stored)
  const salt = decodeBase64(stored.salt)
  const expected = decodeBase64(stored.hash)
  if (salt.length !== 16 || expected.length !== stored.keyLength) {
    throw new PasswordValidationError('Malformed password hash')
  }
  const actual = await derivePassword(password, salt, {
    N: stored.N,
    r: stored.r,
    p: stored.p,
    keyLength: stored.keyLength,
  })
  return timingSafeEqual(actual, expected)
}

module.exports = { hashPassword, verifyPassword, PasswordValidationError }
