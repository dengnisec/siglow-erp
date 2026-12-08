/**
 * Main-process UI language runtime (synced from Renderer via IPC).
 * Do not read Renderer localStorage from Main.
 */
import { app } from "electron";
import {
  getRuntimeLanguage,
  setRuntimeLanguage,
} from "../src/i18n/runtime.js";
import { resolveDefaultLanguage } from "../src/i18n/languagePreference.js";
import { isLanguageCode } from "../src/i18n/translate.js";
import type { LanguageCode } from "../src/i18n/types.js";

/** Seed Main language from OS locale before Renderer syncs saved preference. */
export function initMainAppLanguageFromSystem(): LanguageCode {
  const language = resolveDefaultLanguage(app.getLocale());
  setRuntimeLanguage(language);
  return language;
}

export function getMainAppLanguage(): LanguageCode {
  return getRuntimeLanguage();
}

/** Apply language from Renderer (or validated IPC payload). */
export function setMainAppLanguage(language: LanguageCode): LanguageCode {
  setRuntimeLanguage(language);
  return language;
}

export function parseAppLanguage(value: unknown): LanguageCode | null {
  return isLanguageCode(value) ? value : null;
}
