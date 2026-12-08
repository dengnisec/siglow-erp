import { ValidationError } from "../../db/validation.js";
import { normalizeAisle, validatePositiveInt } from "../../db/validation.js";
import {
  LABEL_TEMPLATE_IDS,
  MAX_LABEL_HEIGHT_MM,
  MAX_LABEL_WIDTH_MM,
  MAX_LOCATION_IDS_PER_REQUEST,
  MAX_PRODUCT_IDS_PER_REQUEST,
  MIN_LABEL_HEIGHT_MM,
  MIN_LABEL_WIDTH_MM,
  SHEET_PAPER_SIZES_MM,
  type LabelTemplateId,
  type SheetPaperId,
} from "./printConstants.js";
import type {
  A4LayoutConfig,
  LabelElementId,
  LabelElementPosition,
  LabelJobConfig,
  LabelJobRequest,
  LabelKind,
  LabelLayoutOptions,
  LabelOrientation,
  LabelSelectionInput,
  PrintPageMode,
} from "./labelTypes.js";
import { DEFAULT_LABEL_LAYOUT_OPTIONS, DEFAULT_SHEET_LAYOUT } from "./labelTypes.js";
import { clampPos } from "./labelPositions.js";

const LABEL_ELEMENT_IDS = new Set<LabelElementId>([
  "warehouse",
  "code",
  "meta",
  "ref",
  "name",
  "barcodeText",
  "code128",
  "qr",
  "loc",
  "qtyBatch",
]);

function finitePositive(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || Number.isNaN(value) || !Number.isFinite(value)) {
    throw new ValidationError(`${name} must be a finite number`);
  }
  if (value < min || value > max) {
    throw new ValidationError(
      `${name} must be between ${min} and ${max}`,
    );
  }
  return value;
}

export function parseLabelJobRequest(raw: unknown): LabelJobConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("label job request must be an object");
  }
  const input = raw as Record<string, unknown>;

  const labelKind = input.labelKind;
  if (labelKind !== "location" && labelKind !== "product_location") {
    throw new ValidationError("labelKind must be location or product_location");
  }

  const pageMode = input.pageMode;
  if (pageMode !== "single_label" && pageMode !== "a4_sheet") {
    throw new ValidationError("pageMode must be single_label or a4_sheet");
  }

  const widthMm = finitePositive(
    "widthMm",
    input.widthMm,
    MIN_LABEL_WIDTH_MM,
    MAX_LABEL_WIDTH_MM,
  );
  const heightMm = finitePositive(
    "heightMm",
    input.heightMm,
    MIN_LABEL_HEIGHT_MM,
    MAX_LABEL_HEIGHT_MM,
  );

  const orientation: LabelOrientation =
    input.orientation === "landscape" ? "landscape" : "portrait";
  const marginMm =
    input.marginMm === undefined
      ? 2
      : finitePositive("marginMm", input.marginMm, 0, 30);

  let templateId: LabelTemplateId =
    labelKind === "location"
      ? LABEL_TEMPLATE_IDS.LOCATION_STANDARD_V1
      : LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1;
  if (typeof input.templateId === "string") {
    if (
      input.templateId !== LABEL_TEMPLATE_IDS.LOCATION_STANDARD_V1 &&
      input.templateId !== LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1
    ) {
      throw new ValidationError(`unknown templateId: ${input.templateId}`);
    }
    templateId = input.templateId;
  }

  const selection = parseSelection(input.selection);
  const config: LabelJobConfig = {
    labelKind: labelKind as LabelKind,
    templateId,
    pageMode: pageMode as PrintPageMode,
    size: { widthMm, heightMm, orientation, marginMm },
    selection,
    layout: parseLayoutOptions(input.layout),
  };

  if (input.language === "zh-CN" || input.language === "it-IT") {
    config.language = input.language;
  }

  if (pageMode === "a4_sheet") {
    config.a4 = parseA4(input.a4);
    const computed = computeSheetLabelSize(config.a4);
    config.size = {
      ...config.size,
      widthMm: computed.widthMm,
      heightMm: computed.heightMm,
      orientation: "portrait",
    };
  }

  return config;
}

function parseLayoutOptions(raw: unknown): LabelLayoutOptions {
  const base = { ...DEFAULT_LABEL_LAYOUT_OPTIONS };
  if (raw === null || raw === undefined) return base;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("layout must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const bool = (key: keyof LabelLayoutOptions, fallback: boolean): boolean => {
    const v = obj[key];
    if (v === undefined) return fallback;
    if (typeof v !== "boolean") {
      throw new ValidationError(`layout.${String(key)} must be boolean`);
    }
    return v;
  };
  base.showWarehouse = bool("showWarehouse", base.showWarehouse);
  base.showMeta = bool("showMeta", base.showMeta);
  base.showCode128 = bool("showCode128", base.showCode128);
  base.showQr = bool("showQr", base.showQr);
  base.showProductName = bool("showProductName", base.showProductName);
  base.showBarcodeText = bool("showBarcodeText", base.showBarcodeText);
  base.showQtyBatch = bool("showQtyBatch", base.showQtyBatch);
  if (obj.fontScale !== undefined) {
    base.fontScale = finitePositive("layout.fontScale", obj.fontScale, 0.75, 1.5);
  }
  if (obj.nameMaxChars !== undefined) {
    base.nameMaxChars = finitePositive(
      "layout.nameMaxChars",
      obj.nameMaxChars,
      8,
      80,
    );
  }
  if (obj.qrSizeMm !== undefined) {
    base.qrSizeMm = finitePositive("layout.qrSizeMm", obj.qrSizeMm, 4, 40);
  }
  if (obj.code128HeightMm !== undefined) {
    base.code128HeightMm = finitePositive(
      "layout.code128HeightMm",
      obj.code128HeightMm,
      3,
      30,
    );
  }
  if (obj.fontSizes !== undefined) {
    base.fontSizes = parseFontSizes(obj.fontSizes);
  }
  if (obj.positions !== undefined) {
    base.positions = parsePositions(obj.positions);
  }
  return base;
}

const TEXT_FONT_IDS = new Set([
  "warehouse",
  "code",
  "meta",
  "ref",
  "name",
  "barcodeText",
  "loc",
  "qtyBatch",
]);

function parseFontSizes(
  raw: unknown,
): LabelLayoutOptions["fontSizes"] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("layout.fontSizes must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const out: LabelLayoutOptions["fontSizes"] = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!TEXT_FONT_IDS.has(key)) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new ValidationError(`layout.fontSizes.${key} must be a number`);
    }
    out[key as keyof LabelLayoutOptions["fontSizes"]] = Math.min(
      48,
      Math.max(4, value),
    );
  }
  return out;
}

function parsePositions(
  raw: unknown,
): Partial<Record<LabelElementId, LabelElementPosition>> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("layout.positions must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<LabelElementId, LabelElementPosition>> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!LABEL_ELEMENT_IDS.has(key as LabelElementId)) continue;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new ValidationError(`layout.positions.${key} must be an object`);
    }
    const pos = value as Record<string, unknown>;
    if (typeof pos.x !== "number" || typeof pos.y !== "number") {
      throw new ValidationError(
        `layout.positions.${key}.x/y must be numbers`,
      );
    }
    out[key as LabelElementId] = clampPos({ x: pos.x, y: pos.y });
  }
  return out;
}

function parseSelection(raw: unknown): LabelSelectionInput {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("selection must be an object");
  }
  const sel = raw as Record<string, unknown>;
  const out: LabelSelectionInput = {};

  if (sel.productIds !== undefined) {
    if (!Array.isArray(sel.productIds)) {
      throw new ValidationError("productIds must be an array");
    }
    if (sel.productIds.length > MAX_PRODUCT_IDS_PER_REQUEST) {
      throw new ValidationError(
        `productIds exceeds maximum of ${MAX_PRODUCT_IDS_PER_REQUEST}`,
      );
    }
    if (sel.productIds.length === 0) {
      throw new ValidationError("productIds must not be empty");
    }
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const id of sel.productIds) {
      const n = validatePositiveInt("productId", Number(id));
      if (!seen.has(n)) {
        seen.add(n);
        ids.push(n);
      }
    }
    out.productIds = ids;
  }

  if (sel.locationIds !== undefined) {
    if (!Array.isArray(sel.locationIds)) {
      throw new ValidationError("locationIds must be an array");
    }
    if (sel.locationIds.length > MAX_LOCATION_IDS_PER_REQUEST) {
      throw new ValidationError(
        `locationIds exceeds maximum of ${MAX_LOCATION_IDS_PER_REQUEST}`,
      );
    }
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const id of sel.locationIds) {
      const n = validatePositiveInt("locationId", Number(id));
      if (!seen.has(n)) {
        seen.add(n);
        ids.push(n);
      }
    }
    out.locationIds = ids;
  }

  if (sel.warehouseId !== undefined && sel.warehouseId !== null) {
    out.warehouseId = validatePositiveInt(
      "warehouseId",
      Number(sel.warehouseId),
    );
  }

  if (sel.aisleStart !== undefined || sel.aisleEnd !== undefined) {
    if (typeof sel.aisleStart !== "string" || typeof sel.aisleEnd !== "string") {
      throw new ValidationError("aisleStart and aisleEnd must both be strings");
    }
    out.aisleStart = normalizeAisle(sel.aisleStart);
    out.aisleEnd = normalizeAisle(sel.aisleEnd);
  }

  if (sel.zoneStart !== undefined || sel.zoneEnd !== undefined) {
    out.zoneStart = validatePositiveInt("zoneStart", Number(sel.zoneStart));
    out.zoneEnd = validatePositiveInt("zoneEnd", Number(sel.zoneEnd));
    if (out.zoneStart! > out.zoneEnd!) {
      throw new ValidationError("zoneStart must be <= zoneEnd");
    }
  }

  const hasProductIds = (out.productIds?.length ?? 0) > 0;
  const hasIds = (out.locationIds?.length ?? 0) > 0;
  const hasWarehouse = out.warehouseId !== undefined;
  if (hasProductIds && (hasIds || hasWarehouse)) {
    throw new ValidationError(
      "productIds cannot be combined with locationIds or warehouseId",
    );
  }
  if (!hasProductIds && !hasIds && !hasWarehouse) {
    throw new ValidationError(
      "selection requires productIds, locationIds, or warehouseId",
    );
  }

  return out;
}

function parseA4(raw: unknown): A4LayoutConfig {
  const defaults = { ...DEFAULT_SHEET_LAYOUT };
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  let paperId: SheetPaperId = defaults.paperId;
  if (src.paperId !== undefined) {
    if (src.paperId !== "A4" && src.paperId !== "A5") {
      throw new ValidationError("paperId must be A4 or A5");
    }
    paperId = src.paperId;
  }

  const paperOrientation: LabelOrientation =
    src.paperOrientation === "landscape" ? "landscape" : "portrait";

  const leftMarginMm =
    src.leftMarginMm === undefined
      ? defaults.leftMarginMm
      : finitePositive("leftMarginMm", src.leftMarginMm, 0, 80);
  const rightMarginMm =
    src.rightMarginMm === undefined
      ? src.leftMarginMm === undefined
        ? defaults.rightMarginMm
        : leftMarginMm
      : finitePositive("rightMarginMm", src.rightMarginMm, 0, 80);
  const topMarginMm =
    src.topMarginMm === undefined
      ? defaults.topMarginMm
      : finitePositive("topMarginMm", src.topMarginMm, 0, 80);
  const bottomMarginMm =
    src.bottomMarginMm === undefined
      ? src.topMarginMm === undefined
        ? defaults.bottomMarginMm
        : topMarginMm
      : finitePositive("bottomMarginMm", src.bottomMarginMm, 0, 80);
  const gapXMm =
    src.gapXMm === undefined
      ? defaults.gapXMm
      : finitePositive("gapXMm", src.gapXMm, 0, 50);
  const gapYMm =
    src.gapYMm === undefined
      ? defaults.gapYMm
      : finitePositive("gapYMm", src.gapYMm, 0, 50);

  const cols =
    src.cols === undefined
      ? defaults.cols
      : Math.floor(finitePositive("cols", src.cols, 1, 20));
  const rows =
    src.rows === undefined
      ? defaults.rows
      : Math.floor(finitePositive("rows", src.rows, 1, 30));

  const startOffsetRaw =
    src.startOffset === undefined ? 0 : Number(src.startOffset);
  if (
    typeof startOffsetRaw !== "number" ||
    Number.isNaN(startOffsetRaw) ||
    !Number.isFinite(startOffsetRaw) ||
    !Number.isInteger(startOffsetRaw) ||
    startOffsetRaw < 0
  ) {
    throw new ValidationError("startOffset must be a non-negative integer");
  }
  const perPage = cols * rows;
  if (startOffsetRaw >= perPage) {
    throw new ValidationError("startOffset must be less than labels per page");
  }

  const a4: A4LayoutConfig = {
    paperId,
    paperOrientation,
    leftMarginMm,
    rightMarginMm,
    topMarginMm,
    bottomMarginMm,
    gapXMm,
    gapYMm,
    cols,
    rows,
    startOffset: startOffsetRaw,
  };

  // Validates that computed label size is positive and within limits.
  computeSheetLabelSize(a4);
  return a4;
}

/** Resolved sheet width/height in mm after paper orientation. */
export function sheetPaperSizeMm(a4: A4LayoutConfig): {
  widthMm: number;
  heightMm: number;
} {
  const base = SHEET_PAPER_SIZES_MM[a4.paperId] ?? SHEET_PAPER_SIZES_MM.A4;
  if (a4.paperOrientation === "landscape") {
    return { widthMm: base.heightMm, heightMm: base.widthMm };
  }
  return { widthMm: base.widthMm, heightMm: base.heightMm };
}

/**
 * Derive each label's mm size from paper + margins + gaps + cols×rows.
 */
export function computeSheetLabelSize(a4: A4LayoutConfig): {
  widthMm: number;
  heightMm: number;
  cols: number;
  rows: number;
  perPage: number;
} {
  const cols = Math.max(1, Math.floor(a4.cols));
  const rows = Math.max(1, Math.floor(a4.rows));
  const paper = sheetPaperSizeMm(a4);
  const usableW = paper.widthMm - a4.leftMarginMm - a4.rightMarginMm;
  const usableH = paper.heightMm - a4.topMarginMm - a4.bottomMarginMm;
  const widthMm = (usableW - (cols - 1) * a4.gapXMm) / cols;
  const heightMm = (usableH - (rows - 1) * a4.gapYMm) / rows;
  if (
    !Number.isFinite(widthMm) ||
    !Number.isFinite(heightMm) ||
    widthMm < MIN_LABEL_WIDTH_MM ||
    heightMm < MIN_LABEL_HEIGHT_MM
  ) {
    throw new ValidationError(
      "sheet grid leaves labels too small; reduce cols/rows or margins",
    );
  }
  if (widthMm > MAX_LABEL_WIDTH_MM || heightMm > MAX_LABEL_HEIGHT_MM) {
    throw new ValidationError("computed label size exceeds allowed maximum");
  }
  return {
    widthMm: Math.round(widthMm * 1000) / 1000,
    heightMm: Math.round(heightMm * 1000) / 1000,
    cols,
    rows,
    perPage: cols * rows,
  };
}

export function computeA4Grid(
  _labelW: number,
  _labelH: number,
  a4: A4LayoutConfig,
): { cols: number; rows: number; perPage: number } {
  const sized = computeSheetLabelSize(a4);
  return {
    cols: sized.cols,
    rows: sized.rows,
    perPage: sized.perPage,
  };
}

export type { LabelJobRequest };
