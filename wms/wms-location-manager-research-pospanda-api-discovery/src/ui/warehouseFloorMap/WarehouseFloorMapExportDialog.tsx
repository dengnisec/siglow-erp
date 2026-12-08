import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapExportPdfOptions,
  FloorMapExportPngOptions,
  PageOrientation,
  PageSize,
} from "../../services/warehouseFloorMap/types.js";
import type { WarehouseMapClient } from "../wmsApiClient.js";
import { userFacingError } from "../wmsApiClient.js";

interface WarehouseFloorMapExportDialogProps {
  warehouseId: number;
  source: "PUBLISHED" | "DRAFT";
  client: WarehouseMapClient;
  onClose: () => void;
  t: TFunction;
}

async function rasterizeSvgToPng(
  svg: string,
  width: number,
  height: number,
  scale: number,
  fileName: string,
): Promise<void> {
  if (typeof document === "undefined") return;
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to render layout image"));
    img.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  URL.revokeObjectURL(url);
  if (!ctx) return;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  await new Promise<void>((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve();
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(a.href);
      resolve();
    }, "image/png");
  });
}

export function WarehouseFloorMapExportDialog({
  warehouseId,
  source,
  client,
  onClose,
  t,
}: WarehouseFloorMapExportDialogProps) {
  const [format, setFormat] = useState<"png" | "pdf">("png");
  const [scale, setScale] = useState(1);
  const [includeBackground, setIncludeBackground] = useState(true);
  const [includeLegend, setIncludeLegend] = useState(true);
  const [includeStats, setIncludeStats] = useState(false);
  const [pageSize, setPageSize] = useState<PageSize>("A4");
  const [pageOrientation, setPageOrientation] = useState<PageOrientation>("landscape");
  const [multipage, setMultipage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const exportPng = async () => {
    if (!client.floorMapExportPngOptions) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const options: FloorMapExportPngOptions = {
      scale,
      includeBackground,
      includeLegend,
      includeStats,
      source,
    };
    const result = await client.floorMapExportPngOptions(warehouseId, options);
    if (!result.ok) {
      setBusy(false);
      setError(userFacingError(result));
      return;
    }
    try {
      await rasterizeSvgToPng(
        result.data.svg,
        result.data.width,
        result.data.height,
        result.data.suggestedScale,
        `warehouse-map-${warehouseId}.png`,
      );
      setSuccess(t("floorMap.exportDialog.pngDone"));
    } catch {
      setError(t("floorMap.exportDialog.failed"));
    } finally {
      setBusy(false);
    }
  };

  const exportPdf = async () => {
    if (!client.floorMapExportPdf) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const options: FloorMapExportPdfOptions = {
      pageSize,
      pageOrientation,
      tile: multipage,
      includeBackground,
      includeLegend,
      includeStats,
      source,
    };
    const result = await client.floorMapExportPdf(warehouseId, options);
    setBusy(false);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    if (result.data.cancelled) return;
    setSuccess(t("floorMap.exportDialog.pdfDone"));
  };

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.exportFullMap")}>
      <div className="floor-dialog">
        <h2>{t("floorMap.exportFullMap")}</h2>

        <div className="floor-diff-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={format === "png"}
            className={format === "png" ? "is-active" : ""}
            onClick={() => setFormat("png")}
          >
            PNG
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={format === "pdf"}
            className={format === "pdf" ? "is-active" : ""}
            onClick={() => setFormat("pdf")}
          >
            PDF
          </button>
        </div>

        <div className="floor-dialog__form">
          {format === "png" ? (
            <label>
              {t("floorMap.exportDialog.scale")}
              <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                <option value={1}>1×</option>
                <option value={2}>2×</option>
                <option value={4}>4×</option>
              </select>
            </label>
          ) : (
            <>
              <label>
                {t("floorMap.exportDialog.pageSize")}
                <select value={pageSize} onChange={(e) => setPageSize(e.target.value as PageSize)}>
                  <option value="A4">A4</option>
                  <option value="A3">A3</option>
                </select>
              </label>
              <label>
                {t("floorMap.exportDialog.orientation")}
                <select
                  value={pageOrientation}
                  onChange={(e) => setPageOrientation(e.target.value as PageOrientation)}
                >
                  <option value="landscape">{t("floorMap.exportDialog.landscape")}</option>
                  <option value="portrait">{t("floorMap.exportDialog.portrait")}</option>
                </select>
              </label>
              <label className="floor-dialog__checkbox">
                <input
                  type="checkbox"
                  checked={multipage}
                  onChange={(e) => setMultipage(e.target.checked)}
                />
                {t("floorMap.multipagePdf")}
              </label>
            </>
          )}

          <label className="floor-dialog__checkbox">
            <input
              type="checkbox"
              checked={includeBackground}
              onChange={(e) => setIncludeBackground(e.target.checked)}
            />
            {t("floorMap.exportDialog.includeBackground")}
          </label>
          <label className="floor-dialog__checkbox">
            <input
              type="checkbox"
              checked={includeLegend}
              onChange={(e) => setIncludeLegend(e.target.checked)}
            />
            {t("floorMap.exportDialog.includeLegend")}
          </label>
          <label className="floor-dialog__checkbox">
            <input
              type="checkbox"
              checked={includeStats}
              onChange={(e) => setIncludeStats(e.target.checked)}
            />
            {t("floorMap.exportDialog.includeStats")}
          </label>
        </div>

        {error ? (
          <p className="floor-dialog__error" role="alert">
            {error}
          </p>
        ) : null}
        {success ? <p className="floor-dialog__hint">{success}</p> : null}

        <div className="floor-dialog__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => void (format === "png" ? exportPng() : exportPdf())}
          >
            {busy ? t("floorMap.export.exporting") : t("floorMap.exportDialog.export")}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {t("floorMap.exportDialog.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
