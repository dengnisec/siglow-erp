import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapLayout,
  FloorMapLayoutDraft,
  FloorMapOrientation,
} from "../../services/warehouseFloorMap/types.js";
import { userFacingError, type WarehouseMapClient } from "../wmsApiClient.js";

interface WarehouseFloorMapGenerateDialogProps {
  warehouseId: number;
  client: WarehouseMapClient;
  onClose: () => void;
  onSaved: (layout: FloorMapLayout) => void;
  t: TFunction;
}

export function WarehouseFloorMapGenerateDialog({
  warehouseId,
  client,
  onClose,
  onSaved,
  t,
}: WarehouseFloorMapGenerateDialogProps) {
  const [orientation, setOrientation] = useState<FloorMapOrientation>("horizontal");
  const [aisleGap, setAisleGap] = useState(60);
  const [zoneGap, setZoneGap] = useState(20);
  const [cellWidth, setCellWidth] = useState(28);
  const [cellHeight, setCellHeight] = useState(24);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<FloorMapLayoutDraft | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const runPreview = async () => {
    if (!client.floorMapGenerate) return;
    setPreviewing(true);
    setPreviewError(null);
    setDraft(null);
    try {
      const trimmedName = name.trim();
      const result = await client.floorMapGenerate(warehouseId, {
        orientation,
        aisleGap,
        zoneGap,
        cellWidth,
        cellHeight,
        ...(trimmedName !== "" ? { name: trimmedName } : {}),
      });
      if (!result.ok) {
        setPreviewError(userFacingError(result));
        return;
      }
      setDraft(result.data);
    } finally {
      setPreviewing(false);
    }
  };

  const runSave = async () => {
    if (!draft || !client.floorMapSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await client.floorMapSave(warehouseId, draft);
      if (!result.ok) {
        setSaveError(userFacingError(result));
        return;
      }
      onSaved(result.data);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.generateDialog.title")}>
      <div className="floor-dialog">
        <h2>{t("floorMap.generateDialog.title")}</h2>

        <div className="floor-dialog__form">
          <label>
            {t("floorMap.generateDialog.orientation")}
            <select
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as FloorMapOrientation)}
            >
              <option value="horizontal">{t("floorMap.generateDialog.orientationHorizontal")}</option>
              <option value="vertical">{t("floorMap.generateDialog.orientationVertical")}</option>
            </select>
          </label>
          <label>
            {t("floorMap.generateDialog.aisleGap")}
            <input
              type="number"
              min={0}
              value={aisleGap}
              onChange={(e) => setAisleGap(Number(e.target.value))}
            />
          </label>
          <label>
            {t("floorMap.generateDialog.zoneGap")}
            <input
              type="number"
              min={0}
              value={zoneGap}
              onChange={(e) => setZoneGap(Number(e.target.value))}
            />
          </label>
          <label>
            {t("floorMap.generateDialog.cellWidth")}
            <input
              type="number"
              min={1}
              value={cellWidth}
              onChange={(e) => setCellWidth(Number(e.target.value))}
            />
          </label>
          <label>
            {t("floorMap.generateDialog.cellHeight")}
            <input
              type="number"
              min={1}
              value={cellHeight}
              onChange={(e) => setCellHeight(Number(e.target.value))}
            />
          </label>
          <label>
            {t("floorMap.generateDialog.name")}
            <input
              type="text"
              value={name}
              placeholder={t("floorMap.generateDialog.namePlaceholder")}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </div>

        <div className="floor-dialog__actions">
          <button type="button" onClick={() => void runPreview()} disabled={previewing}>
            {previewing ? t("floorMap.generateDialog.previewing") : t("floorMap.generateDialog.preview")}
          </button>
        </div>

        {previewError ? (
          <p className="floor-dialog__error" role="alert">
            {previewError}
          </p>
        ) : null}

        {draft ? (
          draft.blocks.length === 0 ? (
            <p className="floor-dialog__hint">{t("floorMap.generateDialog.previewEmpty")}</p>
          ) : (
            <p className="floor-dialog__hint">
              {t("floorMap.generateDialog.previewSummary", {
                blocks: draft.blocks.length,
                bindings: draft.bindings.length,
              })}
            </p>
          )
        ) : null}

        {saveError ? (
          <p className="floor-dialog__error" role="alert">
            {saveError}
          </p>
        ) : null}

        <div className="floor-dialog__actions">
          <button
            type="button"
            onClick={() => void runSave()}
            disabled={!draft || draft.blocks.length === 0 || saving}
          >
            {saving ? t("floorMap.generateDialog.saving") : t("floorMap.generateDialog.save")}
          </button>
          <button type="button" onClick={onClose} disabled={saving}>
            {t("floorMap.generateDialog.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
