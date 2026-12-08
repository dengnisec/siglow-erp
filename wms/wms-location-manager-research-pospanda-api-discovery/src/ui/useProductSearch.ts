import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/runtime.js";
import {
  MIN_FUZZY_NAME_LENGTH,
  SEARCH_DEBOUNCE_MS,
} from "../services/searchConstants.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import {
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

export interface UseProductSearchOptions {
  client: WarehouseMapClient;
  debounceMs?: number;
}

export interface UseProductSearchResult {
  query: string;
  setQuery: (value: string) => void;
  results: ProductSearchResult[];
  loading: boolean;
  error: string | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  clear: () => void;
  markInventoryStale: () => void;
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  moveActive: (delta: number) => void;
}

/**
 * Debounced product search with request-sequence race protection.
 * Does not call IPC for empty / whitespace-only input.
 * Single-character queries still run (exact ref/barcode/name only on server).
 */
export function useProductSearch({
  client,
  debounceMs = SEARCH_DEBOUNCE_MS,
}: UseProductSearchOptions): UseProductSearchResult {
  const [query, setQueryState] = useState("");
  const [results, setResults] = useState<ProductSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const requestIdRef = useRef(0);

  const setQuery = useCallback((value: string) => {
    setQueryState(value);
  }, []);

  const clear = useCallback(() => {
    requestIdRef.current += 1;
    setQueryState("");
    setResults([]);
    setError(null);
    setLoading(false);
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  /** Drop stale results after inventory import without clearing the query text. */
  const markInventoryStale = useCallback(() => {
    requestIdRef.current += 1;
    setResults([]);
    setLoading(false);
    setOpen(false);
    setActiveIndex(-1);
    setError(t("inventory.staleSearch"));
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "") {
      requestIdRef.current += 1;
      setResults([]);
      setError(null);
      setLoading(false);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }

    // For fuzzy name UX: wait until 2 chars unless it looks like it might be exact id.
    // Still allow 1-char queries through after debounce (exact match path).
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await client.searchProducts(query);
          if (requestId !== requestIdRef.current) {
            return;
          }
          if (!result.ok) {
            setResults([]);
            setError(userFacingError(result));
            setOpen(true);
            setActiveIndex(-1);
            return;
          }
          setResults(result.data);
          setOpen(true);
          setActiveIndex(result.data.length > 0 ? 0 : -1);
        } catch {
          if (requestId !== requestIdRef.current) {
            return;
          }
          setResults([]);
          setError(t("errors.searchFailed"));
          setOpen(true);
        } finally {
          if (requestId === requestIdRef.current) {
            setLoading(false);
          }
        }
      })();
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [query, client, debounceMs]);

  const moveActive = useCallback(
    (delta: number) => {
      if (results.length === 0) {
        setActiveIndex(-1);
        return;
      }
      setActiveIndex((prev) => {
        const base = prev < 0 ? 0 : prev;
        const next = (base + delta + results.length) % results.length;
        return next;
      });
    },
    [results.length],
  );

  return {
    query,
    setQuery,
    results,
    loading,
    error,
    open,
    setOpen,
    clear,
    markInventoryStale,
    activeIndex,
    setActiveIndex,
    moveActive,
  };
}

export { MIN_FUZZY_NAME_LENGTH, SEARCH_DEBOUNCE_MS };
