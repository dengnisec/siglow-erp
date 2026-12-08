import type { LanguageCode } from "../i18n/types.js";

export function formatOrderDocumentDate(value: unknown, language: LanguageCode): string {
  if (value == null || value === "") return "";
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat(language === "it-IT" ? "it-IT" : "zh-CN", {
    dateStyle: "short",
  }).format(d);
}

/** Primary list title: customer · document date, falling back to orderNo when fields are missing. */
export function formatOrderListTitle(
  customerName: string | null | undefined,
  documentDate: string | null | undefined,
  orderNo: string,
  language: LanguageCode,
): string {
  const customer = customerName?.trim() ?? "";
  const date = formatOrderDocumentDate(documentDate, language);
  if (customer && date) return `${customer} · ${date}`;
  if (customer) return `${customer} · ${orderNo}`;
  if (date) return `${date} · ${orderNo}`;
  return orderNo;
}
