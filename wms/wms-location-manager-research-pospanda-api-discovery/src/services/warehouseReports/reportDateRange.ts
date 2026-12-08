import { toZonedDateKey } from "../abc/abcTime.js";
import type { DatePreset } from "./reportTypes.js";
import { REPORT_LIMITS } from "./reportPermissions.js";

export function resolveDateRange(input: {
  datePreset?: DatePreset;
  dateFrom?: string | null;
  dateTo?: string | null;
  timezone?: string;
  now?: Date;
}): { fromIso: string; toIso: string; preset: DatePreset; timezone: string; label: string } {
  const tz = input.timezone ?? REPORT_LIMITS.DEFAULT_TIMEZONE;
  const now = input.now ?? new Date();
  const preset = input.datePreset ?? (input.dateFrom || input.dateTo ? "custom" : "last_30_days");

  if (preset === "custom") {
    const fromIso = input.dateFrom ?? new Date(now.getTime() - 30 * 86400000).toISOString();
    const toIso = input.dateTo ?? now.toISOString();
    return { fromIso, toIso, preset, timezone: tz, label: "custom" };
  }

  const todayKey = toZonedDateKey(now.toISOString(), tz);
  const startOfZonedDayUtc = (dateKey: string): Date => {
    // Approximate: treat Rome day key as UTC midnight for range bounds (documented).
    return new Date(`${dateKey}T00:00:00.000Z`);
  };
  const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

  const todayStart = startOfZonedDayUtc(todayKey);
  let from = todayStart;
  let to = addDays(todayStart, 1);

  switch (preset) {
    case "today":
      break;
    case "yesterday":
      from = addDays(todayStart, -1);
      to = todayStart;
      break;
    case "last_7_days":
      from = addDays(todayStart, -6);
      break;
    case "last_30_days":
      from = addDays(todayStart, -29);
      break;
    case "last_90_days":
      from = addDays(todayStart, -89);
      break;
    case "current_month": {
      const [y, m] = todayKey.split("-").map(Number) as [number, number];
      from = new Date(Date.UTC(y, m - 1, 1));
      break;
    }
    case "previous_month": {
      const [y, m] = todayKey.split("-").map(Number) as [number, number];
      from = new Date(Date.UTC(y, m - 2, 1));
      to = new Date(Date.UTC(y, m - 1, 1));
      break;
    }
    case "current_year": {
      const y = Number(todayKey.slice(0, 4));
      from = new Date(Date.UTC(y, 0, 1));
      break;
    }
    default:
      from = addDays(todayStart, -29);
  }

  return {
    fromIso: from.toISOString(),
    toIso: to.toISOString(),
    preset,
    timezone: tz,
    label: `${preset}:${toZonedDateKey(from.toISOString(), tz)}..${toZonedDateKey(to.toISOString(), tz)}`,
  };
}
