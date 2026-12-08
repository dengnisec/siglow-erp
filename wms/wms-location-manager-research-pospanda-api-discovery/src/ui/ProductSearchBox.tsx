import { useId, useRef } from "react";
import type { TFunction } from "../i18n/provider.js";
import type {
  ProductLocationSummary,
  ProductSearchResult,
} from "../services/productSearchTypes.js";
import { ProductSearchResultItem } from "./ProductSearchResults";

interface ProductSearchBoxProps {
  query: string;
  onQueryChange: (value: string) => void;
  results: ProductSearchResult[];
  loading: boolean;
  error: string | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  moveActive: (delta: number) => void;
  onClear: () => void;
  onLocate: (location: ProductLocationSummary) => void;
  onCancelHighlight?: () => void;
  highlightedLocationId?: number | null;
  t: TFunction;
}

export function ProductSearchBox({
  query,
  onQueryChange,
  results,
  loading,
  error,
  open,
  setOpen,
  activeIndex,
  setActiveIndex,
  moveActive,
  onClear,
  onLocate,
  onCancelHighlight,
  highlightedLocationId,
  t,
}: ProductSearchBoxProps) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const activeOptionId =
    activeIndex >= 0 ? `${listId}-option-${activeIndex}` : undefined;

  const activateResult = (result: ProductSearchResult) => {
    if (result.locationCount === 0) {
      return;
    }
    if (result.locationCount === 1 && result.locations[0]) {
      onLocate(result.locations[0]);
      setOpen(false);
      return;
    }
    // multi: keep open for location choice
    setOpen(true);
  };

  return (
    <div className="product-search">
      <label className="product-search__label" htmlFor={`${listId}-input`}>
        {t("search.title")}
      </label>
      <div className="product-search__controls">
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          placeholder={t("search.placeholder")}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onFocus={() => {
            if (query.trim() !== "") setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              moveActive(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              moveActive(-1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const current = results[activeIndex];
              if (current) {
                activateResult(current);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            }
          }}
        />
        {query ? (
          <button type="button" className="product-search__clear" onClick={onClear}>
            {t("search.clear")}
          </button>
        ) : null}
        {highlightedLocationId != null && onCancelHighlight ? (
          <button
            type="button"
            className="product-search__clear"
            onClick={onCancelHighlight}
          >
            {t("search.cancelLocate")}
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="product-search__status" role="status">
          {t("search.searching")}
        </div>
      ) : null}
      {error ? (
        <div className="product-search__error" role="alert">
          {error}
        </div>
      ) : null}

      {open && !loading && !error && query.trim() !== "" && results.length === 0 ? (
        <div className="product-search__status" role="status">
          {t("search.noMatch")}
        </div>
      ) : null}

      {open && results.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          className="product-search__results"
          aria-label={t("search.resultsAria")}
        >
          {results.map((result, index) => (
            <ProductSearchResultItem
              key={result.productId}
              id={`${listId}-option-${index}`}
              result={result}
              active={index === activeIndex}
              onActivateProduct={(r) => {
                setActiveIndex(index);
                activateResult(r);
              }}
              onLocate={(loc) => {
                onLocate(loc);
                setOpen(false);
              }}
              t={t}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
