import type { LabelTemplateId } from "./printConstants.js";

export type LabelKind = "location" | "product_location";

export type PrintPageMode = "single_label" | "a4_sheet";

export type LabelOrientation = "portrait" | "landscape";

export interface LocationLabelData {
  type: "location";
  locationId: number;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
}

export interface ProductLocationLabelData {
  type: "product_location";
  productId: number;
  reference: string;
  barcode: string | null;
  productName: string;
  locationId: number;
  locationCode: string;
  warehouseCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  quantity: number;
  batchNo: string | null;
}

export type LabelData = LocationLabelData | ProductLocationLabelData;

export interface LabelSizeConfig {
  widthMm: number;
  heightMm: number;
  orientation: LabelOrientation;
  marginMm: number;
}

/** Draggable / absolutely positioned label field ids. */
export type LabelElementId =
  | "warehouse"
  | "code"
  | "meta"
  | "ref"
  | "name"
  | "barcodeText"
  | "code128"
  | "qr"
  | "loc"
  | "qtyBatch";

/** Position of an element within the label content box (percent). */
export interface LabelElementPosition {
  /** Left edge, 0–100 */
  x: number;
  /** Top edge, 0–100 */
  y: number;
}

/** User-tunable layout flags for the built-in label HTML templates. */
export interface LabelLayoutOptions {
  showWarehouse: boolean;
  showMeta: boolean;
  showCode128: boolean;
  showQr: boolean;
  showProductName: boolean;
  showBarcodeText: boolean;
  showQtyBatch: boolean;
  /** Global multiplier 0.75–1.5, default 1 */
  fontScale: number;
  /** Product name wrap width in approximate characters (not hard truncate). */
  nameMaxChars: number;
  /**
   * Absolute positions (content-box %). Missing keys use built-in defaults
   * for the current label kind.
   */
  positions: Partial<Record<LabelElementId, LabelElementPosition>>;
  /**
   * Per-element font sizes in pt at the 100×50 mm reference size.
   * Actual print size = pt × fontScale × sizeFit(labelMm).
   */
  fontSizes: Partial<
    Record<
      Exclude<LabelElementId, "code128" | "qr">,
      number
    >
  >;
  /** QR side length in mm at reference size. */
  qrSizeMm: number;
  /** Code128 max height in mm at reference size. */
  code128HeightMm: number;
}

export const DEFAULT_LABEL_LAYOUT_OPTIONS: LabelLayoutOptions = {
  showWarehouse: true,
  showMeta: true,
  showCode128: true,
  showQr: true,
  showProductName: true,
  showBarcodeText: true,
  showQtyBatch: true,
  fontScale: 1,
  nameMaxChars: 40,
  positions: {},
  fontSizes: {},
  qrSizeMm: 14,
  code128HeightMm: 11,
};

export interface A4LayoutConfig {
  /** Sheet paper size (standard label stock). */
  paperId: import("./printConstants.js").SheetPaperId;
  /** Paper orientation (rotates the sheet, not label content). */
  paperOrientation: LabelOrientation;
  leftMarginMm: number;
  rightMarginMm: number;
  topMarginMm: number;
  bottomMarginMm: number;
  /** Column gap between labels. */
  gapXMm: number;
  /** Row gap between labels. */
  gapYMm: number;
  /** Labels per row (columns). */
  cols: number;
  /** Labels per column (rows). */
  rows: number;
  /** Blank slots to skip at start of sheet. */
  startOffset: number;
}

export const DEFAULT_SHEET_LAYOUT: A4LayoutConfig = {
  paperId: "A4",
  paperOrientation: "portrait",
  leftMarginMm: 5,
  rightMarginMm: 5,
  topMarginMm: 10,
  bottomMarginMm: 10,
  gapXMm: 2,
  gapYMm: 2,
  cols: 2,
  rows: 6,
  startOffset: 0,
};

/** Common sheet grids: cols × rows. */
export const SHEET_GRID_PRESETS = [
  { cols: 2, rows: 6, label: "2×6" },
  { cols: 2, rows: 12, label: "2×12" },
  { cols: 3, rows: 8, label: "3×8" },
  { cols: 4, rows: 6, label: "4×6" },
] as const;

export interface LabelSelectionInput {
  locationIds?: number[];
  /** When set, resolves product_location labels for these products (ignores location/range). */
  productIds?: number[];
  /**
   * Stage 17: ordered product-location+batch keys with per-item copies.
   * When set, takes precedence for product_location jobs.
   */
  queueItems?: Array<{
    productId: number;
    locationId: number;
    batchNo: string | null;
    labelQuantity: number;
  }>;
  warehouseId?: number;
  aisleStart?: string;
  aisleEnd?: string;
  zoneStart?: number;
  zoneEnd?: number;
}

export interface LabelJobConfig {
  labelKind: LabelKind;
  templateId: LabelTemplateId;
  pageMode: PrintPageMode;
  size: LabelSizeConfig;
  a4?: A4LayoutConfig;
  selection: LabelSelectionInput;
  layout: LabelLayoutOptions;
  /** UI / label chrome language (optional, defaults zh-CN). */
  language?: import("../../i18n/types.js").LanguageCode;
}

/** Renderer may only submit IDs + config — never trusted display fields. */
export interface LabelJobRequest {
  labelKind: LabelKind;
  templateId?: LabelTemplateId;
  pageMode: PrintPageMode;
  widthMm: number;
  heightMm: number;
  orientation?: LabelOrientation;
  marginMm?: number;
  a4?: A4LayoutConfig;
  selection: LabelSelectionInput;
  layout?: Partial<LabelLayoutOptions>;
  language?: import("../../i18n/types.js").LanguageCode;
}

export interface LabelJobEstimate {
  selectedLocationCount: number;
  labelCount: number;
  pageCount: number;
  skippedCount: number;
  warnings: string[];
}

export interface LabelPreviewItem {
  index: number;
  label: LabelData;
  code128Svg: string | null;
  qrSvg: string;
  /** Exact print HTML for this label (matches PDF/system print). */
  html: string;
  /**
   * Exact page document shown in UI preview — identical to PDF/print for
   * this page (full sheet in a4_sheet mode; single label otherwise).
   */
  pageHtml: string;
  pageWidthMm: number;
  pageHeightMm: number;
  warnings: string[];
}

export interface LabelPreviewResult {
  estimate: LabelJobEstimate;
  totalLabels: number;
  templateId: LabelTemplateId;
  labels: LabelData[];
  /** One preview payload (requested index). */
  preview: LabelPreviewItem;
}

export interface LabelExportResult {
  cancelled: boolean;
  bytesWritten?: number;
}

export interface LabelPrintResult {
  cancelled: boolean;
}

export interface SystemPrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
}
