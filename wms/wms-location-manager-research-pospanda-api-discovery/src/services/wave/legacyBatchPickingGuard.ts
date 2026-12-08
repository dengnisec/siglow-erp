import { ValidationError } from "../../db/validation.js";

export function assertNotLegacyBatchPickingBypass(source: string): void {
  const forbidden = [
    "legacy_batch_picking",
    "bulk_pick_aggregate",
    "group_pick_without_reservation",
    "legacy_batch_picking_bypass",
  ];
  if (forbidden.includes(source)) {
    throw new ValidationError("legacy_batch_picking_bypass_attempt");
  }
}
