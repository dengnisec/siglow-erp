/**
 * Analysis calendar helpers. Storage remains ISO UTC strings (project rule).
 * Bucket labels use Europe/Rome (or policy timezone) for day/week/month grouping.
 */

export function toZonedDateKey(isoUtc: string, timeZone: string): string {
  try {
    const d = new Date(isoUtc);
    if (Number.isNaN(d.getTime())) return isoUtc.slice(0, 10);
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    // en-CA → YYYY-MM-DD
    return fmt.format(d);
  } catch {
    return isoUtc.slice(0, 10);
  }
}

export function periodBounds(
  periodEndIso: string,
  analysisPeriodDays: number,
): { periodStart: string; periodEnd: string; periodDays: number } {
  const end = new Date(periodEndIso);
  const start = new Date(end.getTime() - analysisPeriodDays * 86_400_000);
  return {
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
    periodDays: analysisPeriodDays,
  };
}

export function daysBetween(fromIso: string | null, toIso: string): number | null {
  if (!fromIso) return null;
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

export function meanStdCv(values: number[]): {
  mean: number | null;
  stddev: number | null;
  cv: number | null;
} {
  if (values.length === 0) return { mean: null, stddev: null, cv: null };
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (values.length === 1) return { mean, stddev: 0, cv: mean === 0 ? null : 0 };
  const variance =
    values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (values.length - 1);
  const stddev = Math.sqrt(variance);
  if (mean === 0) return { mean, stddev, cv: null };
  return { mean, stddev, cv: stddev / mean };
}
