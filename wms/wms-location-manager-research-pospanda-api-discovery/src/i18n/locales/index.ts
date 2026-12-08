import type { LanguageCode } from "../types.js";
import { itIT } from "./it-IT.js";
import { zhCN, type ZhCNCatalog } from "./zh-CN.js";

export { zhCN, itIT };
export type LocaleCatalog = ZhCNCatalog;

export const LOCALE_CATALOGS: Record<LanguageCode, LocaleCatalog> = {
  "zh-CN": zhCN,
  "it-IT": itIT as unknown as LocaleCatalog,
};
