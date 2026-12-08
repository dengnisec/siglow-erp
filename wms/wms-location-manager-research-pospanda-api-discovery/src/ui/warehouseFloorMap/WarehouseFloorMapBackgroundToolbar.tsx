import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type { FloorMapLayout } from "../../services/warehouseFloorMap/types.js";
import { userFacingError, type WarehouseMapClient } from "../wmsApiClient.js";

interface WarehouseFloorMapBackgroundToolbarProps {
  warehouseId: number;
  client: WarehouseMapClient;
  layout: Omit<FloorMapLayout, "blocks" | "bindings">;
  sessionToken: string;
  onLayoutUpdated: (layout: FloorMapLayout) => void;
  t: TFunction;
}

const OPACITY_PRESETS = [0.25, 0.5, 0.75, 1];

export function WarehouseFloorMapBackgroundToolbar({
  warehouseId,
  client,
  layout,
  sessionToken,
  onLayoutUpdated,
  t,
}: WarehouseFloorMapBackgroundToolbarProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyTransform = async (transform: Record<string, unknown>) => {
    if (!client.floorMapUpdateBackgroundTransform) return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.floorMapUpdateBackgroundTransform(layout.id, transform, sessionToken);
      if (!result.ok) {
        setError(userFacingError(result));
        return;
      }
      onLayoutUpdated(result.data);
    } finally {
      setBusy(false);
    }
  };

  const importOrReplace = async () => {
    if (!client.floorMapPickBackgroundFile || !client.floorMapImportBackground) return;
    setBusy(true);
    setError(null);
    try {
      const picked = await client.floorMapPickBackgroundFile();
      if (!picked.ok) {
        setError(userFacingError(picked));
        return;
      }
      if (picked.data.cancelled) return;
      const imported = await client.floorMapImportBackground(warehouseId, picked.data.filePath, sessionToken);
      if (!imported.ok) {
        setError(userFacingError(imported));
        return;
      }
      const bg = imported.data;
      const width = bg.pixelWidth ?? layout.canvasWidth;
      const height = bg.pixelHeight ?? layout.canvasHeight;
      await applyTransform({
        backgroundId: bg.id,
        backgroundX: 0,
        backgroundY: 0,
        backgroundWidth: width,
        backgroundHeight: height,
        backgroundRotation: 0,
        backgroundOpacity: layout.backgroundOpacity,
        backgroundVisible: true,
        backgroundLocked: layout.backgroundLocked,
      });
    } finally {
      setBusy(false);
    }
  };

  const deleteBackground = async () => {
    if (!client.floorMapDeleteBackground || layout.backgroundId === null) return;
    setBusy(true);
    setError(null);
    try {
      const backgroundId = layout.backgroundId;
      await applyTransform({ backgroundId: null });
      const result = await client.floorMapDeleteBackground(backgroundId, sessionToken);
      if (!result.ok) {
        setError(userFacingError(result));
      }
    } finally {
      setBusy(false);
    }
  };

  const fitToCanvas = () =>
    applyTransform({
      backgroundX: 0,
      backgroundY: 0,
      backgroundWidth: layout.canvasWidth,
      backgroundHeight: layout.canvasHeight,
    });

  const resetPosition = () =>
    applyTransform({ backgroundX: 0, backgroundY: 0, backgroundRotation: 0 });

  const hasBackground = layout.backgroundId !== null;

  return (
    <div className="floor-background-toolbar" aria-label={t("floorMap.background.toolbarAria")}>
      <button type="button" onClick={() => void importOrReplace()} disabled={busy}>
        {hasBackground ? t("floorMap.background.replace") : t("floorMap.background.import")}
      </button>
      {hasBackground ? (
        <>
          <button type="button" onClick={() => void deleteBackground()} disabled={busy}>
            {t("floorMap.background.delete")}
          </button>
          <span className="floor-background-toolbar__group">
            {t("floorMap.background.opacity")}
            {OPACITY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={layout.backgroundOpacity === preset ? "is-active" : ""}
                onClick={() => void applyTransform({ backgroundOpacity: preset })}
                disabled={busy}
              >
                {Math.round(preset * 100)}%
              </button>
            ))}
          </span>
          <button
            type="button"
            onClick={() => void applyTransform({ backgroundVisible: !layout.backgroundVisible })}
            disabled={busy}
          >
            {layout.backgroundVisible ? t("floorMap.background.hide") : t("floorMap.background.show")}
          </button>
          <button
            type="button"
            onClick={() => void applyTransform({ backgroundLocked: !layout.backgroundLocked })}
            disabled={busy}
          >
            {layout.backgroundLocked ? t("floorMap.background.unlock") : t("floorMap.background.lock")}
          </button>
          <button type="button" onClick={() => void fitToCanvas()} disabled={busy}>
            {t("floorMap.background.fit")}
          </button>
          <button type="button" onClick={() => void resetPosition()} disabled={busy}>
            {t("floorMap.background.resetPosition")}
          </button>
        </>
      ) : null}
      {error ? (
        <span className="floor-background-toolbar__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
