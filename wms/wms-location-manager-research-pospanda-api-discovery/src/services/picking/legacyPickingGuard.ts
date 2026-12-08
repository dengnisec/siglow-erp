import { ValidationError } from "../../db/validation.js";

export function assertNotLegacyPickingBypass(source: string): void {
  const forbidden = [
    "legacy_complete_as_pick",
    "direct_inventory_decrement_pick",
    "scan_and_deduct",
    "legacy_picking_bypass",
  ];
  if (forbidden.includes(source)) {
    throw new ValidationError("legacy_picking_bypass_attempt");
  }
}
