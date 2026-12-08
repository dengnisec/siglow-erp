import type { SqliteDatabase } from "../../db/connection.js";

export interface ConflictMergePlan {
  skipUploadIds: Set<number>;
  includeUploadIds: Set<number>;
  sumUploadIds: Set<number>;
  managedUploadIds: Set<number>;
}

function parseIdList(json: string | null | undefined): number[] {
  if (!json) return [];
  try {
    const raw = JSON.parse(json) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

function parseAfterSummary(json: string | null): {
  selectedUploadIds?: number[];
  excludedUploadIds?: number[];
} {
  if (!json) return {};
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    const out: {
      selectedUploadIds?: number[];
      excludedUploadIds?: number[];
    } = {};
    if (Array.isArray(o.selectedUploadIds)) {
      out.selectedUploadIds = o.selectedUploadIds.map(Number);
    }
    if (Array.isArray(o.excludedUploadIds)) {
      out.excludedUploadIds = o.excludedUploadIds.map(Number);
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Pure merge-plan reader (no service imports) used by job rebuild.
 */
export function getConflictMergePlan(
  db: SqliteDatabase,
  jobId: number,
): ConflictMergePlan {
  const skipUploadIds = new Set<number>();
  const includeUploadIds = new Set<number>();
  const sumUploadIds = new Set<number>();
  const managedUploadIds = new Set<number>();

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(`SELECT * FROM mobile_count_conflicts WHERE job_id = ?`)
      .all(jobId) as Array<Record<string, unknown>>;
  } catch {
    return { skipUploadIds, includeUploadIds, sumUploadIds, managedUploadIds };
  }

  for (const row of rows) {
    const uploadIds = parseIdList(
      row.upload_ids_json != null ? String(row.upload_ids_json) : null,
    );
    for (const id of uploadIds) managedUploadIds.add(id);

    if (row.status === "OPEN") {
      for (const id of uploadIds) skipUploadIds.add(id);
      continue;
    }
    if (row.status !== "RESOLVED") continue;

    const after = parseAfterSummary(
      row.after_summary_json != null ? String(row.after_summary_json) : null,
    );
    const selected = after.selectedUploadIds ?? [];
    const excluded = after.excludedUploadIds ?? [];
    const resolution = String(row.resolution_type ?? "");

    if (resolution === "keep_pending" || resolution === "recount") {
      for (const id of uploadIds) skipUploadIds.add(id);
      continue;
    }

    for (const id of excluded) skipUploadIds.add(id);

    if (resolution === "sum") {
      for (const id of uploadIds) {
        if (!excluded.includes(id)) {
          includeUploadIds.add(id);
          sumUploadIds.add(id);
        }
      }
    } else if (
      resolution === "accept_a" ||
      resolution === "accept_b" ||
      resolution === "exclude"
    ) {
      const chosen =
        selected.length > 0
          ? selected
          : uploadIds.filter((id) => !excluded.includes(id));
      for (const id of chosen) {
        if (!excluded.includes(id)) includeUploadIds.add(id);
      }
      for (const id of uploadIds) {
        if (!chosen.includes(id)) skipUploadIds.add(id);
      }
    }
  }

  return {
    skipUploadIds,
    includeUploadIds,
    sumUploadIds,
    managedUploadIds,
  };
}
