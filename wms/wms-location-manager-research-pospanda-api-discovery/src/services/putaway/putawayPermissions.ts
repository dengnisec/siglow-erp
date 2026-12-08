import { ValidationError } from "../../db/validation.js";

export const PUTAWAY_PERMISSIONS = [
  "putaway.view",
  "putaway.task-create",
  "putaway.recommend",
  "putaway.execute",
  "putaway.override",
  "putaway.batch-recommend",
  "putaway.policy-view",
  "putaway.policy-manage",
  "putaway.supervise",
] as const;

export type PutawayPermission = (typeof PUTAWAY_PERMISSIONS)[number];

const ALL = new Set<string>(PUTAWAY_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "putaway.view",
  "putaway.recommend",
  "putaway.execute",
  "putaway.override",
  "putaway.policy-view",
]);

export function assertPutawayPermission(
  permission: PutawayPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
