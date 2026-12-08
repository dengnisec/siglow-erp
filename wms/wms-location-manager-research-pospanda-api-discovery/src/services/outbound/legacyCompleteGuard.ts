import { ValidationError } from "../../db/validation.js";

/** Row fields needed to decide whether Stage 15 legacy complete is allowed. */
export interface LegacyCompleteOrderIdentity {
  order_no: string;
  order_type?: string | null;
  source_type?: string | null;
  staging_order_id?: number | null;
}

/**
 * Stage 19.2 guard: formal outbound orders (Stage 19.1+ / ERP promotion) must never
 * bypass allocation via the legacy pick+complete path.
 */
export function assertLegacyCompleteAllowed(order: LegacyCompleteOrderIdentity): void {
  if (order.staging_order_id != null) {
    throw new ValidationError("LEGACY_COMPLETE_FORBIDDEN");
  }
  if (order.source_type === "staging_outbound_order" || order.source_type === "erp") {
    throw new ValidationError("LEGACY_COMPLETE_FORBIDDEN");
  }
  if (order.order_type === "sales" || order.order_type === "promoted") {
    throw new ValidationError("LEGACY_COMPLETE_FORBIDDEN");
  }
  if (order.order_no.startsWith("OUT-")) {
    throw new ValidationError("LEGACY_COMPLETE_FORBIDDEN");
  }
}

/** True for Stage 15 OB… orders that may still use legacy complete in the UI. */
export function isLegacyOutboundOrderNo(orderNo: string): boolean {
  return orderNo.startsWith("OB");
}
