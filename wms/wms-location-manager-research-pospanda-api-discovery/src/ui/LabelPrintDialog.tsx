import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { BUILTIN_LABEL_SIZES_MM } from "../services/printing/printConstants.js";
import {
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  SHEET_GRID_PRESETS,
  type A4LayoutConfig,
  type LabelElementId,
  type LabelElementPosition,
  type LabelJobEstimate,
  type LabelJobRequest,
  type LabelKind,
  type LabelLayoutOptions,
  type LabelOrientation,
  type LabelPreviewItem,
  type PrintPageMode,
} from "../services/printing/labelTypes.js";
import { SHEET_PAPER_SIZES_MM, type SheetPaperId } from "../services/printing/printConstants.js";
import { computeSheetLabelSize } from "../services/printing/labelValidation.js";
import {
  DEFAULT_ELEMENT_FONT_PT,
  type LabelTextElementId,
} from "../services/printing/labelFit.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";
import { useInventoryChanged } from "./useInventoryChanged";
import { LabelDragPreview } from "./LabelDragPreview.js";
import { SheetGridPreview } from "./SheetGridPreview.js";

export type LabelPrintSource =
  | { mode: "location_ids"; locationIds: number[] }
  | { mode: "product_ids"; productIds: number[] }
  | {
      mode: "range";
      warehouseId: number;
      aisleStart?: string;
      aisleEnd?: string;
      zoneStart?: number;
      zoneEnd?: number;
    };

interface LabelPrintDialogProps {
  open: boolean;
  onClose: () => void;
  source: LabelPrintSource;
  client?: WarehouseMapClient;
  defaultKind?: LabelKind;
}

type JobState =
  | "idle"
  | "estimating"
  | "previewing"
  | "generating_pdf"
  | "printing"
  | "success"
  | "cancelled"
  | "error";

const LAYOUT_STORAGE_KEY = "wms.labelLayout.v3";
const SHEET_STORAGE_KEY = "wms.sheetLayout.v1";

function loadStoredLayout(): LabelLayoutOptions {
  try {
    const raw =
      localStorage.getItem(LAYOUT_STORAGE_KEY) ??
      localStorage.getItem("wms.labelLayout.v2") ??
      localStorage.getItem("wms.labelLayout.v1");
    if (!raw) return { ...DEFAULT_LABEL_LAYOUT_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<LabelLayoutOptions>;
    return {
      ...DEFAULT_LABEL_LAYOUT_OPTIONS,
      ...parsed,
      positions:
        parsed.positions && typeof parsed.positions === "object"
          ? parsed.positions
          : {},
      fontSizes:
        parsed.fontSizes && typeof parsed.fontSizes === "object"
          ? parsed.fontSizes
          : {},
      qrSizeMm:
        typeof parsed.qrSizeMm === "number"
          ? parsed.qrSizeMm
          : DEFAULT_LABEL_LAYOUT_OPTIONS.qrSizeMm,
      code128HeightMm:
        typeof parsed.code128HeightMm === "number"
          ? parsed.code128HeightMm
          : DEFAULT_LABEL_LAYOUT_OPTIONS.code128HeightMm,
    };
  } catch {
    return { ...DEFAULT_LABEL_LAYOUT_OPTIONS };
  }
}

function saveStoredLayout(layout: LabelLayoutOptions): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* ignore */
  }
}

function loadStoredSheet(): A4LayoutConfig {
  try {
    const raw = localStorage.getItem(SHEET_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHEET_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<A4LayoutConfig>;
    return { ...DEFAULT_SHEET_LAYOUT, ...parsed };
  } catch {
    return { ...DEFAULT_SHEET_LAYOUT };
  }
}

function saveStoredSheet(sheet: A4LayoutConfig): void {
  try {
    localStorage.setItem(SHEET_STORAGE_KEY, JSON.stringify(sheet));
  } catch {
    /* ignore */
  }
}
export function LabelPrintDialog({
  open,
  onClose,
  source,
  client,
  defaultKind = "location",
}: LabelPrintDialogProps) {
  const { t, language } = useTranslation();
  const api = useMemo(
    () => client ?? getWarehouseMapClient(),
    [client],
  );
  const [labelKind, setLabelKind] = useState<LabelKind>(defaultKind);
  const [pageMode, setPageMode] = useState<PrintPageMode>("single_label");
  const [sizeId, setSizeId] = useState<string>("100x50");
  const [customW, setCustomW] = useState(100);
  const [customH, setCustomH] = useState(50);
  const [useCustom, setUseCustom] = useState(false);
  const [orientation, setOrientation] =
    useState<LabelOrientation>("portrait");
  const [marginMm, setMarginMm] = useState(2);
  const [sheet, setSheet] = useState<A4LayoutConfig>(loadStoredSheet);
  const [layout, setLayout] = useState<LabelLayoutOptions>(loadStoredLayout);
  const [estimate, setEstimate] = useState<LabelJobEstimate | null>(null);
  const [preview, setPreview] = useState<LabelPreviewItem | null>(null);
  const [total, setTotal] = useState(0);
  const [index, setIndex] = useState(0);
  const [state, setState] = useState<JobState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [editLayout, setEditLayout] = useState(false);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useInventoryChanged(() => {
    if (!open) return;
    setEstimate(null);
    setPreview(null);
    setTotal(0);
    setIndex(0);
    setStale(true);
    setState("idle");
    setMessage(t("inventory.staleLabels"));
  });

  useEffect(() => {
    if (open) {
      setLabelKind(defaultKind);
      setIndex(0);
      setEstimate(null);
      setPreview(null);
      setMessage(null);
      setStale(false);
      setState("idle");
    }
  }, [open, defaultKind, source]);

  const buildRequest = useCallback((): LabelJobRequest => {
    const size = BUILTIN_LABEL_SIZES_MM.find((s) => s.id === sizeId);
    let widthMm = useCustom ? customW : (size?.widthMm ?? 100);
    let heightMm = useCustom ? customH : (size?.heightMm ?? 50);
    if (pageMode === "a4_sheet") {
      try {
        const computed = computeSheetLabelSize(sheet);
        widthMm = computed.widthMm;
        heightMm = computed.heightMm;
      } catch {
        /* server will validate */
      }
    }
    const selection =
      source.mode === "location_ids"
        ? { locationIds: source.locationIds }
        : source.mode === "product_ids"
          ? { productIds: source.productIds }
          : {
              warehouseId: source.warehouseId,
              ...(source.aisleStart && source.aisleEnd
                ? { aisleStart: source.aisleStart, aisleEnd: source.aisleEnd }
                : {}),
              ...(source.zoneStart !== undefined && source.zoneEnd !== undefined
                ? { zoneStart: source.zoneStart, zoneEnd: source.zoneEnd }
                : {}),
            };
    return {
      labelKind: source.mode === "product_ids" ? "product_location" : labelKind,
      pageMode,
      widthMm,
      heightMm,
      orientation: pageMode === "a4_sheet" ? "portrait" : orientation,
      marginMm,
      selection,
      layout,
      language,
      ...(pageMode === "a4_sheet" ? { a4: sheet } : {}),
    };
  }, [
    customH,
    customW,
    labelKind,
    language,
    layout,
    marginMm,
    orientation,
    pageMode,
    sheet,
    sizeId,
    source,
    useCustom,
  ]);

  const updateSheet = useCallback((patch: Partial<A4LayoutConfig>) => {
    setSheet((prev) => {
      const next = { ...prev, ...patch };
      const perPage = Math.max(1, next.cols * next.rows);
      if (next.startOffset >= perPage) {
        next.startOffset = Math.max(0, perPage - 1);
      }
      saveStoredSheet(next);
      return next;
    });
  }, []);

  const updateLayout = useCallback(
    (patch: Partial<LabelLayoutOptions>) => {
      setLayout((prev) => {
        const next = { ...prev, ...patch };
        saveStoredLayout(next);
        return next;
      });
    },
    [],
  );

  const updatePositions = useCallback(
    (positions: Partial<Record<LabelElementId, LabelElementPosition>>) => {
      updateLayout({ positions });
    },
    [updateLayout],
  );

  const resetPositions = useCallback(() => {
    updateLayout({ positions: {} });
  }, [updateLayout]);

  const resetFonts = useCallback(() => {
    updateLayout({
      fontSizes: {},
      qrSizeMm: DEFAULT_LABEL_LAYOUT_OPTIONS.qrSizeMm,
      code128HeightMm: DEFAULT_LABEL_LAYOUT_OPTIONS.code128HeightMm,
      fontScale: 1,
    });
  }, [updateLayout]);

  const setElementFont = useCallback(
    (id: LabelTextElementId, pt: number) => {
      updateLayout({
        fontSizes: {
          ...DEFAULT_ELEMENT_FONT_PT,
          ...layout.fontSizes,
          [id]: Math.min(48, Math.max(4, pt)),
        },
      });
    },
    [layout.fontSizes, updateLayout],
  );

  const textFontFields = useMemo(() => {
    if (labelKind === "location") {
      return [
        ["warehouse", "print.fontWarehouse", layout.showWarehouse],
        ["code", "print.fontLocationCode", true],
        ["meta", "print.fontMeta", layout.showMeta],
      ] as const;
    }
    return [
      ["ref", "print.fontRef", true],
      ["name", "print.fontName", layout.showProductName],
      ["barcodeText", "print.fontBarcodeText", layout.showBarcodeText],
      ["loc", "print.fontLoc", true],
      ["qtyBatch", "print.fontQtyBatch", layout.showQtyBatch],
    ] as const;
  }, [labelKind, layout]);

  const sheetLabelSize = useMemo(() => {
    try {
      return computeSheetLabelSize(sheet);
    } catch {
      return null;
    }
  }, [sheet]);

  const labelSizeMm = useMemo(() => {
    if (pageMode === "a4_sheet" && sheetLabelSize) {
      return {
        widthMm: sheetLabelSize.widthMm,
        heightMm: sheetLabelSize.heightMm,
      };
    }
    const size = BUILTIN_LABEL_SIZES_MM.find((s) => s.id === sizeId);
    return {
      widthMm: useCustom ? customW : (size?.widthMm ?? 100),
      heightMm: useCustom ? customH : (size?.heightMm ?? 50),
    };
  }, [customH, customW, pageMode, sheetLabelSize, sizeId, useCustom]);

  const previewSize = useMemo(() => {
    if (pageMode === "a4_sheet") return labelSizeMm;
    if (orientation === "landscape") {
      return {
        widthMm: labelSizeMm.heightMm,
        heightMm: labelSizeMm.widthMm,
      };
    }
    return labelSizeMm;
  }, [labelSizeMm, orientation, pageMode]);

  const busy =
    state === "estimating" ||
    state === "previewing" ||
    state === "generating_pdf" ||
    state === "printing";

  const refreshEstimateAndPreview = useCallback(
    async (previewIndex = 0) => {
      const requestId = ++seqRef.current;
      setState("estimating");
      setMessage(null);
      try {
        const request = buildRequest();
        const est = await api.estimateLabels(request);
        if (requestId !== seqRef.current || !mountedRef.current) return;
        if (!est.ok) {
          setState("error");
          setMessage(userFacingError(est));
          return;
        }
        setEstimate(est.data);
        setStale(false);
        setState("previewing");
        const prev = await api.previewLabels(request, previewIndex);
        if (requestId !== seqRef.current || !mountedRef.current) return;
        if (!prev.ok) {
          setState("error");
          setMessage(userFacingError(prev));
          return;
        }
        setTotal(prev.data.totalLabels);
        setPreview(prev.data.preview);
        setIndex(prev.data.preview.index);
        setState("idle");
      } catch {
        if (requestId === seqRef.current && mountedRef.current) {
          setState("error");
          setMessage(t("print.previewFailed"));
        }
      }
    },
    [api, buildRequest, t],
  );

  useEffect(() => {
    if (!open) return;
    void refreshEstimateAndPreview(index);
  }, [open, index, refreshEstimateAndPreview]);

  const exportPdf = async () => {
    if (busy || stale) return;
    const requestId = ++seqRef.current;
    setState("generating_pdf");
    setMessage(null);
    try {
      const res = await api.exportLabelsPdf(buildRequest());
      if (requestId !== seqRef.current || !mountedRef.current) return;
      if (!res.ok) {
        setState("error");
        setMessage(userFacingError(res));
        return;
      }
      if (res.data.cancelled) {
        setState("cancelled");
        setMessage(null);
        return;
      }
      setState("success");
      setMessage(t("print.pdfDone"));
    } catch {
      if (requestId === seqRef.current && mountedRef.current) {
        setState("error");
        setMessage(t("print.pdfFailed"));
      }
    }
  };

  const print = async () => {
    if (busy || stale) return;
    const requestId = ++seqRef.current;
    setState("printing");
    setMessage(null);
    try {
      const res = await api.printLabels(buildRequest());
      if (requestId !== seqRef.current || !mountedRef.current) return;
      if (!res.ok) {
        setState("error");
        setMessage(userFacingError(res));
        return;
      }
      if (res.data.cancelled) {
        setState("cancelled");
        setMessage(null);
        return;
      }
      setState("success");
      setMessage(t("print.printSent"));
    } catch {
      if (requestId === seqRef.current && mountedRef.current) {
        setState("error");
        setMessage(t("print.printFailed"));
      }
    }
  };

  if (!open) return null;

  const productIdsLocked = source.mode === "product_ids";

  return (
    <div className="label-dialog" role="dialog" aria-modal="true" aria-label={t("print.title")}>
      <div className="label-dialog__panel">
        <header className="label-dialog__header">
          <h2>{t("print.title")}</h2>
          <button type="button" onClick={onClose} disabled={busy}>
            {t("print.close")}
          </button>
        </header>

        <div className="label-dialog__controls">
          <label>
            {t("print.labelType")}
            <select
              value={productIdsLocked ? "product_location" : labelKind}
              disabled={busy || productIdsLocked}
              onChange={(e) => setLabelKind(e.target.value as LabelKind)}
            >
              <option value="location">{t("print.locationLabel")}</option>
              <option value="product_location">{t("print.productLocationLabel")}</option>
            </select>
          </label>
        </div>

        <fieldset className="label-dialog__paper" disabled={busy}>
          <legend>{t("print.paperType")}</legend>
          <div className="label-dialog__paper-cards">
            <button
              type="button"
              className={`label-paper-card${
                pageMode === "single_label" ? " is-active" : ""
              }`}
              onClick={() => setPageMode("single_label")}
            >
              <strong>{t("print.rollPaper")}</strong>
              <span>{t("print.rollPaperHint")}</span>
            </button>
            <button
              type="button"
              className={`label-paper-card${
                pageMode === "a4_sheet" ? " is-active" : ""
              }`}
              onClick={() => setPageMode("a4_sheet")}
            >
              <strong>{t("print.sheetPaper")}</strong>
              <span>{t("print.sheetPaperHint")}</span>
            </button>
          </div>
        </fieldset>

        <div className="label-dialog__controls">
          {pageMode === "single_label" ? (
            <>
              <label>
                {t("print.size")}
                <select
                  value={useCustom ? "custom" : sizeId}
                  disabled={busy}
                  onChange={(e) => {
                    if (e.target.value === "custom") {
                      setUseCustom(true);
                    } else {
                      setUseCustom(false);
                      setSizeId(e.target.value);
                    }
                  }}
                >
                  {BUILTIN_LABEL_SIZES_MM.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                  <option value="custom">{t("print.custom")}</option>
                </select>
              </label>
              {useCustom ? (
                <>
                  <label>
                    {t("print.widthMm")}
                    <input
                      type="number"
                      value={customW}
                      disabled={busy}
                      onChange={(e) => setCustomW(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    {t("print.heightMm")}
                    <input
                      type="number"
                      value={customH}
                      disabled={busy}
                      onChange={(e) => setCustomH(Number(e.target.value))}
                    />
                  </label>
                </>
              ) : null}
              <label>
                {t("print.orientation")}
                <select
                  value={orientation}
                  disabled={busy}
                  onChange={(e) =>
                    setOrientation(e.target.value as LabelOrientation)
                  }
                >
                  <option value="portrait">{t("print.portrait")}</option>
                  <option value="landscape">{t("print.landscape")}</option>
                </select>
              </label>
              <label>
                {t("print.marginMm")}
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={marginMm}
                  disabled={busy}
                  onChange={(e) => setMarginMm(Number(e.target.value))}
                />
              </label>
            </>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshEstimateAndPreview(0)}
          >
            {t("print.refreshPreview")}
          </button>
        </div>

        {pageMode === "a4_sheet" ? (
          <div className="label-dialog__sheet">
            <fieldset className="label-dialog__layout" disabled={busy}>
              <legend>{t("print.sheetAdvanced")}</legend>
              <div className="label-dialog__layout-row">
                <span className="label-dialog__presets-label">
                  {t("print.sheetGrid")}
                </span>
                <div className="label-dialog__presets">
                  {SHEET_GRID_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className={`label-grid-preset${
                        sheet.cols === preset.cols && sheet.rows === preset.rows
                          ? " is-active"
                          : ""
                      }`}
                      onClick={() =>
                        updateSheet({ cols: preset.cols, rows: preset.rows })
                      }
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="label-dialog__layout-row">
                <label>
                  {t("print.sheetCols")}
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={sheet.cols}
                    onChange={(e) =>
                      updateSheet({
                        cols: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                      })
                    }
                  />
                </label>
                <label>
                  {t("print.sheetRows")}
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={sheet.rows}
                    onChange={(e) =>
                      updateSheet({
                        rows: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                      })
                    }
                  />
                </label>
                <label>
                  {t("print.startOffset")}
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, sheet.cols * sheet.rows - 1)}
                    value={sheet.startOffset}
                    onChange={(e) =>
                      updateSheet({
                        startOffset: Math.max(
                          0,
                          Math.floor(Number(e.target.value) || 0),
                        ),
                      })
                    }
                  />
                </label>
              </div>
              <p className="muted">
                {sheetLabelSize
                  ? t("print.sheetComputedSize", {
                      cols: sheetLabelSize.cols,
                      rows: sheetLabelSize.rows,
                      total: sheetLabelSize.perPage,
                      width: sheetLabelSize.widthMm.toFixed(1),
                      height: sheetLabelSize.heightMm.toFixed(1),
                    })
                  : t("print.sheetFitError")}
              </p>
              <div className="label-dialog__layout-row">
                <label>
                  {t("print.paperSize")}
                  <select
                    value={sheet.paperId}
                    onChange={(e) =>
                      updateSheet({ paperId: e.target.value as SheetPaperId })
                    }
                  >
                    {(Object.keys(SHEET_PAPER_SIZES_MM) as SheetPaperId[]).map(
                      (id) => (
                        <option key={id} value={id}>
                          {SHEET_PAPER_SIZES_MM[id].label}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  {t("print.orientation")}
                  <select
                    value={sheet.paperOrientation}
                    onChange={(e) =>
                      updateSheet({
                        paperOrientation: e.target.value as LabelOrientation,
                      })
                    }
                  >
                    <option value="portrait">{t("print.portrait")}</option>
                    <option value="landscape">{t("print.landscape")}</option>
                  </select>
                </label>
              </div>
              <div className="label-dialog__layout-row">
                <label>
                  {t("print.marginTop")}
                  <input
                    type="number"
                    min={0}
                    max={80}
                    step={0.5}
                    value={sheet.topMarginMm}
                    onChange={(e) =>
                      updateSheet({ topMarginMm: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  {t("print.marginBottom")}
                  <input
                    type="number"
                    min={0}
                    max={80}
                    step={0.5}
                    value={sheet.bottomMarginMm}
                    onChange={(e) =>
                      updateSheet({ bottomMarginMm: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  {t("print.marginLeft")}
                  <input
                    type="number"
                    min={0}
                    max={80}
                    step={0.5}
                    value={sheet.leftMarginMm}
                    onChange={(e) =>
                      updateSheet({ leftMarginMm: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  {t("print.marginRight")}
                  <input
                    type="number"
                    min={0}
                    max={80}
                    step={0.5}
                    value={sheet.rightMarginMm}
                    onChange={(e) =>
                      updateSheet({ rightMarginMm: Number(e.target.value) })
                    }
                  />
                </label>
              </div>
              <div className="label-dialog__layout-row">
                <label>
                  {t("print.gapRow")}
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={sheet.gapYMm}
                    onChange={(e) =>
                      updateSheet({ gapYMm: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  {t("print.gapCol")}
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={sheet.gapXMm}
                    onChange={(e) =>
                      updateSheet({ gapXMm: Number(e.target.value) })
                    }
                  />
                </label>
              </div>
            </fieldset>
            <div className="label-dialog__sheet-preview">
              <h3>{t("print.sheetPreview")}</h3>
              <SheetGridPreview
                sheet={sheet}
                fitErrorText={t("print.sheetFitError")}
              />
            </div>
          </div>
        ) : null}

        {estimate ? (
          <p className="label-dialog__estimate" role="status">
            {t("print.estimate", {
              locations: estimate.selectedLocationCount,
              labels: estimate.labelCount,
              pages: estimate.pageCount,
            })}
            {estimate.skippedCount > 0
              ? t("print.skipped", { count: estimate.skippedCount })
              : ""}
            {estimate.warnings.length > 0
              ? ` · ${estimate.warnings.join("；")}`
              : ""}
          </p>
        ) : null}

        {message ? (
          <div
            className={state === "error" ? "map-error" : "map-notice"}
            role={state === "error" ? "alert" : "status"}
          >
            {message}
          </div>
        ) : null}
        {busy ? (
          <div className="map-notice" role="status">
            {state === "estimating" || state === "previewing"
              ? t("print.previewBusy")
              : state === "generating_pdf"
                ? t("print.pdfBusy", { count: estimate?.labelCount ?? "" })
                : t("print.printBusy")}
          </div>
        ) : null}

        <div className="label-dialog__workspace">
          <div className="label-dialog__preview">
            {preview?.pageHtml ? (
              <div className="label-preview-frame-wrap">
                <p className="muted">{t("print.wysiwygHint")}</p>
                <iframe
                  className="label-preview-frame"
                  title={t("print.sheetPreview")}
                  srcDoc={preview.pageHtml}
                  sandbox=""
                  style={{
                    aspectRatio: `${preview.pageWidthMm} / ${preview.pageHeightMm}`,
                    width:
                      pageMode === "a4_sheet"
                        ? "min(100%, 340px)"
                        : "min(100%, 420px)",
                    height: "auto",
                    maxHeight: pageMode === "a4_sheet" ? "460px" : "280px",
                    border: "1px solid #cfd8df",
                    borderRadius: "6px",
                    background: "#fff",
                  }}
                />
                <div className="label-dialog__layout-row">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setEditLayout((v) => !v)}
                  >
                    {editLayout
                      ? t("print.hideEditLayout")
                      : t("print.showEditLayout")}
                  </button>
                </div>
                {editLayout && preview.label ? (
                  <LabelDragPreview
                    label={preview.label}
                    code128Svg={preview.code128Svg}
                    qrSvg={preview.qrSvg}
                    layout={layout}
                    language={language}
                    widthMm={previewSize.widthMm}
                    heightMm={previewSize.heightMm}
                    marginMm={marginMm}
                    disabled={busy}
                    onPositionsChange={updatePositions}
                  />
                ) : null}
                {preview.warnings.length ? (
                  <ul className="label-preview-card__warn">
                    {preview.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <p className="muted">{t("print.noPreview")}</p>
            )}
          </div>

          <fieldset className="label-dialog__layout label-dialog__layout--side" disabled={busy}>
            <legend>{t("print.layoutTitle")}</legend>
            <div className="label-dialog__layout-grid">
              {(labelKind === "location"
                ? ([
                    ["showWarehouse", "print.showWarehouse"],
                    ["showMeta", "print.showMeta"],
                    ["showCode128", "print.showCode128"],
                    ["showQr", "print.showQr"],
                  ] as const)
                : ([
                    ["showProductName", "print.showProductName"],
                    ["showBarcodeText", "print.showBarcodeText"],
                    ["showQtyBatch", "print.showQtyBatch"],
                    ["showCode128", "print.showCode128"],
                    ["showQr", "print.showQr"],
                  ] as const)
              ).map(([key, labelKey]) => (
                <label key={key} className="label-dialog__check">
                  <input
                    type="checkbox"
                    checked={layout[key]}
                    onChange={(e) => updateLayout({ [key]: e.target.checked })}
                  />
                  {t(labelKey)}
                </label>
              ))}
            </div>
            <div className="label-dialog__layout-row">
              <label>
                {t("print.fontScale")}
                <select
                  value={String(layout.fontScale)}
                  onChange={(e) =>
                    updateLayout({ fontScale: Number(e.target.value) })
                  }
                >
                  <option value="0.85">{t("print.fontScaleSmall")}</option>
                  <option value="1">{t("print.fontScaleNormal")}</option>
                  <option value="1.15">{t("print.fontScaleLarge")}</option>
                </select>
              </label>
              {labelKind === "product_location" ? (
                <label>
                  {t("print.nameMaxChars")}
                  <input
                    type="number"
                    min={8}
                    max={80}
                    value={layout.nameMaxChars}
                    onChange={(e) =>
                      updateLayout({ nameMaxChars: Number(e.target.value) })
                    }
                  />
                </label>
              ) : null}
            </div>
            <p className="muted">{t("print.fontFitHint")}</p>
            <div className="label-dialog__font-grid">
              {textFontFields
                .filter(([, , visible]) => visible)
                .map(([id, labelKey]) => (
                  <label key={id}>
                    {t(labelKey)}
                    <input
                      type="number"
                      min={4}
                      max={48}
                      step={0.5}
                      value={
                        layout.fontSizes[id] ?? DEFAULT_ELEMENT_FONT_PT[id]
                      }
                      onChange={(e) =>
                        setElementFont(id, Number(e.target.value))
                      }
                    />
                  </label>
                ))}
              {layout.showCode128 ? (
                <label>
                  {t("print.fontCode128Height")}
                  <input
                    type="number"
                    min={3}
                    max={30}
                    step={0.5}
                    value={layout.code128HeightMm}
                    onChange={(e) =>
                      updateLayout({ code128HeightMm: Number(e.target.value) })
                    }
                  />
                </label>
              ) : null}
              {layout.showQr ? (
                <label>
                  {t("print.fontQrSize")}
                  <input
                    type="number"
                    min={4}
                    max={40}
                    step={0.5}
                    value={layout.qrSizeMm}
                    onChange={(e) =>
                      updateLayout({ qrSizeMm: Number(e.target.value) })
                    }
                  />
                </label>
              ) : null}
            </div>
            <div className="label-dialog__layout-row">
              <button type="button" onClick={resetPositions}>
                {t("print.resetPositions")}
              </button>
              <button type="button" onClick={resetFonts}>
                {t("print.resetFonts")}
              </button>
            </div>
            <p className="muted">{t("print.layoutHint")}</p>
            <p className="muted">{t("print.dragHint")}</p>
          </fieldset>
        </div>

        <div className="label-dialog__pager">
          <button
            type="button"
            disabled={busy || index <= 0}
            onClick={() => void refreshEstimateAndPreview(index - 1)}
          >
            {t("print.prev")}
          </button>
          <span>
            {total === 0 ? "0 / 0" : `${index + 1} / ${total}`}
          </span>
          <button
            type="button"
            disabled={busy || index + 1 >= total}
            onClick={() => void refreshEstimateAndPreview(index + 1)}
          >
            {t("print.next")}
          </button>
        </div>

        <footer className="label-dialog__actions">
          <button type="button" disabled={busy || total === 0 || stale} onClick={() => void exportPdf()}>
            {t("print.exportPdf")}
          </button>
          <button type="button" disabled={busy || total === 0 || stale} onClick={() => void print()}>
            {t("print.systemPrint")}
          </button>
        </footer>
      </div>
    </div>
  );
}
