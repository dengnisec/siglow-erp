import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type { WarehouseMapClient } from "../wmsApiClient.js";
import { userFacingError } from "../wmsApiClient.js";

interface WarehouseFloorMapBackupPanelProps {
  client: WarehouseMapClient;
  /** Active edit-session token required for restore. */
  sessionToken: string | null;
  onRequestSession?: () => void;
  t: TFunction;
}

export function WarehouseFloorMapBackupPanel({
  client,
  sessionToken,
  onRequestSession,
  t,
}: WarehouseFloorMapBackupPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const createBackup = async () => {
    if (!client.floorMapBackupCreate) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await client.floorMapBackupCreate();
    setBusy(false);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    if (result.data.cancelled) return;
    setSuccess(
      t("floorMap.backup.createSuccess", {
        path: result.data.outputPath,
        size: String(result.data.sizeBytes),
      }),
    );
  };

  const restoreBackup = async () => {
    if (!client.floorMapBackupRestore) return;
    if (!sessionToken) {
      onRequestSession?.();
      setError(t("floorMap.backup.sessionRequired"));
      return;
    }
    const confirmed = window.confirm(t("floorMap.backup.restoreConfirm"));
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await client.floorMapBackupRestore(sessionToken);
    setBusy(false);
    if (!result.ok) {
      setError(
        `${userFacingError(result)} ${t("floorMap.restoreFailedKeptOriginal")}`,
      );
      return;
    }
    if (result.data.cancelled) return;
    const prePath = result.data.preRestoreBackupPath;
    setSuccess(
      prePath
        ? t("floorMap.backup.restoreSuccessWithPre", { path: prePath })
        : t("floorMap.backup.restoreSuccess"),
    );
  };

  return (
    <section className="floor-backup-panel" aria-label={t("floorMap.combinedBackup")}>
      <h2>{t("floorMap.combinedBackup")}</h2>
      <p className="floor-dialog__hint">{t("floorMap.backup.hint")}</p>

      <div className="floor-dialog__actions">
        <button type="button" onClick={() => void createBackup()} disabled={busy}>
          {busy ? t("floorMap.backup.working") : t("floorMap.backup.create")}
        </button>
        <button type="button" onClick={() => void restoreBackup()} disabled={busy}>
          {busy ? t("floorMap.backup.working") : t("floorMap.backup.restore")}
        </button>
      </div>

      {!sessionToken ? (
        <p className="floor-dialog__hint">{t("floorMap.backup.sessionHint")}</p>
      ) : null}

      {error ? (
        <p className="floor-dialog__error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? <p className="floor-dialog__hint">{success}</p> : null}
    </section>
  );
}
