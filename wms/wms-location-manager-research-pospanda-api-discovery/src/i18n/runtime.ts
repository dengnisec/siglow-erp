import { DEFAULT_LANGUAGE, type LanguageCode, type TranslateParams } from "./types.js";
import { translate, type TranslationKey } from "./translate.js";

let runtimeLanguage: LanguageCode = DEFAULT_LANGUAGE;

export function getRuntimeLanguage(): LanguageCode {
  return runtimeLanguage;
}

export function setRuntimeLanguage(language: LanguageCode): void {
  runtimeLanguage = language;
}

/** Convenience translator bound to the current runtime language. */
export function t(
  key: TranslationKey | string,
  params?: TranslateParams,
): string {
  return translate(runtimeLanguage, key, params);
}
