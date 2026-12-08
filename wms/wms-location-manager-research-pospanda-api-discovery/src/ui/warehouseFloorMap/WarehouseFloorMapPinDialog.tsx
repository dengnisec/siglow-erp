import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import { userFacingError, type WarehouseMapClient } from "../wmsApiClient.js";

interface WarehouseFloorMapPinDialogProps {
  mode: "setup" | "verify";
  client: WarehouseMapClient;
  onClose: () => void;
  onSuccess: (session: { token: string; expiresAt: number }) => void;
  t: TFunction;
}

const PIN_PATTERN = /^\d{4,8}$/;

export function WarehouseFloorMapPinDialog({
  mode,
  client,
  onClose,
  onSuccess,
  t,
}: WarehouseFloorMapPinDialogProps) {
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!PIN_PATTERN.test(pin)) {
      setError(t("floorMap.pinDialog.invalidFormat"));
      return;
    }
    if (mode === "setup" && pin !== confirmPin) {
      setError(t("floorMap.pinDialog.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "setup") {
        if (!client.floorMapSetPin) return;
        const setResult = await client.floorMapSetPin(pin);
        if (!setResult.ok) {
          setError(userFacingError(setResult));
          return;
        }
      }
      if (!client.floorMapStartEditSession) return;
      const sessionResult = await client.floorMapStartEditSession(pin);
      if (!sessionResult.ok) {
        setError(userFacingError(sessionResult));
        return;
      }
      onSuccess(sessionResult.data);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.pinDialog.title")}>
      <div className="floor-dialog">
        <h2>
          {mode === "setup" ? t("floorMap.pinDialog.setupTitle") : t("floorMap.pinDialog.verifyTitle")}
        </h2>
        <p className="floor-dialog__hint">
          {mode === "setup" ? t("floorMap.pinDialog.setupHint") : t("floorMap.pinDialog.verifyHint")}
        </p>

        <div className="floor-dialog__form">
          <label>
            {t("floorMap.pinDialog.pinLabel")}
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
            />
          </label>
          {mode === "setup" ? (
            <label>
              {t("floorMap.pinDialog.confirmLabel")}
              <input
                type="password"
                inputMode="numeric"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
              />
            </label>
          ) : null}
        </div>

        {error ? (
          <p className="floor-dialog__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="floor-dialog__actions">
          <button type="button" onClick={() => void submit()} disabled={busy}>
            {busy ? t("floorMap.pinDialog.submitting") : t("floorMap.pinDialog.submit")}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {t("floorMap.pinDialog.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
