import {
  AISLE_HEADER_ALIASES,
  BATCH_HEADER_ALIASES,
  LEVEL_HEADER_ALIASES,
  POSITION_HEADER_ALIASES,
  QUANTITY_HEADER_ALIASES,
  REFERENCE_HEADER_ALIASES,
  ZONE_HEADER_ALIASES,
} from "./inventoryImportConstants.js";
import type { InventoryFieldMapping } from "./inventoryImportTypes.js";
import { ValidationError } from "../../db/validation.js";

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[_./\\-]+/g, " ")
    .replace(/\s+/g, " ");
}

function matchAlias(header: string, aliases: readonly string[]): boolean {
  const n = normalizeHeader(header);
  return aliases.some((a) => n === a || n.includes(a));
}

export function emptyInventoryFieldMapping(): InventoryFieldMapping {
  return {
    reference: null,
    aisle: null,
    zone: null,
    level: null,
    position: null,
    batchNo: null,
    quantity: null,
  };
}

export function guessInventoryFieldMapping(
  headers: string[],
): InventoryFieldMapping {
  const mapping = emptyInventoryFieldMapping();

  for (const header of headers) {
    if (!mapping.reference && matchAlias(header, REFERENCE_HEADER_ALIASES)) {
      mapping.reference = header;
      continue;
    }
    if (!mapping.aisle && matchAlias(header, AISLE_HEADER_ALIASES)) {
      mapping.aisle = header;
      continue;
    }
    if (!mapping.zone && matchAlias(header, ZONE_HEADER_ALIASES)) {
      mapping.zone = header;
      continue;
    }
    if (!mapping.level && matchAlias(header, LEVEL_HEADER_ALIASES)) {
      mapping.level = header;
      continue;
    }
    if (!mapping.position && matchAlias(header, POSITION_HEADER_ALIASES)) {
      mapping.position = header;
      continue;
    }
    if (!mapping.batchNo && matchAlias(header, BATCH_HEADER_ALIASES)) {
      mapping.batchNo = header;
      continue;
    }
    if (!mapping.quantity && matchAlias(header, QUANTITY_HEADER_ALIASES)) {
      mapping.quantity = header;
    }
  }

  return mapping;
}

/** Reject when the same file column is mapped to more than one field. */
export function assertMappingNoDuplicateColumns(
  mapping: InventoryFieldMapping,
): void {
  const used = new Map<string, string>();
  const entries: Array<[keyof InventoryFieldMapping, string | null]> = [
    ["reference", mapping.reference],
    ["aisle", mapping.aisle],
    ["zone", mapping.zone],
    ["level", mapping.level],
    ["position", mapping.position],
    ["batchNo", mapping.batchNo],
    ["quantity", mapping.quantity],
  ];
  for (const [field, col] of entries) {
    if (!col) continue;
    const prev = used.get(col);
    if (prev) {
      throw new ValidationError("MAPPING_DUPLICATE_COLUMN");
    }
    used.set(col, field);
  }
}

export function assertRequiredMapping(mapping: InventoryFieldMapping): void {
  if (
    !mapping.reference ||
    !mapping.aisle ||
    !mapping.zone ||
    !mapping.level ||
    !mapping.position ||
    !mapping.quantity
  ) {
    throw new ValidationError("MAPPING_REQUIRED");
  }
}
