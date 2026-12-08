import { getByDotPath, type DotPath } from "./pathKeys.js";
import { LOCALE_CATALOGS, type LocaleCatalog } from "./locales/index.js";
import {
  DEFAULT_LANGUAGE,
  type LanguageCode,
  type TranslateParams,
} from "./types.js";

export type TranslationKey = DotPath<LocaleCatalog>;

function interpolate(template: string, params?: TranslateParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = params[name];
    if (value === null || value === undefined) return "";
    return String(value);
  });
}

export function isLanguageCode(value: unknown): value is LanguageCode {
  return value === "zh-CN" || value === "it-IT";
}

/**
 * Pure translator — usable from React, Node tests, and Electron main.
 * Missing keys: warn in development, return the key (never throw).
 */
export function translate(
  language: LanguageCode,
  key: TranslationKey | string,
  params?: TranslateParams,
): string {
  const catalog = LOCALE_CATALOGS[language] ?? LOCALE_CATALOGS[DEFAULT_LANGUAGE];
  let text = getByDotPath(catalog, key);
  if (text === undefined && language !== DEFAULT_LANGUAGE) {
    text = getByDotPath(LOCALE_CATALOGS[DEFAULT_LANGUAGE], key);
  }
  if (text === undefined) {
    if (typeof process !== "undefined" && process.env?.NODE_ENV !== "production") {
      console.warn(`[i18n] missing translation: ${key} (${language})`);
    }
    return key;
  }
  return interpolate(text, params);
}
