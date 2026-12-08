import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { WarehouseMapBackgroundService } from "./WarehouseMapBackgroundService.js";
import { WarehouseFloorMapService } from "./WarehouseFloorMapService.js";
import { FloorMapBlockType, FloorMapStatus } from "./types.js";
import type {
  FloorMapExportOptions,
  FloorMapExportPdfOptions,
  FloorMapExportPngOptions,
  FloorMapOverviewData,
  FloorMapRackBlockView,
  FloorMapStatistics,
} from "./types.js";

/** @deprecated kept for source compatibility — prefer FloorMapExportOptions. */
export type ExportLayoutOptions = FloorMapExportOptions;

export interface ExportLayoutResult {
  svg: string;
  width: number;
  height: number;
  backgroundDataUrl: string | null;
}

export interface ExportLayoutPngBytesResult extends ExportLayoutResult {
  /** Scale factor the renderer should apply so the rasterized PNG stays within the maxEdgePx guard. */
  suggestedScale: number;
}

const DEFAULT_MAX_PNG_EDGE_PX = 8192;
const HARD_MAX_PNG_EDGE_PX = 16384;

const BLOCK_TYPE_COLORS: Record<string, string> = {
  [FloorMapBlockType.RACK]: "#4f8ef7",
  [FloorMapBlockType.ZONE]: "#9ca3af",
  [FloorMapBlockType.AISLE]: "#d1d5db",
  [FloorMapBlockType.PASSAGE]: "#e5e7eb",
  [FloorMapBlockType.WALL]: "#374151",
  [FloorMapBlockType.DOOR]: "#a16207",
  [FloorMapBlockType.COLUMN]: "#6b7280",
  [FloorMapBlockType.LABEL]: "transparent",
};

const STATUS_COLORS: Record<string, string> = {
  [FloorMapStatus.EMPTY]: "#e5e7eb",
  [FloorMapStatus.OCCUPIED]: "#4f8ef7",
  [FloorMapStatus.DISABLED]: "#9ca3af",
  [FloorMapStatus.COUNTING]: "#f59e0b",
  [FloorMapStatus.WARNING]: "#ef4444",
};

const MONOCHROME_COLOR = "#9ca3af";

/** Priority order used to pick one representative color for a rack block containing mixed-status cells. */
const STATUS_PRIORITY = [
  FloorMapStatus.WARNING,
  FloorMapStatus.COUNTING,
  FloorMapStatus.DISABLED,
  FloorMapStatus.OCCUPIED,
  FloorMapStatus.EMPTY,
] as const;

const PAGE_SIZES_PT: Record<"A4" | "A3", [number, number]> = {
  A4: [595.28, 841.89],
  A3: [841.89, 1190.55],
};

const MM_TO_PT = 2.834645669;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function dominantRackStatus(rack: FloorMapRackBlockView): string {
  const counts: Partial<Record<string, number>> = {};
  for (const cell of rack.cells) {
    counts[cell.floorStatus] = (counts[cell.floorStatus] ?? 0) + 1;
  }
  for (const status of STATUS_PRIORITY) {
    if ((counts[status] ?? 0) > 0) return status;
  }
  return FloorMapStatus.EMPTY;
}

function resolveColor(colorMode: FloorMapExportOptions["colorMode"], blockType: string, statusKey: string | null): string {
  if (colorMode === "monochrome") return MONOCHROME_COLOR;
  if (colorMode === "status" && statusKey) return STATUS_COLORS[statusKey] ?? MONOCHROME_COLOR;
  return BLOCK_TYPE_COLORS[blockType] ?? "#9ca3af";
}

/**
 * Stage 17.2/17.3: renders the current layout to an SVG string (dimensions +
 * shapes + labels + optional embedded background/legend/stats/scale) and to
 * a vector PDF (no screenshot — every rectangle/label is drawn from layout
 * geometry via pdf-lib). PNG rasterization stays in the renderer (canvas);
 * exportLayoutPngBytes returns the SVG payload plus a guarded suggested
 * scale for that purpose. This service never mutates the database.
 */
export class WarehouseMapExportService {
  private readonly floorMapService: WarehouseFloorMapService;
  private readonly backgrounds: WarehouseMapBackgroundService;

  constructor(db: SqliteDatabase, backgroundsDir: string) {
    this.floorMapService = new WarehouseFloorMapService(db);
    this.backgrounds = new WarehouseMapBackgroundService(db, backgroundsDir);
  }

  exportLayoutPng(warehouseId: number, options: FloorMapExportOptions = {}): ExportLayoutResult {
    // Same SVG payload as exportLayoutSvg; kept as a distinct method name so
    // the IPC surface can evolve to real PNG bytes later without a rename.
    return this.exportLayoutSvg(warehouseId, options);
  }

  /** Stage 17.3: guards against runaway raster sizes; actual rasterization happens in the renderer. */
  exportLayoutPngBytes(
    warehouseId: number,
    options: FloorMapExportPngOptions = {},
  ): ExportLayoutPngBytesResult {
    const maxEdge = options.maxEdgePx ?? DEFAULT_MAX_PNG_EDGE_PX;
    if (!Number.isFinite(maxEdge) || maxEdge <= 0) {
      throw new ValidationError("maxEdgePx must be a positive number");
    }
    if (maxEdge > HARD_MAX_PNG_EDGE_PX) {
      throw new ValidationError(`maxEdgePx must not exceed ${HARD_MAX_PNG_EDGE_PX}`);
    }

    const base = this.exportLayoutSvg(warehouseId, options);
    const scale = options.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new ValidationError("scale must be a positive number");
    }
    const requestedWidth = base.width * scale;
    const requestedHeight = base.height * scale;
    if (requestedWidth > maxEdge || requestedHeight > maxEdge) {
      throw new ValidationError(
        `Requested PNG size ${Math.round(requestedWidth)}x${Math.round(requestedHeight)}px exceeds the ${maxEdge}px edge guard`,
      );
    }

    const suggestedScale = Math.min(scale, maxEdge / Math.max(base.width, base.height));
    return { ...base, suggestedScale };
  }

  exportLayoutSvg(warehouseId: number, options: FloorMapExportOptions = {}): ExportLayoutResult {
    const id = validatePositiveInt("warehouseId", warehouseId);
    const overview = this.loadOverview(id, options.source);
    const { canvasWidth, canvasHeight } = this.requireLayout(overview);

    let backgroundDataUrl: string | null = null;
    const parts: string[] = [];
    parts.push(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}" viewBox="0 0 ${canvasWidth} ${canvasHeight}">`,
    );
    parts.push(`<rect x="0" y="0" width="${canvasWidth}" height="${canvasHeight}" fill="#ffffff" />`);

    const includeBackground = options.includeBackground !== false;
    if (
      includeBackground &&
      overview.layout &&
      overview.layout.backgroundId !== null &&
      overview.layout.backgroundVisible
    ) {
      try {
        backgroundDataUrl = this.backgrounds.getBackgroundDataUrl(overview.layout.backgroundId);
        const bw = overview.layout.backgroundWidth ?? canvasWidth;
        const bh = overview.layout.backgroundHeight ?? canvasHeight;
        parts.push(
          `<image x="${overview.layout.backgroundX}" y="${overview.layout.backgroundY}" width="${bw}" height="${bh}" opacity="${overview.layout.backgroundOpacity}" href="${backgroundDataUrl}" />`,
        );
      } catch {
        backgroundDataUrl = null;
      }
    }

    if (options.title) {
      parts.push(
        `<text x="8" y="16" font-size="14" font-weight="bold" fill="#111827">${escapeXml(options.title)}</text>`,
      );
    }

    const colorMode = options.colorMode ?? "blockType";
    for (const block of overview.otherBlocks) {
      parts.push(
        this.renderBlockRect(
          block.x,
          block.y,
          block.width,
          block.height,
          block.rotation,
          this.resolveLabel(block.label, block.blockCode, options.includeCodes),
          resolveColor(colorMode, block.blockType, null),
        ),
      );
    }
    for (const rack of overview.racks) {
      const statusKey = colorMode === "status" ? dominantRackStatus(rack) : null;
      parts.push(
        this.renderBlockRect(
          rack.block.x,
          rack.block.y,
          rack.block.width,
          rack.block.height,
          rack.block.rotation,
          this.resolveLabel(rack.block.label, rack.block.blockCode, options.includeCodes),
          resolveColor(colorMode, FloorMapBlockType.RACK, statusKey),
        ),
      );
    }

    if (options.includeScale && overview.layout?.unitsPerMeter) {
      parts.push(this.renderScaleBar(overview.layout.unitsPerMeter, canvasWidth, canvasHeight));
    }
    if (options.includeStats) {
      parts.push(this.renderStats(overview.stats, canvasHeight));
    }
    if (options.includeLegend) {
      parts.push(this.renderLegend(colorMode, canvasHeight));
    }

    parts.push(`</svg>`);
    return {
      svg: parts.join(""),
      width: canvasWidth,
      height: canvasHeight,
      backgroundDataUrl,
    };
  }

  /**
   * Stage 17.3: vector PDF export — every shape is drawn from layout
   * geometry (no screenshot/rasterization). Supports A4/A3, portrait or
   * landscape, and multi-page tiling with page numbers when the layout does
   * not fit on a single sheet.
   */
  async exportLayoutPdf(warehouseId: number, options: FloorMapExportPdfOptions = {}): Promise<Uint8Array> {
    const id = validatePositiveInt("warehouseId", warehouseId);
    const overview = this.loadOverview(id, options.source);
    const { canvasWidth, canvasHeight } = this.requireLayout(overview);

    const pageSize = options.pageSize ?? "A4";
    const orientation = options.pageOrientation ?? "landscape";
    const marginMm = options.marginMm ?? 10;
    const overlapMm = options.overlapMm ?? 10;
    if (marginMm < 0) throw new ValidationError("marginMm must not be negative");
    if (overlapMm < 0) throw new ValidationError("overlapMm must not be negative");

    const [baseWidthPt, baseHeightPt] = PAGE_SIZES_PT[pageSize];
    const pageWidthPt = orientation === "landscape" ? Math.max(baseWidthPt, baseHeightPt) : Math.min(baseWidthPt, baseHeightPt);
    const pageHeightPt = orientation === "landscape" ? Math.min(baseWidthPt, baseHeightPt) : Math.max(baseWidthPt, baseHeightPt);

    const marginPt = marginMm * MM_TO_PT;
    const overlapPt = overlapMm * MM_TO_PT;
    const titleReservePt = options.title ? 24 : 0;
    const footerReservePt = options.includeLegend || options.includeStats || options.includeScale ? 40 : 0;

    const drawableWidthPt = pageWidthPt - marginPt * 2;
    const drawableHeightPt = pageHeightPt - marginPt * 2 - titleReservePt - footerReservePt;
    if (drawableWidthPt <= 0 || drawableHeightPt <= 0) {
      throw new ValidationError("Margins leave no room to draw the layout on the selected page size");
    }

    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const shouldTile = options.tile === true;
    const colorMode = options.colorMode ?? "blockType";

    if (!shouldTile) {
      const scale = Math.min(drawableWidthPt / canvasWidth, drawableHeightPt / canvasHeight);
      const page = pdfDoc.addPage([pageWidthPt, pageHeightPt]);
      this.drawPdfPage({
        page,
        font,
        boldFont,
        overview,
        options,
        colorMode,
        scale,
        offsetXCanvas: 0,
        offsetYCanvas: 0,
        marginPt,
        titleReservePt,
        footerReservePt,
        pageWidthPt,
        pageHeightPt,
        pageIndex: 1,
        pageCount: 1,
      });
    } else {
      // Fit the full canvas width onto one page-width and tile vertically as many pages as needed.
      const scale = drawableWidthPt / canvasWidth;
      const tileWidthCanvas = drawableWidthPt / scale;
      const tileHeightCanvas = drawableHeightPt / scale;
      const overlapCanvas = overlapPt / scale;
      const strideX = Math.max(tileWidthCanvas - overlapCanvas, 1);
      const strideY = Math.max(tileHeightCanvas - overlapCanvas, 1);
      const cols = Math.max(1, Math.ceil((canvasWidth - overlapCanvas) / strideX) || 1);
      const rows = Math.max(1, Math.ceil((canvasHeight - overlapCanvas) / strideY) || 1);
      const pageCount = cols * rows;

      let pageIndex = 0;
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          pageIndex += 1;
          const page = pdfDoc.addPage([pageWidthPt, pageHeightPt]);
          this.drawPdfPage({
            page,
            font,
            boldFont,
            overview,
            options,
            colorMode,
            scale,
            offsetXCanvas: col * strideX,
            offsetYCanvas: row * strideY,
            marginPt,
            titleReservePt,
            footerReservePt,
            pageWidthPt,
            pageHeightPt,
            pageIndex,
            pageCount,
          });
        }
      }
    }

    return pdfDoc.save();
  }

  private drawPdfPage(args: {
    page: PDFPage;
    font: PDFFont;
    boldFont: PDFFont;
    overview: FloorMapOverviewData;
    options: FloorMapExportPdfOptions;
    colorMode: FloorMapExportOptions["colorMode"];
    scale: number;
    offsetXCanvas: number;
    offsetYCanvas: number;
    marginPt: number;
    titleReservePt: number;
    footerReservePt: number;
    pageWidthPt: number;
    pageHeightPt: number;
    pageIndex: number;
    pageCount: number;
  }): void {
    const {
      page,
      font,
      boldFont,
      overview,
      options,
      colorMode,
      scale,
      offsetXCanvas,
      offsetYCanvas,
      marginPt,
      titleReservePt,
      footerReservePt,
      pageWidthPt,
      pageHeightPt,
      pageIndex,
      pageCount,
    } = args;

    const contentTopPt = pageHeightPt - marginPt - titleReservePt;
    const toPdfPoint = (cx: number, cy: number): { x: number; y: number } => ({
      x: marginPt + (cx - offsetXCanvas) * scale,
      y: contentTopPt - (cy - offsetYCanvas) * scale,
    });

    if (options.title) {
      page.drawText(options.title, {
        x: marginPt,
        y: pageHeightPt - marginPt - 14,
        size: 14,
        font: boldFont,
        color: rgb(0.07, 0.09, 0.15),
      });
    }

    const drawBlock = (
      blockType: string,
      x: number,
      y: number,
      width: number,
      height: number,
      label: string | null,
      statusKey: string | null,
    ): void => {
      const topLeft = toPdfPoint(x, y);
      const w = width * scale;
      const h = height * scale;
      const colorHex = resolveColor(colorMode, blockType, statusKey);
      const [r, g, b] = hexToRgb01(colorHex);
      page.drawRectangle({
        x: topLeft.x,
        y: topLeft.y - h,
        width: w,
        height: h,
        color: rgb(r, g, b),
        borderColor: rgb(0.12, 0.16, 0.22),
        borderWidth: 0.75,
      });
      if (label) {
        const fontSize = 7;
        page.drawText(label, {
          x: topLeft.x + Math.max(2, w / 2 - (label.length * fontSize) / 4),
          y: topLeft.y - h / 2 - fontSize / 2,
          size: fontSize,
          font,
          color: rgb(0.07, 0.09, 0.15),
        });
      }
    };

    for (const block of overview.otherBlocks) {
      drawBlock(
        block.blockType,
        block.x,
        block.y,
        block.width,
        block.height,
        this.resolveLabel(block.label, block.blockCode, options.includeCodes),
        null,
      );
    }
    for (const rack of overview.racks) {
      const statusKey = colorMode === "status" ? dominantRackStatus(rack) : null;
      drawBlock(
        FloorMapBlockType.RACK,
        rack.block.x,
        rack.block.y,
        rack.block.width,
        rack.block.height,
        this.resolveLabel(rack.block.label, rack.block.blockCode, options.includeCodes),
        statusKey,
      );
    }

    if (options.includeStats || options.includeLegend) {
      const footerY = marginPt + footerReservePt - 12;
      let footerText = "";
      if (options.includeStats) {
        const s = overview.stats;
        footerText += `Total ${s.totalLocations} · Empty ${s.empty} · Occupied ${s.occupied} · Warning ${s.warning}  `;
      }
      if (options.includeLegend) {
        footerText += colorMode === "status" ? "Legend: status colors" : "Legend: block type colors";
      }
      if (footerText) {
        page.drawText(footerText.trim(), {
          x: marginPt,
          y: footerY,
          size: 8,
          font,
          color: rgb(0.3, 0.33, 0.38),
        });
      }
    }

    const footer = `Page ${pageIndex} of ${pageCount}`;
    page.drawText(footer, {
      x: pageWidthPt - marginPt - footer.length * 4.5,
      y: marginPt / 2,
      size: 8,
      font,
      color: rgb(0.4, 0.4, 0.4),
    });
  }

  private resolveLabel(label: string | null, blockCode: string | null, includeCodes?: boolean): string | null {
    if (includeCodes && blockCode) {
      return label && label !== blockCode ? `${label} (${blockCode})` : blockCode;
    }
    return label ?? blockCode;
  }

  private renderBlockRect(
    x: number,
    y: number,
    width: number,
    height: number,
    rotation: number,
    label: string | null,
    fill: string,
  ): string {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const transform = rotation ? ` transform="rotate(${rotation} ${cx} ${cy})"` : "";
    const rect = `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}" stroke="#1f2937" stroke-width="1"${transform} />`;
    if (!label) return rect;
    const text = `<text x="${cx}" y="${cy}" font-size="10" text-anchor="middle" dominant-baseline="middle" fill="#111827"${transform}>${escapeXml(label)}</text>`;
    return rect + text;
  }

  private renderScaleBar(unitsPerMeter: number, canvasWidth: number, canvasHeight: number): string {
    const barLength = unitsPerMeter;
    const x = Math.max(8, canvasWidth - barLength - 16);
    const y = canvasHeight - 16;
    return (
      `<g id="scale-bar">` +
      `<line x1="${x}" y1="${y}" x2="${x + barLength}" y2="${y}" stroke="#111827" stroke-width="2" />` +
      `<text x="${x + barLength / 2}" y="${y - 4}" font-size="10" text-anchor="middle" fill="#111827">1 m</text>` +
      `</g>`
    );
  }

  private renderStats(stats: FloorMapStatistics, canvasHeight: number): string {
    const y = canvasHeight - 4;
    const text = `Total ${stats.totalLocations} · Empty ${stats.empty} · Occupied ${stats.occupied} · Disabled ${stats.disabled} · Counting ${stats.counting} · Warning ${stats.warning}`;
    return `<text id="stats" x="8" y="${y}" font-size="9" fill="#374151">${escapeXml(text)}</text>`;
  }

  private renderLegend(colorMode: FloorMapExportOptions["colorMode"], canvasHeight: number): string {
    const entries: Array<[string, string]> =
      colorMode === "status"
        ? [
            [FloorMapStatus.EMPTY, "Empty"],
            [FloorMapStatus.OCCUPIED, "Occupied"],
            [FloorMapStatus.DISABLED, "Disabled"],
            [FloorMapStatus.COUNTING, "Counting"],
            [FloorMapStatus.WARNING, "Warning"],
          ]
        : [
            [FloorMapBlockType.RACK, "Rack"],
            [FloorMapBlockType.PASSAGE, "Passage"],
            [FloorMapBlockType.WALL, "Wall"],
            [FloorMapBlockType.DOOR, "Door"],
          ];
    const colorMap = colorMode === "status" ? STATUS_COLORS : BLOCK_TYPE_COLORS;
    const startY = canvasHeight - 16 - entries.length * 14;
    const items = entries
      .map(([key, label], index) => {
        const y = startY + index * 14;
        const color = colorMap[key as string] ?? MONOCHROME_COLOR;
        return (
          `<rect x="8" y="${y}" width="10" height="10" fill="${color}" stroke="#1f2937" stroke-width="0.5" />` +
          `<text x="22" y="${y + 9}" font-size="9" fill="#111827">${escapeXml(label)}</text>`
        );
      })
      .join("");
    return `<g id="legend">${items}</g>`;
  }

  private loadOverview(warehouseId: number, source?: "PUBLISHED" | "DRAFT"): FloorMapOverviewData {
    return source === "DRAFT"
      ? this.floorMapService.getDraftOverview(warehouseId)
      : this.floorMapService.getOverviewData(warehouseId);
  }

  private requireLayout(overview: FloorMapOverviewData): { canvasWidth: number; canvasHeight: number } {
    if (!overview.layout) {
      throw new NotFoundError(`No layout exists for this warehouse`);
    }
    const { canvasWidth, canvasHeight } = overview.layout;
    if (canvasWidth <= 0 || canvasHeight <= 0) {
      throw new ValidationError("Layout has an invalid canvas size");
    }
    return { canvasWidth, canvasHeight };
  }
}

function hexToRgb01(hex: string): [number, number, number] {
  if (hex === "transparent") return [1, 1, 1];
  const clean = hex.replace("#", "");
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;
  return [r, g, b];
}
