import { ValidationError } from "../../db/validation.js";

export const CYCLE_COUNT_PERMISSIONS = [
  "cycle-count.view",
  "cycle-count.plan-preview",
  "cycle-count.plan-publish",
  "cycle-count.execute",
  "cycle-count.recount",
  "cycle-count.review",
  "cycle-count.approve",
  "cycle-count.adjust",
  "cycle-count.policy-view",
  "cycle-count.policy-manage",
  "cycle-count.export",
  "cycle-count.supervise",
] as const;

export type CycleCountPermission = (typeof CYCLE_COUNT_PERMISSIONS)[number];

const ALL = new Set<string>(CYCLE_COUNT_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "cycle-count.view",
  "cycle-count.execute",
  "cycle-count.recount",
]);

export function assertCycleCountPermission(
  permission: CycleCountPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}

/** Operators must never see blind system quantities. */
export function isBlindRestrictedRole(role?: string | null): boolean {
  const r = (role ?? "supervisor").toLowerCase();
  return r === "operator";
}
