import {
  BARCODE_HEADER_ALIASES,
  NAME_HEADER_ALIASES,
  REFERENCE_HEADER_ALIASES,
} from "./importConstants.js";
import type { ProductFieldMapping } from "./importTypes.js";

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[_./\\-]+/g, " ")
    .replace(/\s+/g, " ");
}

function matchAlias(
  header: string,
  aliases: readonly string[],
): boolean {
  const n = normalizeHeader(header);
  return aliases.some((a) => n === a || n.includes(a));
}

/**
 * Suggest mapping from column headers. Prefer exact-ish matches; first win.
 */
export function guessProductFieldMapping(
  headers: string[],
): ProductFieldMapping {
  const mapping: ProductFieldMapping = {
    reference: null,
    barcode: null,
    name: null,
  };

  for (const header of headers) {
    if (!mapping.reference && matchAlias(header, REFERENCE_HEADER_ALIASES)) {
      mapping.reference = header;
      continue;
    }
    if (!mapping.barcode && matchAlias(header, BARCODE_HEADER_ALIASES)) {
      mapping.barcode = header;
      continue;
    }
    if (!mapping.name && matchAlias(header, NAME_HEADER_ALIASES)) {
      mapping.name = header;
    }
  }

  return mapping;
}
