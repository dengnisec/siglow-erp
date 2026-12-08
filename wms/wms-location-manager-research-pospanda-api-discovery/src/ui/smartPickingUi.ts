import { translateCode } from "../i18n/translateCode.js";
import type { TranslateParams } from "../i18n/types.js";

export type TranslateFn = (key: string, params?: TranslateParams) => string;

export function translateStrategyLabel(t: TranslateFn, label: unknown): string {
  const raw = String(label ?? "").trim();
  if (!raw) return "";
  const exactKey = `smartPicking.strategies.${raw}`;
  const exact = t(exactKey);
  if (exact !== exactKey) return exact;
  return raw
    .split("+")
    .map((part) => translateCode(t, "smartPicking.strategyParts", part.trim()))
    .join(" + ");
}

export const SMART_PICKING_ORDER_STATUSES = new Set([
  "ready",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "planning",
]);
