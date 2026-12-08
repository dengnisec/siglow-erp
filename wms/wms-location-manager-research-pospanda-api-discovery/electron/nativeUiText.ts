/**
 * Main-process UI strings via shared i18n catalogs (runtime language).
 */
import { t } from "../src/i18n/runtime.js";
import type { TranslationKey } from "../src/i18n/translate.js";

export function nativeT(
  key: TranslationKey | string,
  params?: Record<string, string | number | null | undefined>,
): string {
  return t(key, params);
}

export function filterCsv(): { name: string; extensions: string[] } {
  return { name: nativeT("electron.filters.csv"), extensions: ["csv"] };
}

export function filterPdf(): { name: string; extensions: string[] } {
  return { name: nativeT("electron.filters.pdf"), extensions: ["pdf"] };
}

export function filterExcel(): { name: string; extensions: string[] } {
  return { name: nativeT("electron.filters.excel"), extensions: ["xlsx"] };
}

export function filterExcelCsv(): { name: string; extensions: string[] } {
  return {
    name: nativeT("electron.filters.excelCsv"),
    extensions: ["xlsx", "csv"],
  };
}

export function filterExcelWorkbook(): { name: string; extensions: string[] } {
  return {
    name: nativeT("electron.filters.excelWorkbook"),
    extensions: ["xlsx"],
  };
}

export function filterImages(): { name: string; extensions: string[] } {
  return {
    name: nativeT("electron.filters.images"),
    extensions: ["png", "jpg", "jpeg", "webp"],
  };
}

export function filterWmsBackup(): { name: string; extensions: string[] } {
  return {
    name: nativeT("electron.filters.wmsBackup"),
    extensions: ["zip"],
  };
}
