import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  ArrangeOptions,
  BatchEditableBlock,
  BatchEditResult,
} from "../../services/warehouseFloorMap/types.js";
import type { WarehouseMapClient } from "../wmsApiClient.js";
import { userFacingError } from "../wmsApiClient.js";

type ArrangeKind = "arrangeRow" | "arrangeColumn" | "arrangeMatrix" | "arrangeBackToBack";

interface WarehouseFloorMapBatchToolbarProps {
  blocks: BatchEditableBlock[];
  client: WarehouseMapClient;
  onApply: (results: BatchEditResult[]) => void;
  t: TFunction;
}

export function WarehouseFloorMapBatchToolbar({
  blocks,
  client,
  onApply,
  t,
}: WarehouseFloorMapBatchToolbarProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showArrange, setShowArrange] = useState(false);
  const [arrangeKind, setArrangeKind] = useState<ArrangeKind>("arrangeRow");
  const [gap, setGap] = useState(10);
  const [columns, setColumns] = useState(2);

  const runBatch = async (operation: string, target?: number) => {
    if (!client.floorMapBatchPreview || blocks.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await client.floorMapBatchPreview(operation, blocks, target);
    setBusy(false);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    onApply(result.data);
  };

  const runArrange = async () => {
    if (!client.floorMapAutoArrangePreview || blocks.length === 0) return;
    setBusy(true);
    setError(null);
    const options: ArrangeOptions = { gap };
    if (arrangeKind === "arrangeMatrix") options.columns = columns;
    const result = await client.floorMapAutoArrangePreview(arrangeKind, blocks, options);
    setBusy(false);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    onApply(result.data);
    setShowArrange(false);
  };

  if (blocks.length < 2) return null;

  return (
    <div className="floor-batch-toolbar" aria-label={t("floorMap.batch.toolbarAria")}>
      <div className="floor-batch-toolbar__group">
        <span className="floor-batch-toolbar__label">{t("floorMap.batch.align")}</span>
        <button type="button" disabled={busy} onClick={() => void runBatch("alignLeft")}>
          {t("floorMap.batch.alignLeft")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runBatch("alignRight")}>
          {t("floorMap.batch.alignRight")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runBatch("alignTop")}>
          {t("floorMap.batch.alignTop")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runBatch("alignBottom")}>
          {t("floorMap.batch.alignBottom")}
        </button>
      </div>

      <div className="floor-batch-toolbar__group">
        <button type="button" disabled={busy || blocks.length < 3} onClick={() => void runBatch("distributeHorizontal")}>
          {t("floorMap.distributeH")}
        </button>
        <button type="button" disabled={busy || blocks.length < 3} onClick={() => void runBatch("distributeVertical")}>
          {t("floorMap.distributeV")}
        </button>
      </div>

      <div className="floor-batch-toolbar__group">
        <button type="button" disabled={busy} onClick={() => void runBatch("unifyWidth")}>
          {t("floorMap.batch.unifyWidth")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runBatch("unifyHeight")}>
          {t("floorMap.batch.unifyHeight")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runBatch("unifyRotation")}>
          {t("floorMap.batch.unifyRotation")}
        </button>
      </div>

      <button type="button" disabled={busy} onClick={() => setShowArrange(true)}>
        {t("floorMap.autoArrange")}
      </button>

      {error ? (
        <span className="floor-batch-toolbar__error" role="alert">
          {error}
        </span>
      ) : null}

      {showArrange ? (
        <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.autoArrange")}>
          <div className="floor-dialog">
            <h2>{t("floorMap.autoArrange")}</h2>
            <div className="floor-dialog__form">
              <label>
                {t("floorMap.batch.arrangeMode")}
                <select
                  value={arrangeKind}
                  onChange={(e) => setArrangeKind(e.target.value as ArrangeKind)}
                >
                  <option value="arrangeRow">{t("floorMap.batch.arrangeRow")}</option>
                  <option value="arrangeColumn">{t("floorMap.batch.arrangeColumn")}</option>
                  <option value="arrangeMatrix">{t("floorMap.batch.arrangeMatrix")}</option>
                  <option value="arrangeBackToBack">{t("floorMap.backToBack")}</option>
                </select>
              </label>
              <label>
                {t("floorMap.batch.gap")}
                <input
                  type="number"
                  min={0}
                  value={gap}
                  onChange={(e) => setGap(Number(e.target.value))}
                />
              </label>
              {arrangeKind === "arrangeMatrix" ? (
                <label>
                  {t("floorMap.batch.columns")}
                  <input
                    type="number"
                    min={1}
                    value={columns}
                    onChange={(e) => setColumns(Number(e.target.value))}
                  />
                </label>
              ) : null}
            </div>
            <div className="floor-dialog__actions">
              <button type="button" onClick={() => void runArrange()} disabled={busy}>
                {busy ? t("floorMap.batch.applying") : t("floorMap.batch.apply")}
              </button>
              <button type="button" onClick={() => setShowArrange(false)} disabled={busy}>
                {t("floorMap.batch.cancel")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
