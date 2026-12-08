import type { LanguageCode, TranslateParams } from "./types.js";

type TranslateFn = (key: string, params?: TranslateParams) => string;

/** Translate an API/enum code. Falls back to the raw code if no key exists. */
export function translateCode(
  t: TranslateFn,
  prefix: string,
  code: unknown,
): string {
  const raw = String(code ?? "").trim();
  if (!raw) return "";
  for (const candidate of [raw, raw.toLowerCase()]) {
    const key = `${prefix}.${candidate}`;
    const out = t(key);
    if (out !== key) return out;
  }
  return raw;
}

export function formatDateTime(value: unknown, language: LanguageCode): string {
  if (value == null || value === "") return "";
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat(language === "it-IT" ? "it-IT" : "zh-CN", {
    dateStyle: "short",
    timeStyle: "medium",
  }).format(d);
}
