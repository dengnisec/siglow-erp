import { ValidationError } from "../../db/validation.js";

export const WAREHOUSE_MAP_PERMISSIONS = [
  "warehouse-map.view",
  "warehouse-map.edit",
  "warehouse-map.validate",
  "warehouse-map.publish",
  "warehouse-map.archive",
  "warehouse-map.heatmap-view",
  "warehouse-map.heatmap-run",
  "warehouse-map.route-view",
  "warehouse-map.exception-view",
  "warehouse-map.export",
  "warehouse-map.supervise",
] as const;

export type WarehouseMapPermission = (typeof WAREHOUSE_MAP_PERMISSIONS)[number];

const ALL = new Set<string>(WAREHOUSE_MAP_PERMISSIONS);
const OPERATOR_ALLOWED = new Set<string>([
  "warehouse-map.view",
  "warehouse-map.heatmap-view",
  "warehouse-map.route-view",
  "warehouse-map.exception-view",
]);

export function assertWarehouseMapPermission(
  permission: WarehouseMapPermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
