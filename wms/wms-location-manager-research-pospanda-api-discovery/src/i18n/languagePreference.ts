import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  type LanguageCode,
} from "./types.js";
import { isLanguageCode } from "./translate.js";

export function resolveDefaultLanguage(systemLocale: string): LanguageCode {
  const normalized = systemLocale.trim().toLowerCase().replace(/_/g, "-");
  if (normalized === "it" || normalized.startsWith("it-")) {
    return "it-IT";
  }
  return DEFAULT_LANGUAGE;
}

export function readStoredLanguage(): LanguageCode | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isLanguageCode(raw)) return raw;
  } catch {
    // ignore quota / privacy mode
  }
  return null;
}

export function writeStoredLanguage(language: LanguageCode): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // ignore
  }
}

export function getSystemLocale(): string {
  if (typeof window !== "undefined") {
    const bridge = (
      window as Window & { wmsLocale?: { getSystemLocale?: () => string } }
    ).wmsLocale;
    if (bridge?.getSystemLocale) {
      try {
        return bridge.getSystemLocale();
      } catch {
        // fall through
      }
    }
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language;
    }
  }
  return "zh-CN";
}

/** Resolve language for first paint / provider init. */
export function resolveInitialLanguage(): LanguageCode {
  return readStoredLanguage() ?? resolveDefaultLanguage(getSystemLocale());
}
