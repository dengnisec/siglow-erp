import { ValidationError } from "../../db/validation.js";

export const SMART_PICKING_PERMISSIONS = [
  "smart-picking.view",
  "smart-picking.preview",
  "smart-picking.commit",
  "smart-picking.override",
  "smart-picking.policy-view",
  "smart-picking.policy-manage",
  "smart-picking.wave-optimize",
  "smart-picking.reallocate",
  "smart-picking.supervise",
] as const;

export type SmartPickingPermission = (typeof SMART_PICKING_PERMISSIONS)[number];

const ALL = new Set<string>(SMART_PICKING_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "smart-picking.view",
  "smart-picking.preview",
  "smart-picking.policy-view",
]);

export function assertSmartPickingPermission(
  permission: SmartPickingPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
