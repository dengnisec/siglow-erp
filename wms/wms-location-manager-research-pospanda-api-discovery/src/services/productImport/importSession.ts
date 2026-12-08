import type { ParsedProductFile } from "./importTypes.js";

interface ImportSession {
  parsed: ParsedProductFile;
  createdAt: number;
}

const sessions = new Map<string, ImportSession>();
const MAX_AGE_MS = 60 * 60 * 1000;

export function putImportSession(
  importId: string,
  parsed: ParsedProductFile,
): void {
  pruneSessions();
  sessions.set(importId, { parsed, createdAt: Date.now() });
}

export function getImportSession(
  importId: string,
): ParsedProductFile | null {
  pruneSessions();
  return sessions.get(importId)?.parsed ?? null;
}

export function deleteImportSession(importId: string): void {
  sessions.delete(importId);
}

function pruneSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.createdAt > MAX_AGE_MS) {
      sessions.delete(id);
    }
  }
}
