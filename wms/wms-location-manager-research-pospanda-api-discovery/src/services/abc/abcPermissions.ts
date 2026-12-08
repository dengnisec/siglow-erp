import { ValidationError } from "../../db/validation.js";

export const ABC_PERMISSIONS = [
  "abc.view",
  "abc.run",
  "abc.preview",
  "abc.commit",
  "abc.policy-view",
  "abc.policy-manage",
  "abc.export",
  "abc.alert-view",
  "abc.supervise",
] as const;

export type AbcPermission = (typeof ABC_PERMISSIONS)[number];

const ALL = new Set<string>(ABC_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "abc.view",
  "abc.alert-view",
  "abc.policy-view",
]);

export function assertAbcPermission(
  permission: AbcPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
