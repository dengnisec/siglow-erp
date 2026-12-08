/**
 * Fixed-scale quantity math — no float round-trip / no Math.round.
 * Example: 12.35 → { minor: 1235, scale: 2 }
 */

export interface QuantityValue {
  minor: number;
  scale: number;
}

export function normalizeQuantity(q: QuantityValue): QuantityValue {
  let { minor, scale } = q;
  if (!Number.isInteger(minor) || !Number.isInteger(scale) || scale < 0) {
    throw new Error("invalid quantity");
  }
  while (scale > 0 && minor % 10 === 0) {
    minor = Math.trunc(minor / 10);
    scale -= 1;
  }
  return { minor, scale };
}

export function alignQuantity(q: QuantityValue, targetScale: number): QuantityValue {
  if (targetScale === q.scale) return q;
  if (targetScale > q.scale) {
    return {
      minor: q.minor * 10 ** (targetScale - q.scale),
      scale: targetScale,
    };
  }
  const div = 10 ** (q.scale - targetScale);
  if (q.minor % div !== 0) {
    throw new Error(`cannot align scale ${q.scale} → ${targetScale} without truncation`);
  }
  return { minor: Math.trunc(q.minor / div), scale: targetScale };
}

export function addQuantity(a: QuantityValue, b: QuantityValue): QuantityValue {
  const scale = Math.max(a.scale, b.scale);
  return {
    minor: alignQuantity(a, scale).minor + alignQuantity(b, scale).minor,
    scale,
  };
}

export function subtractQuantity(a: QuantityValue, b: QuantityValue): QuantityValue {
  const scale = Math.max(a.scale, b.scale);
  return {
    minor: alignQuantity(a, scale).minor - alignQuantity(b, scale).minor,
    scale,
  };
}

export function compareQuantity(a: QuantityValue, b: QuantityValue): number {
  const scale = Math.max(a.scale, b.scale);
  return alignQuantity(a, scale).minor - alignQuantity(b, scale).minor;
}

/** Stable checksum / JSON form: always `.` and full scale digits. */
export function toCanonical(q: QuantityValue): string {
  const n = normalizeQuantity(q);
  if (n.scale === 0) return String(n.minor);
  const factor = 10 ** n.scale;
  const sign = n.minor < 0 ? "-" : "";
  const absMinor = Math.abs(n.minor);
  const whole = Math.trunc(absMinor / factor);
  const frac = String(absMinor % factor).padStart(n.scale, "0");
  return `${sign}${whole}.${frac}`;
}
