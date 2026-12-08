import { EventEmitter } from "node:events";

export interface FloorMapQuantityChangedEvent {
  locationIds: number[];
}
export interface FloorMapLocationStatusChangedEvent {
  locationIds: number[];
}
export interface FloorMapStocktakeChangedEvent {
  warehouseId: number;
  stocktakeOrderId: number | null;
}
export interface FloorMapLayoutPublishedEvent {
  warehouseId: number;
  layoutId: number;
}

interface FloorMapEventMap {
  quantityChanged: FloorMapQuantityChangedEvent;
  locationStatusChanged: FloorMapLocationStatusChangedEvent;
  stocktakeChanged: FloorMapStocktakeChangedEvent;
  layoutPublished: FloorMapLayoutPublishedEvent;
}

/**
 * Stage 17.3: lightweight in-memory pub/sub for main-process floor-map
 * change notifications. There is no cross-window IPC push wired to this yet
 * — the renderer still relies on wms:inventory-changed + explicit
 * invalidateLocations calls, and on wms:floor-map:get-layer-overlay polling
 * for the stocktake layer. This bus exists so other main-process services
 * (inventory writes, stocktake, publish) can emit intent without importing
 * IPC/window internals, and so a future IPC broadcast handler has a single
 * place to subscribe from.
 */
export class WarehouseMapEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    // Many independent call sites may emit per adjustment; avoid Node's
    // default max-listener warning noise in long-running main processes.
    this.emitter.setMaxListeners(50);
  }

  emitQuantityChanged(locationIds: number[]): void {
    this.emitter.emit("quantityChanged", { locationIds } satisfies FloorMapQuantityChangedEvent);
  }

  emitLocationStatusChanged(locationIds: number[]): void {
    this.emitter.emit("locationStatusChanged", {
      locationIds,
    } satisfies FloorMapLocationStatusChangedEvent);
  }

  emitStocktakeChanged(warehouseId: number, stocktakeOrderId: number | null = null): void {
    this.emitter.emit("stocktakeChanged", {
      warehouseId,
      stocktakeOrderId,
    } satisfies FloorMapStocktakeChangedEvent);
  }

  emitLayoutPublished(warehouseId: number, layoutId: number): void {
    this.emitter.emit("layoutPublished", { warehouseId, layoutId } satisfies FloorMapLayoutPublishedEvent);
  }

  on<K extends keyof FloorMapEventMap>(event: K, listener: (payload: FloorMapEventMap[K]) => void): void {
    this.emitter.on(event, listener);
  }

  off<K extends keyof FloorMapEventMap>(event: K, listener: (payload: FloorMapEventMap[K]) => void): void {
    this.emitter.off(event, listener);
  }

  /** Test-only helper to detach every listener between test files. */
  static removeAllListenersForTests(bus: WarehouseMapEventBus): void {
    bus.emitter.removeAllListeners();
  }
}

/** Process-wide singleton — main-process services should generally use this shared instance. */
export const floorMapEventBus = new WarehouseMapEventBus();
