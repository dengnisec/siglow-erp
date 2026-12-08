/** Supported UI languages. Add new codes here when extending locales. */
export const LANGUAGE_CODES = ["zh-CN", "it-IT"] as const;

export type LanguageCode = (typeof LANGUAGE_CODES)[number];

export const DEFAULT_LANGUAGE: LanguageCode = "zh-CN";

export const LANGUAGE_STORAGE_KEY = "wms.language";

export type TranslateParams = Record<
  string,
  string | number | boolean | null | undefined
>;
