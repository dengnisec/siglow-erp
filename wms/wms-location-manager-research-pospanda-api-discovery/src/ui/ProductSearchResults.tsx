import { useState } from "react";
import type { TFunction } from "../i18n/provider.js";
import type {
  ProductLocationSummary,
  ProductSearchResult,
} from "../services/productSearchTypes.js";
import { ProductLocationOption } from "./ProductLocationOption";

interface ProductSearchResultItemProps {
  result: ProductSearchResult;
  active: boolean;
  id: string;
  onActivateProduct: (result: ProductSearchResult) => void;
  onLocate: (location: ProductLocationSummary) => void;
  t: TFunction;
}

export function ProductSearchResultItem({
  result,
  active,
  id,
  onActivateProduct,
  onLocate,
  t,
}: ProductSearchResultItemProps) {
  const [expanded, setExpanded] = useState(result.locationCount > 1);

  const handleClick = () => {
    onActivateProduct(result);
    if (result.locationCount > 1) {
      setExpanded(true);
    }
  };

  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      className={`search-result-item${active ? " is-active" : ""}`}
    >
      <button
        type="button"
        className="search-result-item__main"
        onClick={handleClick}
      >
        <strong>{result.reference}</strong>
        <span>{result.name}</span>
        <span>
          {t("search.barcodeLine", { barcode: result.barcode ?? "—" })} ·{" "}
          {t("search.totalStock", { qty: result.totalQuantity })} ·{" "}
          {t("search.locations", { count: result.locationCount })}
        </span>
      </button>

      {result.locationCount === 0 ? (
        <p className="search-result-item__empty">{t("search.unassigned")}</p>
      ) : null}

      {result.locationCount > 1 && expanded ? (
        <div className="search-result-item__locations">
          {result.locations.map((loc) => (
            <ProductLocationOption
              key={loc.locationId}
              location={loc}
              onLocate={onLocate}
              t={t}
            />
          ))}
        </div>
      ) : null}

      {result.locationCount > 1 && !expanded ? (
        <button
          type="button"
          className="search-result-item__expand"
          onClick={() => setExpanded(true)}
        >
          {t("search.expandLocations", { count: result.locationCount })}
        </button>
      ) : null}
    </li>
  );
}
