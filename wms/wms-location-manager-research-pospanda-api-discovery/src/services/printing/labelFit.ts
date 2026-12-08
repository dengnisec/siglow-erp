import type { LabelElementId, LabelLayoutOptions } from "./labelTypes.js";

/** Design reference size (figure-2 style product label). */
export const LABEL_REF_WIDTH_MM = 100;
export const LABEL_REF_HEIGHT_MM = 50;

/** Default text sizes in pt at the reference size. */
export const DEFAULT_ELEMENT_FONT_PT: Record<
  Exclude<LabelElementId, "code128" | "qr">,
  number
> = {
  warehouse: 9,
  code: 22,
  meta: 8,
  ref: 11,
  name: 9.5,
  barcodeText: 8.5,
  loc: 12,
  qtyBatch: 8.5,
};

/** Default symbol sizes in mm at the reference size. */
export const DEFAULT_QR_SIZE_MM = 14;
export const DEFAULT_CODE128_HEIGHT_MM = 11;

export type LabelTextElementId = keyof typeof DEFAULT_ELEMENT_FONT_PT;

export function labelSizeFitScale(widthMm: number, heightMm: number): number {
  const sx = widthMm / LABEL_REF_WIDTH_MM;
  const sy = heightMm / LABEL_REF_HEIGHT_MM;
  const fit = Math.min(sx, sy);
  if (!Number.isFinite(fit) || fit <= 0) return 1;
  return Math.min(1.25, Math.max(0.35, fit));
}

export function clampGlobalFontScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(1.5, Math.max(0.75, scale));
}

export function resolveElementFontPt(
  id: LabelTextElementId,
  layout: LabelLayoutOptions,
  widthMm: number,
  heightMm: number,
): number {
  const base =
    layout.fontSizes?.[id] ??
    DEFAULT_ELEMENT_FONT_PT[id] ??
    9;
  const global = clampGlobalFontScale(layout.fontScale);
  const fit = labelSizeFitScale(widthMm, heightMm);
  return Math.round(base * global * fit * 100) / 100;
}

export function resolveQrSizeMm(
  layout: LabelLayoutOptions,
  widthMm: number,
  heightMm: number,
): number {
  const base = layout.qrSizeMm ?? DEFAULT_QR_SIZE_MM;
  const global = clampGlobalFontScale(layout.fontScale);
  const fit = labelSizeFitScale(widthMm, heightMm);
  return Math.round(base * global * fit * 100) / 100;
}

export function resolveCode128HeightMm(
  layout: LabelLayoutOptions,
  widthMm: number,
  heightMm: number,
): number {
  const base = layout.code128HeightMm ?? DEFAULT_CODE128_HEIGHT_MM;
  const global = clampGlobalFontScale(layout.fontScale);
  const fit = labelSizeFitScale(widthMm, heightMm);
  return Math.round(base * global * fit * 100) / 100;
}
