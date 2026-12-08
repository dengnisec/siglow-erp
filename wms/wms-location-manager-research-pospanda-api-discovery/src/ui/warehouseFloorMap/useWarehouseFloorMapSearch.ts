import { useEffect, useRef, useState } from "react";
import type { FloorMapSearchResult } from "../../services/warehouseFloorMap/types.js";
import { userFacingError, type WarehouseMapClient } from "../wmsApiClient.js";

const DEBOUNCE_MS = 300;

export function useWarehouseFloorMapSearch(
  client: WarehouseMapClient,
  warehouseId: number | null,
) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FloorMapSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    const trimmed = query.trim();
    if (trimmed === "") {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    if (!client.floorMapSearch) {
      setError(null);
      setResults([]);
      return;
    }

    setLoading(true);
    timerRef.current = setTimeout(() => {
      const requestId = ++requestIdRef.current;
      void client
        .floorMapSearch!(warehouseId, trimmed)
        .then((result) => {
          if (requestId !== requestIdRef.current) return;
          if (!result.ok) {
            setError(userFacingError(result));
            setResults([]);
            return;
          }
          setError(null);
          setResults(result.data);
        })
        .finally(() => {
          if (requestId === requestIdRef.current) setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, warehouseId, client]);

  const clear = () => {
    setQuery("");
    setResults([]);
    setError(null);
  };

  return { query, setQuery, results, loading, error, clear };
}
