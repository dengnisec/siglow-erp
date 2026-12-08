import { useMemo, useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  DiffChangeTypeValue,
  FloorMapDiffChange,
  FloorMapDiffResult,
} from "../../services/warehouseFloorMap/types.js";
import type { WarehouseMapClient } from "../wmsApiClient.js";
import { userFacingError } from "../wmsApiClient.js";

type DiffViewMode = "sideBySide" | "overlay" | "diffOnly";

interface WarehouseFloorMapDiffViewerProps {
  diff: FloorMapDiffResult;
  client: WarehouseMapClient;
  onFocusBlock?: (blockId: number) => void;
  onClose: () => void;
  t: TFunction;
}

const CHANGE_TYPE_FILTERS: DiffChangeTypeValue[] = [
  "BLOCK_ADDED",
  "BLOCK_REMOVED",
  "BLOCK_MOVED",
  "BLOCK_RESIZED",
  "BLOCK_ROTATED",
  "BINDING_CHANGED",
  "BINDING_ADDED",
  "BINDING_REMOVED",
];

function changeTypeLabel(type: DiffChangeTypeValue, t: TFunction): string {
  switch (type) {
    case "BLOCK_ADDED":
    case "BINDING_ADDED":
      return t("floorMap.added");
    case "BLOCK_REMOVED":
    case "BINDING_REMOVED":
      return t("floorMap.removed");
    case "BLOCK_MOVED":
      return t("floorMap.moved");
    case "BLOCK_RESIZED":
      return t("floorMap.resized");
    case "BLOCK_ROTATED":
      return t("floorMap.rotated");
    case "BINDING_CHANGED":
      return t("floorMap.bindingChanged");
    default:
      return type;
  }
}

function summarize(changes: FloorMapDiffChange[]) {
  const counts = {
    added: 0,
    removed: 0,
    moved: 0,
    resized: 0,
    rotated: 0,
    bindingChanged: 0,
  };
  for (const change of changes) {
    if (change.type === "BLOCK_ADDED" || change.type === "BINDING_ADDED") counts.added += 1;
    else if (change.type === "BLOCK_REMOVED" || change.type === "BINDING_REMOVED") counts.removed += 1;
    else if (change.type === "BLOCK_MOVED") counts.moved += 1;
    else if (change.type === "BLOCK_RESIZED") counts.resized += 1;
    else if (change.type === "BLOCK_ROTATED") counts.rotated += 1;
    else if (change.type === "BINDING_CHANGED") counts.bindingChanged += 1;
  }
  return counts;
}

export function WarehouseFloorMapDiffViewer({
  diff,
  client,
  onFocusBlock,
  onClose,
  t,
}: WarehouseFloorMapDiffViewerProps) {
  const [mode, setMode] = useState<DiffViewMode>("diffOnly");
  const [typeFilter, setTypeFilter] = useState<DiffChangeTypeValue | "ALL">("ALL");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (typeFilter === "ALL") return diff.changes;
    return diff.changes.filter((c) => c.type === typeFilter);
  }, [diff.changes, typeFilter]);

  const summary = useMemo(() => summarize(diff.changes), [diff.changes]);

  const fromLabel = diff.fromMeta?.label ?? t("floorMap.diff.from");
  const toLabel = diff.toMeta?.label ?? t("floorMap.diff.to");

  const exportCsv = async () => {
    if (!client.floorMapDiffExportCsv) return;
    setExporting(true);
    setError(null);
    const result = await client.floorMapDiffExportCsv(diff);
    setExporting(false);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    if (result.data.cancelled) return;
  };

  const renderChangeRow = (change: FloorMapDiffChange, index: number) => {
    const clickable = typeof change.blockId === "number" && onFocusBlock;
    return (
      <li key={`${change.type}-${change.key}-${index}`} className="floor-diff-list__item">
        <button
          type="button"
          className="floor-diff-list__btn"
          disabled={!clickable}
          onClick={() => {
            if (typeof change.blockId === "number" && onFocusBlock) onFocusBlock(change.blockId);
          }}
        >
          <span className={`floor-diff-list__severity floor-diff-list__severity--${change.severity.toLowerCase()}`}>
            {change.severity}
          </span>
          <span className="floor-diff-list__type">{changeTypeLabel(change.type, t)}</span>
          <span className="floor-diff-list__key">{change.label ?? change.key}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.versionDiff")}>
      <div className="floor-dialog floor-dialog--wide">
        <h2>{t("floorMap.versionDiff")}</h2>

        <div className="floor-diff-summary" aria-label={t("floorMap.diff.summary")}>
          <span>{t("floorMap.added")}: {summary.added}</span>
          <span>{t("floorMap.removed")}: {summary.removed}</span>
          <span>{t("floorMap.moved")}: {summary.moved}</span>
          <span>{t("floorMap.resized")}: {summary.resized}</span>
          <span>{t("floorMap.rotated")}: {summary.rotated}</span>
          <span>{t("floorMap.bindingChanged")}: {summary.bindingChanged}</span>
          <span>{t("floorMap.diff.total")}: {diff.changes.length}</span>
        </div>

        <div className="floor-diff-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "sideBySide"}
            className={mode === "sideBySide" ? "is-active" : ""}
            onClick={() => setMode("sideBySide")}
          >
            {t("floorMap.sideBySide")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "overlay"}
            className={mode === "overlay" ? "is-active" : ""}
            onClick={() => setMode("overlay")}
          >
            {t("floorMap.overlay")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "diffOnly"}
            className={mode === "diffOnly" ? "is-active" : ""}
            onClick={() => setMode("diffOnly")}
          >
            {t("floorMap.diffOnly")}
          </button>
        </div>

        <label className="floor-diff-filter">
          {t("floorMap.diff.filterType")}
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as DiffChangeTypeValue | "ALL")}
          >
            <option value="ALL">{t("floorMap.diff.allTypes")}</option>
            {CHANGE_TYPE_FILTERS.map((type) => (
              <option key={type} value={type}>
                {changeTypeLabel(type, t)}
              </option>
            ))}
          </select>
        </label>

        {mode === "sideBySide" ? (
          <div className="floor-diff-side-by-side">
            <div>
              <h3>{fromLabel}</h3>
              <ul className="floor-diff-list">
                {filtered
                  .filter((c) => c.oldValue !== undefined || c.type.includes("REMOVED"))
                  .map(renderChangeRow)}
              </ul>
            </div>
            <div>
              <h3>{toLabel}</h3>
              <ul className="floor-diff-list">
                {filtered
                  .filter((c) => c.newValue !== undefined || c.type.includes("ADDED") || c.type.includes("CHANGED") || c.type.includes("MOVED") || c.type.includes("RESIZED") || c.type.includes("ROTATED"))
                  .map(renderChangeRow)}
              </ul>
            </div>
          </div>
        ) : (
          <ul className="floor-diff-list">
            {filtered.length === 0 ? (
              <li className="floor-dialog__hint">{t("floorMap.diff.empty")}</li>
            ) : (
              filtered.map(renderChangeRow)
            )}
          </ul>
        )}

        {error ? (
          <p className="floor-dialog__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="floor-dialog__actions">
          <button type="button" onClick={() => void exportCsv()} disabled={exporting || diff.changes.length === 0}>
            {exporting ? t("floorMap.diff.exportingCsv") : t("floorMap.diff.exportCsv")}
          </button>
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
