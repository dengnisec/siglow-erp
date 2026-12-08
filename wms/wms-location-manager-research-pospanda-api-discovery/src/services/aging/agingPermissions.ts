import { ValidationError } from "../../db/validation.js";

export const AGING_PERMISSIONS = [
  "aging.view",
  "aging.rebuild",
  "aging.configure",
  "aging.reconcile",
] as const;

export type AgingPermission = (typeof AGING_PERMISSIONS)[number];

const ALL = new Set<string>(AGING_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>(["aging.view"]);

export function assertAgingPermission(
  permission: AgingPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
