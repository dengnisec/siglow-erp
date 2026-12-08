import type { SqliteDatabase } from "../../db/connection.js";
import { getConflictMergePlan } from "./mobileConflictMergePlan.js";
import { MobileApiError } from "./mobileTypes.js";

export const CONFLICT_TYPES = [
  "LOCATION_RANGE_OVERLAP",
  "SAME_ASSIGNMENT_MULTIPLE_DEVICES",
  "REVISION_CONFLICT",
  "CLAIM_REVOKED",
  "MISSING_ASSIGNMENT_UPLOAD",
  "LATE_UPLOAD",
  "MANUAL_REOPEN_CONFLICT",
  "DUPLICATE_BARCODE_SCOPE",
] as const;

export type MobileConflictType = (typeof CONFLICT_TYPES)[number];

export type ConflictResolutionType =
  | "accept_a"
  | "accept_b"
  | "sum"
  | "exclude"
  | "recount"
  | "keep_pending";

export type MobileConflictStatus = "OPEN" | "RESOLVED";

export interface MobileConflictRow {
  id: number;
  job_id: number;
  conflict_type: MobileConflictType | string;
  status: MobileConflictStatus | string;
  assignment_ids_json: string;
  upload_ids_json: string;
  summary_json: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_type: string | null;
  resolution_note: string | null;
  before_summary_json: string | null;
  after_summary_json: string | null;
}

export interface ConflictResolveInput {
  conflictId: number;
  resolutionType: ConflictResolutionType;
  selectedUploadIds?: number[];
  excludedUploadIds?: number[];
  operator?: string | null;
  note?: string | null;
  /** Required when resolutionType is sum — UI must show double-count warning. */
  confirmSumWarning?: boolean;
}

/** Optional hooks so this service never imports MobileCountJobService (avoids cycles). */
export interface MobileConflictHooks {
  summarizeJob?: (jobId: number) => Record<string, unknown>;
  afterResolve?: (jobId: number) => void;
}

function nowIso(): string {
  return new Date().toISOString();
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

function fingerprint(
  type: string,
  assignmentIds: number[],
  uploadIds: number[],
): string {
  return `${type}|a:${[...assignmentIds].sort((a, b) => a - b).join(",")}|u:${[...uploadIds].sort((a, b) => a - b).join(",")}`;
}

/**
 * Stage 16.5 conflict detection + human resolution.
 * Never mutates/deletes original mobile_count_uploads rows.
 */
export class MobileConflictService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly hooks: MobileConflictHooks = {},
  ) {}

  /**
   * Detect conflicts from job_uploads.conflict_status + assignment.overlap_group,
   * upserting OPEN rows. Returns all OPEN conflicts for the job.
   */
  detect(jobId: number): MobileConflictRow[] {
    this.requireJob(jobId);
    const ts = nowIso();
    const existingOpen = this.listOpen(jobId);
    const openByFp = new Map(
      existingOpen.map((c) => [
        fingerprint(
          String(c.conflict_type),
          parseIdList(c.assignment_ids_json),
          parseIdList(c.upload_ids_json),
        ),
        c,
      ]),
    );

    const candidates = this.scanCandidates(jobId);

    const insert = this.db.prepare(
      `INSERT INTO mobile_count_conflicts (
         job_id, conflict_type, status, assignment_ids_json, upload_ids_json,
         summary_json, created_at
       ) VALUES (?, ?, 'OPEN', ?, ?, ?, ?)`,
    );

    for (const c of candidates) {
      const fp = fingerprint(c.conflictType, c.assignmentIds, c.uploadIds);
      if (openByFp.has(fp)) continue;
      const priorResolved = this.db
        .prepare(
          `SELECT id FROM mobile_count_conflicts
           WHERE job_id = ? AND conflict_type = ? AND status = 'RESOLVED'
             AND assignment_ids_json = ? AND upload_ids_json = ?
           LIMIT 1`,
        )
        .get(
          jobId,
          c.conflictType,
          JSON.stringify(c.assignmentIds),
          JSON.stringify(c.uploadIds),
        );
      if (priorResolved) continue;

      insert.run(
        jobId,
        c.conflictType,
        JSON.stringify(c.assignmentIds),
        JSON.stringify(c.uploadIds),
        JSON.stringify(c.summary),
        ts,
      );
    }

    return this.listOpen(jobId);
  }

  listOpen(jobId: number): MobileConflictRow[] {
    return this.db
      .prepare(
        `SELECT * FROM mobile_count_conflicts
         WHERE job_id = ? AND status = 'OPEN'
         ORDER BY id`,
      )
      .all(jobId) as MobileConflictRow[];
  }

  listForJob(jobId: number): MobileConflictRow[] {
    this.detect(jobId);
    return this.db
      .prepare(
        `SELECT * FROM mobile_count_conflicts WHERE job_id = ? ORDER BY id DESC`,
      )
      .all(jobId) as MobileConflictRow[];
  }

  getConflict(conflictId: number): MobileConflictRow | null {
    return (
      (this.db
        .prepare(`SELECT * FROM mobile_count_conflicts WHERE id = ?`)
        .get(conflictId) as MobileConflictRow | undefined) ?? null
    );
  }

  getMergePlan(jobId: number) {
    return getConflictMergePlan(this.db, jobId);
  }

  resolve(input: ConflictResolveInput) {
    const conflict = this.getConflict(input.conflictId);
    if (!conflict) {
      throw new MobileApiError("NOT_FOUND", "冲突不存在", 404);
    }
    if (conflict.status !== "OPEN") {
      throw new MobileApiError("VALIDATION_ERROR", "冲突已处理", 400);
    }

    const resolutionType = input.resolutionType;
    const uploadIds = parseIdList(conflict.upload_ids_json);
    const assignmentIds = parseIdList(conflict.assignment_ids_json);
    if (uploadIds.length === 0 && resolutionType !== "keep_pending") {
      throw new MobileApiError("VALIDATION_ERROR", "冲突缺少上传记录", 400);
    }

    const sortedUploads = [...uploadIds].sort((a, b) => a - b);
    const uploadA = sortedUploads[0] ?? null;
    const uploadB = sortedUploads[1] ?? sortedUploads[0] ?? null;

    let selectedUploadIds = (input.selectedUploadIds ?? [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    let excludedUploadIds = (input.excludedUploadIds ?? [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);

    if (resolutionType === "sum") {
      if (input.confirmSumWarning !== true) {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          "求和需确认警告：仅当两台设备盘点的是不同实物时才能求和",
          400,
          [{ field: "confirmSumWarning", message: "required" }],
        );
      }
      selectedUploadIds = sortedUploads.filter(
        (id) => !excludedUploadIds.includes(id),
      );
    } else if (resolutionType === "accept_a") {
      if (!uploadA) {
        throw new MobileApiError("VALIDATION_ERROR", "缺少上传 A", 400);
      }
      selectedUploadIds = [uploadA];
      excludedUploadIds = sortedUploads.filter((id) => id !== uploadA);
    } else if (resolutionType === "accept_b") {
      if (!uploadB) {
        throw new MobileApiError("VALIDATION_ERROR", "缺少上传 B", 400);
      }
      selectedUploadIds = [uploadB];
      excludedUploadIds = sortedUploads.filter((id) => id !== uploadB);
    } else if (resolutionType === "exclude") {
      if (excludedUploadIds.length === 0) {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          "exclude 需要 excludedUploadIds",
          400,
        );
      }
      selectedUploadIds = sortedUploads.filter(
        (id) => !excludedUploadIds.includes(id),
      );
    } else if (resolutionType === "recount") {
      selectedUploadIds = [];
      excludedUploadIds = [...sortedUploads];
    } else if (resolutionType === "keep_pending") {
      const ts = nowIso();
      this.writeAudit({
        conflictId: conflict.id,
        eventType: "KEEP_PENDING",
        resolutionType,
        selectedUploadIds,
        excludedUploadIds,
        operator: input.operator ?? null,
        note: input.note ?? null,
        beforeSummary: null,
        afterSummary: null,
        createdAt: ts,
      });
      return this.getConflict(conflict.id)!;
    } else {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        `不支持的决议类型: ${resolutionType}`,
        400,
      );
    }

    const beforeSummary = this.buildJobSummary(conflict.job_id);
    const ts = nowIso();
    const operator = input.operator?.trim() || null;
    const note = input.note?.trim() || null;

    const afterPayload = {
      selectedUploadIds,
      excludedUploadIds,
      resolutionType,
      sumWarningConfirmed: resolutionType === "sum",
    };

    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE mobile_count_conflicts
           SET status = 'RESOLVED',
               resolved_at = ?,
               resolved_by = ?,
               resolution_type = ?,
               resolution_note = ?,
               before_summary_json = ?,
               after_summary_json = ?
           WHERE id = ?`,
        )
        .run(
          ts,
          operator,
          resolutionType,
          note,
          JSON.stringify(beforeSummary),
          JSON.stringify(afterPayload),
          conflict.id,
        );

      if (resolutionType === "recount") {
        for (const assignmentId of assignmentIds) {
          this.db
            .prepare(
              `UPDATE mobile_count_job_assignments
               SET status = 'PENDING',
                   revision = revision + 1,
                   updated_at = ?
               WHERE id = ? AND status != 'CANCELLED'`,
            )
            .run(ts, assignmentId);
        }
      } else {
        for (const assignmentId of assignmentIds) {
          const asnUploads = this.db
            .prepare(
              `SELECT upload_id FROM mobile_count_job_uploads WHERE assignment_id = ?`,
            )
            .all(assignmentId) as Array<{ upload_id: number }>;
          const hasSelected = asnUploads.some((u) =>
            selectedUploadIds.includes(Number(u.upload_id)),
          );
          if (hasSelected) {
            this.db
              .prepare(
                `UPDATE mobile_count_job_assignments
                 SET status = 'UPLOADED', updated_at = ?
                 WHERE id = ? AND status != 'CANCELLED'`,
              )
              .run(ts, assignmentId);
          } else if (
            resolutionType === "exclude" &&
            asnUploads.every((u) =>
              excludedUploadIds.includes(Number(u.upload_id)),
            )
          ) {
            this.db
              .prepare(
                `UPDATE mobile_count_job_assignments
                 SET status = 'PENDING', updated_at = ?
                 WHERE id = ? AND status != 'CANCELLED'`,
              )
              .run(ts, assignmentId);
          }
        }
      }

      this.writeAudit({
        conflictId: conflict.id,
        eventType: "RESOLVED",
        resolutionType,
        selectedUploadIds,
        excludedUploadIds,
        operator,
        note,
        beforeSummary,
        afterSummary: afterPayload,
        createdAt: ts,
      });

      this.hooks.afterResolve?.(conflict.job_id);

      const afterSummary = this.buildJobSummary(conflict.job_id);
      this.db
        .prepare(
          `UPDATE mobile_count_conflicts
           SET after_summary_json = ?
           WHERE id = ?`,
        )
        .run(
          JSON.stringify({ ...afterPayload, jobSummary: afterSummary }),
          conflict.id,
        );

      return this.getConflict(conflict.id)!;
    });

    return run();
  }

  hasOpenConflicts(jobId: number): boolean {
    this.detect(jobId);
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM mobile_count_conflicts
         WHERE job_id = ? AND status = 'OPEN' LIMIT 1`,
      )
      .get(jobId) as { ok: number } | undefined;
    return Boolean(row);
  }

  private scanCandidates(jobId: number): Array<{
    conflictType: MobileConflictType;
    assignmentIds: number[];
    uploadIds: number[];
    summary: Record<string, unknown>;
  }> {
    const out: Array<{
      conflictType: MobileConflictType;
      assignmentIds: number[];
      uploadIds: number[];
      summary: Record<string, unknown>;
    }> = [];

    const jobUploads = this.db
      .prepare(
        `SELECT ju.*, u.device_id AS upload_device_id, u.total_quantity,
                u.received_item_count, u.created_at AS upload_created_at,
                a.zone_name, a.overlap_group, a.assignment_uuid
         FROM mobile_count_job_uploads ju
         JOIN mobile_count_uploads u ON u.id = ju.upload_id
         JOIN mobile_count_job_assignments a ON a.id = ju.assignment_id
         WHERE ju.job_id = ?
         ORDER BY ju.id`,
      )
      .all(jobId) as Array<Record<string, unknown>>;

    const byAssignment = new Map<number, Array<Record<string, unknown>>>();
    for (const ju of jobUploads) {
      const aid = Number(ju.assignment_id);
      if (!byAssignment.has(aid)) byAssignment.set(aid, []);
      byAssignment.get(aid)!.push(ju);
    }
    for (const [assignmentId, rows] of byAssignment) {
      const devices = new Set(rows.map((r) => String(r.device_id)));
      const hasDeviceConflict = rows.some(
        (r) => r.conflict_status === "DEVICE_CONFLICT",
      );
      if (devices.size > 1 || hasDeviceConflict) {
        const uploadIds = rows.map((r) => Number(r.upload_id));
        out.push({
          conflictType: "SAME_ASSIGNMENT_MULTIPLE_DEVICES",
          assignmentIds: [assignmentId],
          uploadIds,
          summary: {
            zoneName: rows[0]?.zone_name,
            assignmentUuid: rows[0]?.assignment_uuid,
            devices: [...devices],
            uploads: rows.map((r) => ({
              uploadId: r.upload_id,
              deviceId: r.device_id,
              totalQuantity: r.total_quantity,
              itemCount: r.received_item_count,
              createdAt: r.upload_created_at,
              conflictStatus: r.conflict_status,
            })),
            suggested: [
              "accept_a",
              "accept_b",
              "sum",
              "exclude",
              "keep_pending",
            ],
          },
        });
      }
    }

    const overlapAssignments = this.db
      .prepare(
        `SELECT * FROM mobile_count_job_assignments
         WHERE job_id = ? AND overlap_group = 'OVERLAP' AND status != 'CANCELLED'`,
      )
      .all(jobId) as Array<Record<string, unknown>>;
    if (overlapAssignments.length >= 2) {
      const assignmentIds = overlapAssignments.map((a) => Number(a.id));
      const uploadIds = jobUploads
        .filter((u) => assignmentIds.includes(Number(u.assignment_id)))
        .map((u) => Number(u.upload_id));
      const needsReview =
        jobUploads.some(
          (u) =>
            assignmentIds.includes(Number(u.assignment_id)) &&
            u.conflict_status === "OVERLAP_REVIEW_REQUIRED",
        ) || uploadIds.length > 0;
      if (needsReview && uploadIds.length > 0) {
        out.push({
          conflictType: "LOCATION_RANGE_OVERLAP",
          assignmentIds,
          uploadIds,
          summary: {
            assignments: overlapAssignments.map((a) => ({
              id: a.id,
              uuid: a.assignment_uuid,
              zoneName: a.zone_name,
              locationFrom: a.location_from,
              locationTo: a.location_to,
            })),
            uploads: jobUploads
              .filter((u) => assignmentIds.includes(Number(u.assignment_id)))
              .map((u) => ({
                uploadId: u.upload_id,
                assignmentId: u.assignment_id,
                deviceId: u.device_id,
                totalQuantity: u.total_quantity,
                conflictStatus: u.conflict_status,
              })),
            suggested: [
              "accept_a",
              "accept_b",
              "sum",
              "exclude",
              "keep_pending",
            ],
          },
        });
      }
    }

    return out;
  }

  private buildJobSummary(jobId: number) {
    if (this.hooks.summarizeJob) {
      return this.hooks.summarizeJob(jobId);
    }
    return {
      jobId,
      openConflicts: this.listOpen(jobId).length,
    };
  }

  private writeAudit(input: {
    conflictId: number;
    eventType: string;
    resolutionType: string;
    selectedUploadIds: number[];
    excludedUploadIds: number[];
    operator: string | null;
    note: string | null;
    beforeSummary: unknown;
    afterSummary: unknown;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO mobile_count_conflict_audit (
           conflict_id, event_type, resolution_type,
           selected_upload_ids_json, excluded_upload_ids_json,
           operator, note, before_summary_json, after_summary_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.conflictId,
        input.eventType,
        input.resolutionType,
        JSON.stringify(input.selectedUploadIds),
        JSON.stringify(input.excludedUploadIds),
        input.operator,
        input.note,
        input.beforeSummary ? JSON.stringify(input.beforeSummary) : null,
        input.afterSummary ? JSON.stringify(input.afterSummary) : null,
        input.createdAt,
      );
  }

  private requireJob(jobId: number) {
    const job = this.db
      .prepare(`SELECT id FROM mobile_count_jobs WHERE id = ?`)
      .get(jobId) as { id: number } | undefined;
    if (!job) throw new MobileApiError("JOB_NOT_FOUND", "任务不存在", 404);
  }
}

/** Wire job rebuild hooks without creating an import cycle at module load. */
export function createMobileConflictService(
  db: SqliteDatabase,
  jobs: {
    getJob: (jobId: number) => {
      job: Record<string, unknown>;
      summary: Record<string, unknown>;
    } | null;
    rebuildJobMerge: (jobId: number) => void;
    refreshJobStatusPublic: (jobId: number) => void;
  },
): MobileConflictService {
  return new MobileConflictService(db, {
    summarizeJob: (jobId) => {
      const detail = jobs.getJob(jobId);
      if (!detail) return { jobId };
      return {
        jobId,
        status: detail.job.status,
        summary: detail.summary,
      };
    },
    afterResolve: (jobId) => {
      jobs.rebuildJobMerge(jobId);
      jobs.refreshJobStatusPublic(jobId);
    },
  });
}
