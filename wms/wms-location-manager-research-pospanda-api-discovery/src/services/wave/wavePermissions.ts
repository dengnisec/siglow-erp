/** Minimal Main-side wave permission gate (Stage 19.5). */

import { ValidationError } from "../../db/validation.js";

export const WAVE_PERMISSIONS = [
  "wave.view",
  "wave.preview",
  "wave.create",
  "wave.release",
  "wave.assign",
  "wave.execute",
  "wave.sort",
  "wave.pause",
  "wave.cancel",
  "wave.supervise",
] as const;

export type WavePermission = (typeof WAVE_PERMISSIONS)[number];

const ALL = new Set<string>(WAVE_PERMISSIONS);

/** Operator role may only execute/view/sort/pause — not plan, short-assign, or cancel with progress. */
const OPERATOR_ALLOWED = new Set<string>([
  "wave.view",
  "wave.execute",
  "wave.sort",
  "wave.pause",
]);

export function assertWavePermission(
  permission: WavePermission,
  opts?: { role?: string | null },
): void {
  if (!ALL.has(permission)) throw new ValidationError("unknown_permission");
  const role = (opts?.role ?? "supervisor").toLowerCase();
  if (role === "operator" && !OPERATOR_ALLOWED.has(permission)) {
    throw new ValidationError("operator_unauthorized");
  }
}
