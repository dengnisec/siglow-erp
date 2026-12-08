import type { TFunction } from "../i18n/provider.js";
import type { ScanHistoryItem } from "./useBarcodeScanWorkflow";

interface ScanHistoryProps {
  items: ScanHistoryItem[];
  onSelect: (item: ScanHistoryItem) => void;
  t: TFunction;
}

const STATUS_LABEL_KEY: Record<ScanHistoryItem["status"], string> = {
  success: "scanner.statusSuccess",
  not_found: "scanner.statusNotFound",
  multiple_locations: "scanner.statusMulti",
  unassigned: "scanner.statusUnassigned",
  error: "scanner.statusError",
};

export function ScanHistory({ items, onSelect, t }: ScanHistoryProps) {
  return (
    <section className="scan-history" aria-label={t("scanner.historyTitle")}>
      <h2 className="scan-history__title">{t("scanner.historyTitle")}</h2>
      {items.length === 0 ? (
        <p className="scan-history__empty">{t("scanner.historyEmpty")}</p>
      ) : (
        <ol className="scan-history__list">
          {items.map((item) => {
            const canLocate = item.status === "success" && Boolean(item.locationCode);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={
                    canLocate
                      ? "scan-history__item scan-history__item--action"
                      : "scan-history__item"
                  }
                  disabled={!canLocate}
                  onClick={() => {
                    if (canLocate) onSelect(item);
                  }}
                >
                  <span className="scan-history__barcode">{item.barcode}</span>
                  <span className="scan-history__status">
                    {t(STATUS_LABEL_KEY[item.status])}
                  </span>
                  {item.locationCode ? (
                    <span className="scan-history__loc">{item.locationCode}</span>
                  ) : null}
                  {item.reference ? (
                    <span className="scan-history__ref">{item.reference}</span>
                  ) : null}
                  <time dateTime={item.scannedAt}>
                    {formatTime(item.scannedAt)}
                  </time>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString();
  } catch {
    return iso;
  }
}
