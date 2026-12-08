import type { TFunction } from "../i18n/provider.js";
import type { ProductLocationSummary } from "../services/productSearchTypes.js";

interface ProductLocationOptionProps {
  location: ProductLocationSummary;
  onLocate: (location: ProductLocationSummary) => void;
  t: TFunction;
}

export function ProductLocationOption({
  location,
  onLocate,
  t,
}: ProductLocationOptionProps) {
  const zero = location.quantity === 0;
  return (
    <button
      type="button"
      className="search-location-option"
      onClick={(e) => {
        e.stopPropagation();
        onLocate(location);
      }}
    >
      <span className="search-location-option__code">
        {location.warehouseCode} · {location.locationCode}
      </span>
      <span className="search-location-option__meta">
        {t("search.stockN", { qty: location.quantity })}
        {zero ? ` · ${t("search.zeroStock")}` : ""}
        {" · "}
        {t("search.batches", { batch: location.batchCount })}
      </span>
    </button>
  );
}
