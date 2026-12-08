import type { WmsApi } from "../../electron/preload";

declare global {
  interface Window {
    wmsApi?: WmsApi;
    wmsLocale?: {
      getSystemLocale: () => string;
      setAppLanguage?: (language: string) => Promise<unknown>;
    };
  }
}

export {};
