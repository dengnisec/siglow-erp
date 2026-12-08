const SENSITIVE_KEY =
  /(password|passwd|secret|token|authorization|cookie|signature|clientappkey|signaturekey|smtpPassword)/i;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export function redactString(input: string): string {
  return input
    .replace(UUID_RE, "[REDACTED_DEVICE_OR_UUID]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]+\b/gi, "Bearer [REDACTED]")
    .replace(/("?(?:password|token|secret|signature)"?\s*[:=]\s*")([^"]*)(")/gi, "$1[REDACTED]$3");
}

export function redactValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY.test(key)) return "[REDACTED]";
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v, i) => redactValue(String(i), v));
  if (value && typeof value === "object") return redactJson(value as Record<string, unknown>);
  return value;
}

export function redactJson(input: unknown): unknown {
  if (input == null) return input;
  if (Array.isArray(input)) return input.map((v) => redactJson(v));
  if (typeof input !== "object") {
    return typeof input === "string" ? redactString(input) : input;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    out[k] = redactValue(k, v);
  }
  return out;
}

export function fieldSummary(input: unknown, maxDepth = 3): unknown {
  function walk(v: unknown, depth: number): unknown {
    if (v == null) return v;
    if (Array.isArray(v)) {
      if (v.length === 0) return [];
      return [walk(v[0], depth + 1)];
    }
    if (typeof v !== "object") return typeof v;
    if (depth >= maxDepth) return "{…}";
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
      out[k] = walk(child, depth + 1);
    }
    return out;
  }
  return walk(input, 0);
}
