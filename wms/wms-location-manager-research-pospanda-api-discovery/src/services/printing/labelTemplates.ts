import type {
  LabelData,
  LabelElementId,
  LabelLayoutOptions,
  LabelSizeConfig,
} from "./labelTypes.js";
import { DEFAULT_LABEL_LAYOUT_OPTIONS } from "./labelTypes.js";
import { posStyle, resolvePositions } from "./labelPositions.js";
import {
  resolveCode128HeightMm,
  resolveElementFontPt,
  resolveQrSizeMm,
  type LabelTextElementId,
} from "./labelFit.js";
import { translate } from "../../i18n/translate.js";
import { DEFAULT_LANGUAGE, type LanguageCode } from "../../i18n/types.js";

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nameWrapWidthCh(layoutNameMaxChars: number): number {
  return Math.min(80, Math.max(8, Math.floor(layoutNameMaxChars || 40)));
}

function el(
  id: LabelElementId,
  positions: Record<string, { x: number; y: number }>,
  className: string,
  inner: string,
): string {
  const p = positions[id];
  if (!p) return "";
  return `<div class="el ${className}" data-el="${id}" style="${posStyle(p)}">${inner}</div>`;
}

export interface RenderedLabelHtml {
  html: string;
  warnings: string[];
}

/**
 * Shared HTML template for preview + PDF + system print.
 * Fonts/symbols scale with label size (100×50 reference) so small stickers
 * stay readable without overlapping; preview uses the same rules.
 */
export function renderLabelHtml(
  label: LabelData,
  size: LabelSizeConfig,
  code128Svg: string | null,
  qrSvg: string,
  language: LanguageCode = DEFAULT_LANGUAGE,
  layoutInput: LabelLayoutOptions = DEFAULT_LABEL_LAYOUT_OPTIONS,
): RenderedLabelHtml {
  const warnings: string[] = [];
  const lang = language;
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(lang, key, params);
  const layout = {
    ...DEFAULT_LABEL_LAYOUT_OPTIONS,
    ...layoutInput,
    fontSizes: {
      ...DEFAULT_LABEL_LAYOUT_OPTIONS.fontSizes,
      ...layoutInput.fontSizes,
    },
  };

  const w =
    size.orientation === "landscape" ? size.heightMm : size.widthMm;
  const h =
    size.orientation === "landscape" ? size.widthMm : size.heightMm;
  const m = size.marginMm;
  const positions = resolvePositions(
    label.type === "location" ? "location" : "product_location",
    layout.positions,
  );
  const pt = (id: LabelTextElementId) =>
    resolveElementFontPt(id, layout, w, h);

  let body: string;
  if (label.type === "location") {
    const code = esc(label.locationCode);
    const meta = t("print.label.aisleMeta", {
      aisle: label.aisle,
      zone: String(label.zone).padStart(2, "0"),
      level: String(label.level).padStart(2, "0"),
      position: String(label.position).padStart(2, "0"),
    });
    const parts: string[] = [];
    if (layout.showWarehouse) {
      parts.push(el("warehouse", positions, "wh", esc(label.warehouseCode)));
    }
    parts.push(el("code", positions, "code", code));
    if (layout.showCode128) {
      parts.push(el("code128", positions, "c128", code128Svg ?? ""));
    }
    if (layout.showQr) {
      parts.push(el("qr", positions, "qr", qrSvg));
    }
    if (layout.showMeta) {
      parts.push(el("meta", positions, "meta", esc(meta)));
    }
    body = `<div class="lbl location free"><div class="lbl-stage">${parts.join("")}</div></div>`;
  } else {
    const nameWidthCh = nameWrapWidthCh(layout.nameMaxChars);
    const barcodeText =
      label.barcode && label.barcode.trim() !== ""
        ? label.barcode
        : t("print.label.noBarcode");
    const batchText =
      label.batchNo && label.batchNo.trim() !== ""
        ? label.batchNo
        : t("print.label.noBatch");
    const qtyText =
      label.quantity === 0
        ? t("print.label.zeroStock0")
        : String(label.quantity);
    if (layout.showCode128 && !label.barcode) {
      warnings.push(t("print.label.noBarcodeNoCode128"));
    }
    const qtyBatch = t("print.label.qtyBatch", {
      qty: qtyText,
      batch: batchText,
    });
    const parts: string[] = [];
    parts.push(el("ref", positions, "ref", esc(label.reference)));
    if (layout.showProductName) {
      const namePos = positions.name;
      if (namePos) {
        parts.push(
          `<div class="el name" data-el="name" style="${posStyle(namePos)};max-width:min(92%,${nameWidthCh}ch)">${esc(label.productName)}</div>`,
        );
      }
    }
    if (layout.showBarcodeText) {
      parts.push(el("barcodeText", positions, "barcode-text", esc(barcodeText)));
    }
    if (layout.showCode128) {
      parts.push(
        el(
          "code128",
          positions,
          "c128",
          code128Svg ??
            `<div class="muted">${esc(t("print.label.noBarcode"))}</div>`,
        ),
      );
    }
    parts.push(el("loc", positions, "loc", esc(label.locationCode)));
    if (layout.showQtyBatch) {
      parts.push(el("qtyBatch", positions, "qty", esc(qtyBatch)));
    }
    if (layout.showQr) {
      parts.push(el("qr", positions, "qr", qrSvg));
    }
    body = `<div class="lbl product free"><div class="lbl-stage">${parts.join("")}</div></div>`;
  }

  const qrMm = resolveQrSizeMm(layout, w, h);
  const c128MaxMm = resolveCode128HeightMm(layout, w, h);

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"/>
<style>
  @page { size: ${w}mm ${h}mm; margin: 0; }
  html, body { margin: 0; padding: 0; width: ${w}mm; height: ${h}mm; overflow: hidden; }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif; color: #111; }
  .lbl { box-sizing: border-box; width: ${w}mm; height: ${h}mm; padding: ${m}mm; overflow: hidden; }
  .lbl-stage { position: relative; width: 100%; height: 100%; overflow: hidden; }
  .lbl.free .el { position: absolute; box-sizing: border-box; max-width: 92%; line-height: 1.15; }
  .lbl.free .el.c128 { width: 58%; max-width: 70%; line-height: 0; }
  .lbl.free .el.qr { max-width: none; line-height: 0; }
  .wh { font-size: ${pt("warehouse")}pt; color: #444; }
  .code { font-size: ${pt("code")}pt; font-weight: 700; letter-spacing: 0.02em; }
  .c128 svg { max-width: 100%; width: 100%; height: auto; max-height: ${c128MaxMm}mm; display: block; }
  .qr svg { width: ${qrMm}mm; height: ${qrMm}mm; display: block; }
  .meta { font-size: ${pt("meta")}pt; color: #333; }
  .ref { font-size: ${pt("ref")}pt; font-weight: 700; }
  .name {
    font-size: ${pt("name")}pt;
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
    line-height: 1.2;
  }
  .barcode-text { font-size: ${pt("barcodeText")}pt; }
  .loc { font-size: ${pt("loc")}pt; font-weight: 700; max-width: 62%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .qty { font-size: ${pt("qtyBatch")}pt; max-width: 62%; }
  .muted { font-size: ${pt("name")}pt; color: #666; }
</style></head><body>${body}</body></html>`;

  return { html, warnings };
}

export function renderMultiLabelDocument(
  pages: string[],
  pageWidthMm: number,
  pageHeightMm: number,
): string {
  const pageHtml = pages
    .map((fullHtml) => {
      // Strip document-level rules from each label; nested @page / html,body
      // height locks cause Chromium printToPDF to collapse to a single page.
      const { style, body } = extractEmbeddedLabelFragment(fullHtml);
      return `<section class="page"><style>${style}</style>${body}</section>`;
    })
    .join("\n");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>
  @page { size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: 0; }
  html, body { margin: 0; padding: 0; }
  .page {
    page-break-after: always;
    break-after: page;
    width: ${pageWidthMm}mm;
    height: ${pageHeightMm}mm;
    overflow: hidden;
  }
  .page:last-child { page-break-after: auto; break-after: auto; }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif; }
</style></head><body>${pageHtml}</body></html>`;
}

/**
 * Extract label markup for embedding into a sheet slot.
 * Strips document-level rules (@page / html / body) that would shrink the
 * whole sheet page to a single label and clip the remaining slots.
 */
export function extractEmbeddedLabelFragment(fullHtml: string): {
  style: string;
  body: string;
} {
  const styleMatch = fullHtml.match(/<style>([\s\S]*?)<\/style>/i);
  const bodyMatch = fullHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let style = styleMatch?.[1] ?? "";
  const body = bodyMatch?.[1] ?? fullHtml;
  style = style
    .replace(/@page\s*\{[\s\S]*?\}/gi, "")
    .replace(/html\s*,\s*body\s*\{[\s\S]*?\}/gi, "")
    .replace(/html\s*\{[\s\S]*?\}/gi, "")
    .replace(/body\s*\{[\s\S]*?\}/gi, "")
    .replace(/\.lbl\s*\{([^}]*)\}/g, (_m, inner: string) => {
      const cleaned = String(inner)
        .replace(/width\s*:\s*[^;]+;?/gi, "")
        .replace(/height\s*:\s*[^;]+;?/gi, "");
      return `.lbl { width: 100%; height: 100%; ${cleaned} }`;
    });
  return { style: style.trim(), body };
}
