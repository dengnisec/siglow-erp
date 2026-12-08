const IMPORT_FILE_EXT = /\.(xls|xlsx|xlsm|csv)$/i;

export function looksLikeImportFilename(value: string): boolean {
  return IMPORT_FILE_EXT.test(value.trim());
}

export function stripImportFilenameExtension(value: string): string {
  return value.trim().replace(IMPORT_FILE_EXT, "");
}

export function originalOrderNoFrom(order: {
  import_filename?: string | null;
  notes?: string | null;
}): string {
  const fromImport = order.import_filename?.trim() ?? "";
  if (fromImport) return stripImportFilenameExtension(fromImport);
  const notes = order.notes?.trim() ?? "";
  if (looksLikeImportFilename(notes)) return stripImportFilenameExtension(notes);
  return "";
}

export function remarkForEditor(notes: string | null | undefined): string {
  const value = notes ?? "";
  return looksLikeImportFilename(value) ? "" : value;
}

export function notesPayloadForSave(
  existing: string | null | undefined,
  edited: string,
): string | null {
  const trimmed = edited.trim();
  if (!trimmed && looksLikeImportFilename(existing ?? "")) {
    return existing ?? null;
  }
  return trimmed || null;
}
