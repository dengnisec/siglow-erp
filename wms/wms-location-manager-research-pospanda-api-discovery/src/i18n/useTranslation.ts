import { useI18n, type TFunction } from "./provider.js";
import type { LanguageCode } from "./types.js";

export function useTranslation(): {
  t: TFunction;
  language: LanguageCode;
  setLanguage: (language: LanguageCode) => void;
} {
  const { t, language, setLanguage } = useI18n();
  return { t, language, setLanguage };
}
