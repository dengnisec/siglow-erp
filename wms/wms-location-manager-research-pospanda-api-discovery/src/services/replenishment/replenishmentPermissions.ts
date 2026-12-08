import { ValidationError } from "../../db/validation.js";

export const REPLENISHMENT_PERMISSIONS = [
  "replenishment.view",
  "replenishment.preview",
  "replenishment.commit",
  "replenishment.assign",
  "replenishment.execute",
  "replenishment.cancel",
  "replenishment.policy-view",
  "replenishment.policy-manage",
  "replenishment.override",
  "replenishment.supervise",
] as const;

export type ReplenishmentPermission = (typeof REPLENISHMENT_PERMISSIONS)[number];

const ALL = new Set<string>(REPLENISHMENT_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "replenishment.view",
  "replenishment.execute",
  "replenishment.policy-view",
]);

export function assertReplenishmentPermission(
  permission: ReplenishmentPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
