import { ValidationError } from "../../db/validation.js";

export const OPERATIONS_PERMISSIONS = [
  "operations-dashboard.view",
  "operations-alert.view",
  "operations-alert.acknowledge",
  "operations-alert.assign",
  "operations-alert.snooze",
  "operations-alert.resolve",
  "operations-alert.reopen",
  "operations-alert.run-preview",
  "operations-alert.run-commit",
  "operations-policy.view",
  "operations-policy.manage",
  "operations-metrics.view",
  "operations-export",
  "operations-supervise",
] as const;

export type OperationsPermission = (typeof OPERATIONS_PERMISSIONS)[number];

const ALL = new Set<string>(OPERATIONS_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "operations-dashboard.view",
  "operations-alert.view",
  "operations-alert.acknowledge",
  "operations-metrics.view",
]);

export function assertOperationsPermission(
  permission: OperationsPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
