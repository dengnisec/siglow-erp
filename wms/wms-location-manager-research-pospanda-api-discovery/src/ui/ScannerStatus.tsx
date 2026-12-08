import type { TFunction } from "../i18n/provider.js";
import type { ScannerWorkflowState } from "./useBarcodeScanWorkflow";

interface ScannerStatusProps {
  state: ScannerWorkflowState;
  message: string | null;
  lastBarcode: string | null;
  bufferPreview?: string | undefined;
  t: TFunction;
}

const STATE_LABEL_KEY: Record<ScannerWorkflowState, string> = {
  idle: "scanner.idle",
  listening: "scanner.waiting",
  capturing: "scanner.recognizing",
  searching: "scanner.lookingUp",
  locating: "scanner.locating",
  success: "scanner.located",
  not_found: "scanner.notFound",
  multiple_locations: "scanner.multiLocation",
  unassigned: "scanner.unassigned",
  error: "scanner.error",
  paused: "scanner.paused",
};

export function ScannerStatus({
  state,
  message,
  lastBarcode,
  bufferPreview,
  t,
}: ScannerStatusProps) {
  const tone =
    state === "success"
      ? "ok"
      : state === "not_found" || state === "error"
        ? "bad"
        : state === "multiple_locations" || state === "unassigned"
          ? "warn"
          : state === "paused"
            ? "muted"
            : "info";

  return (
    <div
      className={`scanner-status scanner-status--${tone}`}
      role="status"
      aria-live="polite"
      data-scanner-state={state}
    >
      <strong className="scanner-status__state">
        {t(STATE_LABEL_KEY[state])}
      </strong>
      {bufferPreview ? (
        <span className="scanner-status__buffer">
          {t("scanner.buffer", { value: bufferPreview })}
        </span>
      ) : null}
      {lastBarcode ? (
        <span className="scanner-status__barcode">
          {t("scanner.recent", { barcode: lastBarcode })}
        </span>
      ) : null}
      {message ? <span className="scanner-status__message">{message}</span> : null}
    </div>
  );
}
