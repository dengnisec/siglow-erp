import type { TFunction } from "../i18n/provider.js";
import type { ScannerMode } from "./useBarcodeScanner";

interface ScannerModeToggleProps {
  mode: ScannerMode;
  onChange: (mode: ScannerMode) => void;
  t: TFunction;
}

export function ScannerModeToggle({ mode, onChange, t }: ScannerModeToggleProps) {
  const enabled = mode === "listening";
  return (
    <div className="scanner-mode" role="group" aria-label={t("scanner.mode")}>
      <span className="scanner-mode__label">{t("scanner.mode")}</span>
      <button
        type="button"
        className={
          enabled
            ? "scanner-mode__btn scanner-mode__btn--on"
            : "scanner-mode__btn"
        }
        aria-pressed={enabled}
        onClick={() => onChange(enabled ? "paused" : "listening")}
      >
        {enabled ? t("scanner.on") : t("scanner.pause")}
      </button>
    </div>
  );
}
