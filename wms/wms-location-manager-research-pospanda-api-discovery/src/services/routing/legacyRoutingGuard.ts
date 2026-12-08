import { ValidationError } from "../../db/validation.js";

/**
 * Guard against treating legacy location_code sorts as formal outbound routes.
 */
export function assertNotLegacyRoutingBypass(source: string): void {
  const forbidden = [
    "location_code_sort_as_route",
    "legacy_picking_sequence",
    "sort_by_location_code_route",
  ];
  if (forbidden.includes(source)) {
    throw new ValidationError("legacy_routing_bypass_attempt");
  }
}

export function isLegacyLocationListSortOnly(context: string): boolean {
  return [
    "label_print",
    "inbound_active_locations",
    "transfer_active_locations",
    "outbound_active_locations",
    "stocktake_locations",
    "mobile_catalog",
    "floor_map_overview",
    "audit_enumeration",
  ].includes(context);
}
