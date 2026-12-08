import type { TFunction } from "../i18n/provider.js";
import type {
  ProductLocationSummary,
  ProductSearchResult,
} from "../services/productSearchTypes.js";
import type { ScannerWorkflowState } from "./useBarcodeScanWorkflow";

interface ScanResultPanelProps {
  state: ScannerWorkflowState;
  product: ProductSearchResult | null;
  message: string | null;
  lastBarcode: string | null;
  onChooseLocation: (location: ProductLocationSummary) => void;
  t: TFunction;
}

export function ScanResultPanel({
  state,
  product,
  message,
  lastBarcode,
  onChooseLocation,
  t,
}: ScanResultPanelProps) {
  if (!product && state !== "not_found" && state !== "error") {
    return null;
  }

  if (state === "not_found" || (state === "error" && !product)) {
    return (
      <section className="scan-result" aria-label={t("scanner.resultTitle")}>
        <h2 className="scan-result__title">{t("scanner.resultTitle")}</h2>
        <p className="scan-result__message">{message}</p>
        {lastBarcode ? (
          <p className="scan-result__meta">
            {t("search.barcodeLine", { barcode: lastBarcode })}
          </p>
        ) : null}
      </section>
    );
  }

  if (!product) {
    return null;
  }

  return (
    <section className="scan-result" aria-label={t("scanner.resultTitle")}>
      <h2 className="scan-result__title">{t("scanner.resultTitle")}</h2>
      <dl className="scan-result__facts">
        <div>
          <dt>{t("csv.reference")}</dt>
          <dd>{product.reference}</dd>
        </div>
        <div>
          <dt>{t("csv.barcode")}</dt>
          <dd>{product.barcode ?? "—"}</dd>
        </div>
        <div>
          <dt>{t("scanner.name")}</dt>
          <dd>{product.name}</dd>
        </div>
        <div>
          <dt>{t("detail.totalStock")}</dt>
          <dd>{product.totalQuantity}</dd>
        </div>
        <div>
          <dt>{t("scanner.locationCount")}</dt>
          <dd>{product.locationCount}</dd>
        </div>
      </dl>

      {state === "unassigned" || product.locationCount === 0 ? (
        <p className="scan-result__message">{t("scanner.productUnassigned")}</p>
      ) : null}

      {state === "multiple_locations" || product.locationCount > 1 ? (
        <MultiLocationScanResult
          locations={product.locations}
          onChoose={onChooseLocation}
          t={t}
        />
      ) : null}

      {product.locationCount === 1 && product.locations[0] ? (
        <p className="scan-result__meta">
          {t("scanner.locationLine", { code: product.locations[0].locationCode })}
          {product.locations[0].quantity === 0 ? t("scanner.zeroStockParen") : null}
        </p>
      ) : null}

      {message && state !== "unassigned" ? (
        <p className="scan-result__message">{message}</p>
      ) : null}
    </section>
  );
}

interface MultiLocationScanResultProps {
  locations: ProductLocationSummary[];
  onChoose: (location: ProductLocationSummary) => void;
  t: TFunction;
}

export function MultiLocationScanResult({
  locations,
  onChoose,
  t,
}: MultiLocationScanResultProps) {
  return (
    <div className="scan-multi" aria-label={t("scanner.multiLocation")}>
      <p className="scan-multi__hint">{t("scanner.multiPrompt")}</p>
      <ul className="scan-multi__list">
        {locations.map((loc) => (
          <li key={loc.locationId}>
            <button
              type="button"
              className="scan-multi__option"
              onClick={() => onChoose(loc)}
            >
              <span className="scan-multi__code">{loc.locationCode}</span>
              <span className="scan-multi__meta">
                {loc.warehouseCode} · {t("scanner.qtyDot", { qty: loc.quantity })}
                {loc.quantity === 0 ? t("scanner.zeroStockDot") : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
