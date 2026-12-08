import { BrowserWindow } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import type { InventoryChangedPayload } from "../../src/shared/inventoryChanged.js";

export type { InventoryChangedPayload };

let revision = 0;

type Listener = (payload: InventoryChangedPayload) => void;
const testListeners = new Set<Listener>();

/** Test-only: subscribe without BrowserWindow. */
export function subscribeInventoryChangedForTest(listener: Listener): () => void {
  testListeners.add(listener);
  return () => {
    testListeners.delete(listener);
  };
}

export function resetInventoryRevisionForTest(): void {
  revision = 0;
}

export function getInventoryRevision(): number {
  return revision;
}

/**
 * Bump revision and notify all windows once.
 * Call only after a successful inventory import commit.
 */
export function emitInventoryChanged(): InventoryChangedPayload {
  revision += 1;
  const payload: InventoryChangedPayload = {
    revision,
    at: new Date().toISOString(),
  };
  for (const listener of testListeners) {
    listener(payload);
  }
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IpcChannels.INVENTORY_CHANGED, payload);
      }
    }
  } catch {
    // Electron BrowserWindow unavailable in Node unit tests.
  }
  return payload;
}
