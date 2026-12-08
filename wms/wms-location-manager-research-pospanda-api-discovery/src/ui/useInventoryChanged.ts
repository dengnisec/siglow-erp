import { useEffect, useRef } from "react";
import type { InventoryChangedPayload } from "../shared/inventoryChanged.js";

type InventoryChangedHandler = (payload: InventoryChangedPayload) => void;

/**
 * Subscribe to Main-broadcast inventory changes.
 * Cleans up on unmount; safe across pages (each mounts its own listener).
 * Does not accept forged CustomEvents from Renderer.
 */
export function useInventoryChanged(handler: InventoryChangedHandler): void {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.wmsApi : undefined;
    if (!api?.onInventoryChanged) return;
    return api.onInventoryChanged((payload: InventoryChangedPayload) => {
      handlerRef.current(payload);
    });
  }, []);
}
