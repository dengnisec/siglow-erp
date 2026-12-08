import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";
import { translate } from "../../i18n/translate.js";
import { DEFAULT_LANGUAGE, type LanguageCode } from "../../i18n/types.js";
import { generateCode128Svg, generateLocationQrSvg, generateProductBarcodeSvg, generateProductLocationQrSvg } from "./barcodeQr.js";
import { LabelDataService } from "./LabelDataService.js";
import { mmToPt } from "./printConstants.js";
import {
  renderLabelHtml,
  renderMultiLabelDocument,
  extractEmbeddedLabelFragment,
} from "./labelTemplates.js";
import type {
  LabelData,
  LabelJobConfig,
  LabelJobEstimate,
  LabelPreviewItem,
  LabelPreviewResult,
} from "./labelTypes.js";
import {
  computeA4Grid,
  parseLabelJobRequest,
  sheetPaperSizeMm,
} from "./labelValidation.js";

/** Preview-only dashed outline; not used in PDF/print output. */
function withPreviewCutGuides(fullHtml: string): string {
  if (/\/\* cut-guide \*\//.test(fullHtml)) return fullHtml;
  return fullHtml.replace(
    /<\/style>/i,
    `/* cut-guide */ .lbl { outline: 0.35mm dashed #64748b; outline-offset: -0.35mm; }\n</style>`,
  );
}

export class LabelPrintService {
  private readonly data: LabelDataService;

  constructor(db: SqliteDatabase) {
    this.data = new LabelDataService(db);
  }

  estimate(rawRequest: unknown): LabelJobEstimate {
    const config = parseLabelJobRequest(rawRequest);
    return this.data.resolveLabels(config).estimate;
  }

  async preview(
    rawRequest: unknown,
    index = 0,
  ): Promise<LabelPreviewResult> {
    const config = parseLabelJobRequest(rawRequest);
    const { labels, estimate } = this.data.resolveLabels(config);
    if (labels.length === 0) {
      throw new ValidationError("没有可打印的标签");
    }
    const safeIndex = Math.min(Math.max(0, index), labels.length - 1);
    const label = labels[safeIndex]!;
    const preview = await this.buildPreviewItem(
      label,
      safeIndex,
      config,
      labels,
    );
    return {
      estimate,
      totalLabels: labels.length,
      templateId: config.templateId,
      labels,
      preview,
    };
  }

  /**
   * Build a full printable HTML document from trusted DB data.
   */
  async buildPrintHtml(rawRequest: unknown): Promise<{
    html: string;
    estimate: LabelJobEstimate;
    pageWidthMm: number;
    pageHeightMm: number;
  }> {
    const config = parseLabelJobRequest(rawRequest);
    const { labels, estimate } = this.data.resolveLabels(config);
    if (labels.length === 0) {
      throw new ValidationError("没有可打印的标签");
    }

    if (config.pageMode === "single_label") {
      const labelW =
        config.size.orientation === "landscape"
          ? config.size.heightMm
          : config.size.widthMm;
      const labelH =
        config.size.orientation === "landscape"
          ? config.size.widthMm
          : config.size.heightMm;
      const pages: string[] = [];
      for (const item of labels) {
        const { code128Svg, qrSvg } = await this.symbolsFor(
          item,
          config.language,
          config.layout,
        );
        const rendered = renderLabelHtml(
          item,
          config.size,
          code128Svg,
          qrSvg,
          config.language,
          config.layout,
        );
        pages.push(rendered.html);
      }
      return {
        html: renderMultiLabelDocument(pages, labelW, labelH),
        estimate,
        pageWidthMm: labelW,
        pageHeightMm: labelH,
      };
    }

    const built = await this.buildSheetDocument(labels, config);
    return {
      html: built.html,
      estimate,
      pageWidthMm: built.pageWidthMm,
      pageHeightMm: built.pageHeightMm,
    };
  }

  private async buildPreviewItem(
    label: LabelData,
    index: number,
    config: LabelJobConfig,
    allLabels: LabelData[],
  ): Promise<LabelPreviewItem> {
    const { code128Svg, qrSvg, warnings } = await this.symbolsFor(
      label,
      config.language,
      config.layout,
    );
    const rendered = renderLabelHtml(
      label,
      config.size,
      code128Svg,
      qrSvg,
      config.language,
      config.layout,
    );

    let pageHtml: string;
    let pageWidthMm: number;
    let pageHeightMm: number;

    if (config.pageMode === "a4_sheet") {
      const a4 = config.a4!;
      const grid = computeA4Grid(
        config.size.widthMm,
        config.size.heightMm,
        a4,
      );
      const slotIndex = a4.startOffset + index;
      const pageIndex = Math.floor(slotIndex / grid.perPage);
      const sheet = await this.buildSheetDocument(allLabels, config, {
        pageIndex,
        cutGuides: true,
      });
      pageHtml = sheet.html;
      pageWidthMm = sheet.pageWidthMm;
      pageHeightMm = sheet.pageHeightMm;
    } else {
      const labelW =
        config.size.orientation === "landscape"
          ? config.size.heightMm
          : config.size.widthMm;
      const labelH =
        config.size.orientation === "landscape"
          ? config.size.widthMm
          : config.size.heightMm;
      pageHtml = withPreviewCutGuides(rendered.html);
      pageWidthMm = labelW;
      pageHeightMm = labelH;
    }

    return {
      index,
      label,
      code128Svg,
      qrSvg,
      html: rendered.html,
      pageHtml,
      pageWidthMm,
      pageHeightMm,
      warnings: [...warnings, ...rendered.warnings],
    };
  }

  /**
   * Build sheet HTML. When pageIndex is set, only that page is included
   * (used for WYSIWYG preview matching PDF).
   */
  private async buildSheetDocument(
    labels: LabelData[],
    config: LabelJobConfig,
    options?: { pageIndex?: number; cutGuides?: boolean },
  ): Promise<{
    html: string;
    pageWidthMm: number;
    pageHeightMm: number;
  }> {
    const a4 = config.a4!;
    const labelW = config.size.widthMm;
    const labelH = config.size.heightMm;
    const paper = sheetPaperSizeMm(a4);
    const grid = computeA4Grid(labelW, labelH, a4);
    const slots: Array<LabelData | null> = Array.from(
      { length: a4.startOffset },
      () => null,
    );
    slots.push(...labels);

    const pageHtmls: string[] = [];
    const pageCount = Math.max(1, Math.ceil(slots.length / grid.perPage));
    const pageIndex = options?.pageIndex;
    const startPage =
      pageIndex === undefined
        ? 0
        : Math.min(Math.max(0, pageIndex), pageCount - 1);
    const endPage =
      pageIndex === undefined ? pageCount : startPage + 1;
    const cutGuides = options?.cutGuides === true;

    for (let p = startPage; p < endPage; p += 1) {
      const i = p * grid.perPage;
      const chunk = slots.slice(i, i + grid.perPage);
      const cells: string[] = [];
      for (let s = 0; s < grid.perPage; s += 1) {
        const item = chunk[s] ?? null;
        const col = s % grid.cols;
        const row = Math.floor(s / grid.cols);
        const left = a4.leftMarginMm + col * (labelW + a4.gapXMm);
        const top = a4.topMarginMm + row * (labelH + a4.gapYMm);
        if (!item) {
          cells.push(
            `<div class="slot" style="left:${left}mm;top:${top}mm;width:${labelW}mm;height:${labelH}mm"></div>`,
          );
          continue;
        }
        const { code128Svg, qrSvg } = await this.symbolsFor(
          item,
          config.language,
          config.layout,
        );
        const rendered = renderLabelHtml(
          item,
          { ...config.size, orientation: "portrait" },
          code128Svg,
          qrSvg,
          config.language,
          config.layout,
        );
        const { style, body: inner } = extractEmbeddedLabelFragment(
          rendered.html,
        );
        cells.push(
          `<div class="slot" style="left:${left}mm;top:${top}mm;width:${labelW}mm;height:${labelH}mm">${
            style ? `<style>${style}</style>` : ""
          }${inner}</div>`,
        );
      }
      pageHtmls.push(`<section class="page a4">${cells.join("")}</section>`);
    }

    const slotBorder = cutGuides
      ? "border: 0.35mm dashed #64748b;"
      : "";

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>
  @page { size: ${paper.widthMm}mm ${paper.heightMm}mm; margin: 0; }
  html, body { margin: 0; padding: 0; }
  .page { position: relative; width: ${paper.widthMm}mm; height: ${paper.heightMm}mm; page-break-after: always; overflow: hidden; }
  .page:last-child { page-break-after: auto; }
  .slot { position: absolute; overflow: hidden; box-sizing: border-box; ${slotBorder} }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif; }
</style></head><body>${pageHtmls.join("\n")}</body></html>`;

    return {
      html,
      pageWidthMm: paper.widthMm,
      pageHeightMm: paper.heightMm,
    };
  }

  private async symbolsFor(
    label: LabelData,
    language: LanguageCode | undefined,
    layout: LabelJobConfig["layout"],
  ): Promise<{
    code128Svg: string | null;
    qrSvg: string;
    warnings: string[];
  }> {
    const warnings: string[] = [];
    let qrSvg = "";
    if (layout.showQr) {
      if (label.type === "product_location") {
        qrSvg = await generateProductLocationQrSvg(
          label.reference,
          label.locationCode,
          label.batchNo,
        );
      } else {
        qrSvg = await generateLocationQrSvg(label.locationCode);
      }
    }
    let code128Svg: string | null = null;
    if (layout.showCode128) {
      if (label.type === "location") {
        code128Svg = generateCode128Svg(label.locationCode);
      } else {
        const raw =
          label.barcode && label.barcode.trim() !== ""
            ? label.barcode.trim()
            : label.reference.trim();
        if (raw === "") {
          throw new ValidationError("BARCODE_AND_REFERENCE_EMPTY");
        }
        try {
          code128Svg = generateProductBarcodeSvg(raw).svg;
        } catch (error) {
          warnings.push(
            translate(
              language ?? DEFAULT_LANGUAGE,
              "print.label.noBarcodeNoCode128",
            ),
          );
          throw error instanceof ValidationError
            ? error
            : new ValidationError("BARCODE_GENERATE_FAILED");
        }
      }
    }
    return { code128Svg, qrSvg, warnings };
  }

  /**
   * Stage 17: build printable HTML from Main-resolved label list
   * (order × quantity already expanded).
   */
  async buildPrintHtmlFromLabels(
    labels: LabelData[],
    config: LabelJobConfig,
  ): Promise<{
    html: string;
    estimate: LabelJobEstimate;
    pageWidthMm: number;
    pageHeightMm: number;
  }> {
    const estimate = this.data.estimateForLabels(labels, config);
    if (labels.length === 0) {
      throw new ValidationError("没有可打印的标签");
    }
    // Reuse existing path by temporarily resolving via a shim config
    // that uses the same render loop as buildPrintHtml.
    return this.renderResolved(labels, estimate, config);
  }

  async previewFromLabels(
    labels: LabelData[],
    config: LabelJobConfig,
    index = 0,
  ): Promise<LabelPreviewResult> {
    const estimate = this.data.estimateForLabels(labels, config);
    if (labels.length === 0) {
      throw new ValidationError("没有可打印的标签");
    }
    const safeIndex = Math.min(Math.max(0, index), labels.length - 1);
    const label = labels[safeIndex]!;
    const preview = await this.buildPreviewItem(
      label,
      safeIndex,
      config,
      labels,
    );
    return {
      estimate,
      totalLabels: labels.length,
      templateId: config.templateId,
      labels: labels.slice(0, Math.min(20, labels.length)),
      preview,
    };
  }

  private async renderResolved(
    labels: LabelData[],
    estimate: LabelJobEstimate,
    config: LabelJobConfig,
  ): Promise<{
    html: string;
    estimate: LabelJobEstimate;
    pageWidthMm: number;
    pageHeightMm: number;
  }> {
    if (config.pageMode === "single_label") {
      const labelW =
        config.size.orientation === "landscape"
          ? config.size.heightMm
          : config.size.widthMm;
      const labelH =
        config.size.orientation === "landscape"
          ? config.size.widthMm
          : config.size.heightMm;
      const pages: string[] = [];
      for (const item of labels) {
        const { code128Svg, qrSvg } = await this.symbolsFor(
          item,
          config.language,
          config.layout,
        );
        const rendered = renderLabelHtml(
          item,
          config.size,
          code128Svg,
          qrSvg,
          config.language,
          config.layout,
        );
        pages.push(rendered.html);
      }
      return {
        html: renderMultiLabelDocument(pages, labelW, labelH),
        estimate,
        pageWidthMm: labelW,
        pageHeightMm: labelH,
      };
    }

    const sheet = await this.buildSheetDocument(labels, config);
    return {
      html: sheet.html,
      estimate,
      pageWidthMm: sheet.pageWidthMm,
      pageHeightMm: sheet.pageHeightMm,
    };
  }
}

export { mmToPt, parseLabelJobRequest };
