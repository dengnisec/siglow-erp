/** Stage 8 label print constants. */

export const MIN_LABEL_WIDTH_MM = 20;
export const MAX_LABEL_WIDTH_MM = 210;
export const MIN_LABEL_HEIGHT_MM = 15;
export const MAX_LABEL_HEIGHT_MM = 297;

export const MAX_LABELS_PER_JOB = 10_000;
export const MAX_LOCATION_IDS_PER_REQUEST = 10_000;
export const MAX_PRODUCT_IDS_PER_REQUEST = 10_000;

export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;
export const A5_WIDTH_MM = 148;
export const A5_HEIGHT_MM = 210;

export type SheetPaperId = "A4" | "A5";

export const SHEET_PAPER_SIZES_MM: Record<
  SheetPaperId,
  { widthMm: number; heightMm: number; label: string }
> = {
  A4: { widthMm: A4_WIDTH_MM, heightMm: A4_HEIGHT_MM, label: "A4 (210×297) mm" },
  A5: { widthMm: A5_WIDTH_MM, heightMm: A5_HEIGHT_MM, label: "A5 (148×210) mm" },
};

export const BUILTIN_LABEL_SIZES_MM = [
  { id: "100x50", widthMm: 100, heightMm: 50, label: "100 × 50 mm" },
  { id: "100x70", widthMm: 100, heightMm: 70, label: "100 × 70 mm" },
  { id: "100x150", widthMm: 100, heightMm: 150, label: "100 × 150 mm" },
  { id: "80x40", widthMm: 80, heightMm: 40, label: "80 × 40 mm" },
  { id: "70x40", widthMm: 70, heightMm: 40, label: "70 × 40 mm" },
  { id: "60x40", widthMm: 60, heightMm: 40, label: "60 × 40 mm" },
  { id: "50x30", widthMm: 50, heightMm: 30, label: "50 × 30 mm" },
] as const;

export const LABEL_TEMPLATE_IDS = {
  LOCATION_STANDARD_V1: "LOCATION_STANDARD_V1",
  PRODUCT_LOCATION_STANDARD_V1: "PRODUCT_LOCATION_STANDARD_V1",
} as const;

export type LabelTemplateId =
  (typeof LABEL_TEMPLATE_IDS)[keyof typeof LABEL_TEMPLATE_IDS];

/** 1 inch = 25.4 mm; PDF point = 1/72 inch */
export function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

export function ptToMm(pt: number): number {
  return (pt * 25.4) / 72;
}
