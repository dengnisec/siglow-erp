/* eslint-disable react-refresh/only-export-components -- I18nProvider + useI18n share one context module */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  resolveInitialLanguage,
  writeStoredLanguage,
} from "./languagePreference.js";
import { setRuntimeLanguage } from "./runtime.js";
import { translate, type TranslationKey } from "./translate.js";
import type { LanguageCode, TranslateParams } from "./types.js";
import { LANGUAGE_CODES } from "./types.js";

export type TFunction = (
  key: TranslationKey | string,
  params?: TranslateParams,
) => string;

interface I18nContextValue {
  language: LanguageCode;
  setLanguage: (language: LanguageCode) => void;
  t: TFunction;
  languages: readonly LanguageCode[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  initialLanguage,
}: {
  children: ReactNode;
  /** Override for tests. */
  initialLanguage?: LanguageCode;
}) {
  const [language, setLanguageState] = useState<LanguageCode>(
    () => initialLanguage ?? resolveInitialLanguage(),
  );

  useEffect(() => {
    setRuntimeLanguage(language);
    const bridge = (
      window as Window & {
        wmsLocale?: { setAppLanguage?: (language: string) => Promise<unknown> };
      }
    ).wmsLocale;
    if (bridge?.setAppLanguage) {
      void bridge.setAppLanguage(language).catch(() => {
        // Browser / test environments without Main IPC.
      });
    }
  }, [language]);

  const setLanguage = useCallback((next: LanguageCode) => {
    setLanguageState(next);
    setRuntimeLanguage(next);
    writeStoredLanguage(next);
  }, []);

  const t = useCallback<TFunction>(
    (key, params) => translate(language, key, params),
    [language],
  );

  const value = useMemo(
    () => ({
      language,
      setLanguage,
      t,
      languages: LANGUAGE_CODES,
    }),
    [language, setLanguage, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
