import { ValidationError } from "../../db/validation.js";

export const REALLOCATION_PERMISSIONS = [
  "reallocation.view",
  "reallocation.request",
  "reallocation.preview",
  "reallocation.approve",
  "reallocation.reject",
  "reallocation.accept-shortage",
  "reallocation.execute",
  "reallocation.supervise",
] as const;

export type ReallocationPermission = (typeof REALLOCATION_PERMISSIONS)[number];

const ALL = new Set<string>(REALLOCATION_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "reallocation.view",
  "reallocation.request",
  "reallocation.execute",
]);

export function assertReallocationPermission(
  permission: ReallocationPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
