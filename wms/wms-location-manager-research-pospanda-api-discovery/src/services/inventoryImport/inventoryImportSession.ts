import {
  IMPORT_SESSION_TTL_MS,
  MAX_IMPORT_SESSIONS,
} from "./inventoryImportConstants.js";
import type {
  InventoryFieldMapping,
  InventoryImportMode,
  InventoryImportPreviewResult,
  ParsedInventoryFile,
} from "./inventoryImportTypes.js";

export type InventorySessionStatus =
  | "parsed"
  | "previewed"
  | "committed"
  | "cancelled";

export interface InventoryImportSession {
  importId: string;
  parsed: ParsedInventoryFile;
  mapping: InventoryFieldMapping | null;
  mode: InventoryImportMode | null;
  /** UI-selected warehouse for the preview/commit. */
  warehouseCode: string | null;
  preview: InventoryImportPreviewResult | null;
  status: InventorySessionStatus;
  createdAt: number;
}

const sessions = new Map<string, InventoryImportSession>();

function pruneSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.createdAt > IMPORT_SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
  while (sessions.size > MAX_IMPORT_SESSIONS) {
    let oldestId: string | null = null;
    let oldestAt = Infinity;
    for (const [id, session] of sessions) {
      if (session.createdAt < oldestAt) {
        oldestAt = session.createdAt;
        oldestId = id;
      }
    }
    if (oldestId) sessions.delete(oldestId);
    else break;
  }
}

export function putInventoryImportSession(
  importId: string,
  parsed: ParsedInventoryFile,
): void {
  pruneSessions();
  sessions.set(importId, {
    importId,
    parsed,
    mapping: null,
    mode: null,
    warehouseCode: null,
    preview: null,
    status: "parsed",
    createdAt: Date.now(),
  });
  pruneSessions();
}

export function getInventoryImportSession(
  importId: string,
): InventoryImportSession | null {
  pruneSessions();
  return sessions.get(importId) ?? null;
}

export function updateInventoryImportSession(
  importId: string,
  patch: Partial<
    Pick<
      InventoryImportSession,
      "mapping" | "mode" | "warehouseCode" | "preview" | "status"
    >
  >,
): InventoryImportSession | null {
  pruneSessions();
  const session = sessions.get(importId);
  if (!session) return null;
  if (patch.mapping !== undefined) session.mapping = patch.mapping;
  if (patch.mode !== undefined) session.mode = patch.mode;
  if (patch.preview !== undefined) session.preview = patch.preview;
  if (patch.status !== undefined) session.status = patch.status;
  return session;
}

export function deleteInventoryImportSession(importId: string): void {
  sessions.delete(importId);
}

/** Test helper: clear all sessions. */
export function clearInventoryImportSessions(): void {
  sessions.clear();
}

/** Test helper: force-expire a session by rewriting createdAt. */
export function expireInventoryImportSessionForTest(importId: string): void {
  const session = sessions.get(importId);
  if (session) {
    session.createdAt = Date.now() - IMPORT_SESSION_TTL_MS - 1;
  }
}

/** Test helper: session count. */
export function inventoryImportSessionCount(): number {
  pruneSessions();
  return sessions.size;
}
