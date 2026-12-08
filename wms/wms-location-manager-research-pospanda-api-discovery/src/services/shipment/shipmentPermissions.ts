import { ValidationError } from "../../db/validation.js";

export const SHIPMENT_PERMISSIONS = [
  "shipment.view",
  "shipment.create",
  "shipment.preview",
  "shipment.confirm",
  "shipment.confirm-partial",
  "shipment.cancel",
  "shipment.supervise",
] as const;

export type ShipmentPermission = (typeof SHIPMENT_PERMISSIONS)[number];

const ALL = new Set<string>(SHIPMENT_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>(["shipment.view"]);

export function assertShipmentPermission(
  permission: ShipmentPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
