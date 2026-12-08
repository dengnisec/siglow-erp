const omitted = Symbol('omitted')

function normalize(value: unknown): unknown | typeof omitted {
  if (typeof value === 'string' && value.startsWith('blob:')) return omitted
  if (value instanceof ArrayBuffer) {
    return { $binary: 'ArrayBuffer', bytes: Array.from(new Uint8Array(value)) }
  }
  if (ArrayBuffer.isView(value)) {
    return {
      $binary: value.constructor.name,
      bytes: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)),
    }
  }
  if (Array.isArray(value)) {
    return value.map(normalize).filter((item) => item !== omitted)
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const child = normalize((value as Record<string, unknown>)[key])
      if (child !== omitted) result[key] = child
    }
    return result
  }
  return value
}

export function normalizeForHash(value: unknown): unknown {
  const result = normalize(value)
  return result === omitted ? null : result
}

export async function stableHash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(normalizeForHash(value)))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
