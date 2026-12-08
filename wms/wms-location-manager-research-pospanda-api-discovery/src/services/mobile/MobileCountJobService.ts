import { createHash, randomBytes, randomUUID } from "node:crypto";
import QRCode from "qrcode";
import type { SqliteDatabase } from "../../db/connection.js";
import { StocktakeQuickService } from "../stocktake/StocktakeQuickService.js";
import { StocktakeService } from "../stocktake/StocktakeService.js";
import { validateServerUrl } from "./MobileConfigQrService.js";
import { getConflictMergePlan } from "./mobileConflictMergePlan.js";
import { MobileConflictService } from "./MobileConflictService.js";
import { MobileApiError } from "./mobileTypes.js";

export const JOB_SCHEMA_VERSION = 1;
export const ASSIGNMENT_QR_TYPE = "siglow-quickcount-assignment";
export const ASSIGNMENT_QR_SCHEMA_VERSION = 1;
export const DEFAULT_CLAIM_TOKEN_TTL_HOURS = 48;
export const DEFAULT_OFFLINE_LEASE_HOURS = 72;

export type MobileJobStatus =
  | "DRAFT"
  | "PUBLISHED"
  | "IN_PROGRESS"
  | "PARTIALLY_RECEIVED"
  | "READY_FOR_REVIEW"
  | "COMPLETED"
  | "CANCELLED";

export type MobileAssignmentStatus =
  | "PENDING"
  | "CLAIMED"
  | "IN_PROGRESS"
  | "UPLOADED"
  | "CONFLICT"
  | "CANCELLED";

export interface AssignmentQrPayload {
  type: typeof ASSIGNMENT_QR_TYPE;
  schemaVersion: number;
  serverUrl: string;
  jobId: string;
  assignmentId: string;
  assignmentRevision: number;
  assignmentCode: string;
  claimToken: string;
  expiresAt: string;
}

export interface AssignmentQrResult {
  payload: AssignmentQrPayload;
  json: string;
  dataUrl: string;
  logSafeJson: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function newUuid(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function newClaimToken(): string {
  return randomBytes(24).toString("base64url");
}

function addHours(iso: string, hours: number): string {
  const d = new Date(iso);
  d.setTime(d.getTime() + hours * 3600_000);
  return d.toISOString();
}

function isActiveClaimStatus(status: string): boolean {
  return ["CLAIMED", "IN_PROGRESS", "UPLOADED", "CONFLICT"].includes(status);
}

export function redactAssignmentQrJson(json: string): string {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    if (typeof o.claimToken === "string" && o.claimToken.length > 0) {
      o.claimToken = "***REDACTED***";
    }
    if (typeof o.token === "string" && o.token.length > 0) {
      o.token = "***REDACTED***";
    }
    if (typeof o.apiToken === "string" && o.apiToken.length > 0) {
      o.apiToken = "***REDACTED***";
    }
    return JSON.stringify(o);
  } catch {
    return "[unparseable]";
  }
}

export class MobileCountJobService {
  private readonly stocktake: StocktakeService;
  private readonly quick: StocktakeQuickService;

  constructor(private readonly db: SqliteDatabase) {
    this.stocktake = new StocktakeService(db);
    this.quick = new StocktakeQuickService(db);
  }

  createJob(input: {
    jobName: string;
    warehouseId: number;
    scopeNote?: string | null;
    allowMultiDevice?: boolean;
    startsAt?: string | null;
    dueAt?: string | null;
    createdBy?: string | null;
    assignments: Array<{
      zoneName: string;
      locationFrom?: string | null;
      locationTo?: string | null;
      assignedDeviceId?: string | null;
      assignedOperator?: string | null;
    }>;
  }) {
    if (!input.jobName.trim()) {
      throw new MobileApiError("VALIDATION_ERROR", "任务名称必填", 400);
    }
    if (!input.assignments.length) {
      throw new MobileApiError("VALIDATION_ERROR", "至少需要一个分区", 400);
    }
    const overlaps = this.detectOverlaps(input.assignments);
    const ts = nowIso();
    const jobUuid = newUuid("JOB");

    const run = this.db.transaction(() => {
      const insert = this.db
        .prepare(
          `INSERT INTO mobile_count_jobs (
             job_uuid, job_name, warehouse_id, scope_note, status,
             allow_multi_device, starts_at, due_at, stocktake_order_id,
             schema_version, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'DRAFT', ?, ?, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(
          jobUuid,
          input.jobName.trim(),
          input.warehouseId,
          input.scopeNote ?? null,
          input.allowMultiDevice ? 1 : 0,
          input.startsAt ?? null,
          input.dueAt ?? null,
          JOB_SCHEMA_VERSION,
          input.createdBy ?? null,
          ts,
          ts,
        );
      const jobId = Number(insert.lastInsertRowid);
      const insertA = this.db.prepare(
        `INSERT INTO mobile_count_job_assignments (
           assignment_uuid, job_id, zone_name, location_from, location_to,
           assigned_device_id, assigned_operator, status, revision,
           overlap_group, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 1, ?, ?, ?)`,
      );
      for (const a of input.assignments) {
        const key = `${a.locationFrom ?? ""}|${a.locationTo ?? ""}|${a.zoneName}`;
        const overlapGroup = overlaps.has(key) ? "OVERLAP" : null;
        insertA.run(
          newUuid("ASN"),
          jobId,
          a.zoneName,
          a.locationFrom ?? null,
          a.locationTo ?? null,
          a.assignedDeviceId ?? null,
          a.assignedOperator ?? null,
          overlapGroup,
          ts,
          ts,
        );
      }
      return this.getJob(jobId)!;
    });
    return run();
  }

  /**
   * Ensure a published mobile job + claim QR for an in-progress stocktake order,
   * so desktop "开始盘点" can show a code for PDA「导入分区任务」.
   */
  async ensurePdaClaimQrForStocktake(input: {
    stocktakeOrderId: number;
    serverUrl: string;
    operator?: string | null;
  }): Promise<{
    jobId: number;
    jobUuid: string;
    assignmentId: number;
    assignmentUuid: string;
    zoneName: string;
    createdJob: boolean;
    qr: AssignmentQrResult;
  }> {
    const order = this.stocktake.getOrder(input.stocktakeOrderId);
    if (!order) {
      throw new MobileApiError("VALIDATION_ERROR", "盘点单不存在", 404);
    }
    if (order.status !== "counting" && order.status !== "review") {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "请先开始盘点后再生成 PDA 领取码",
        400,
      );
    }

    const reusableStatuses = new Set([
      "DRAFT",
      "PUBLISHED",
      "IN_PROGRESS",
      "PARTIALLY_RECEIVED",
      "READY_FOR_REVIEW",
    ]);

    let createdJob = false;
    let jobId: number | null = null;
    const byLink = this.db
      .prepare(
        `SELECT id, status FROM mobile_count_jobs
         WHERE stocktake_order_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(order.id) as { id: number; status: string } | undefined;
    if (byLink && reusableStatuses.has(String(byLink.status))) {
      jobId = byLink.id;
    } else {
      const byName = this.db
        .prepare(
          `SELECT id, status FROM mobile_count_jobs
           WHERE warehouse_id = ? AND job_name = ?
           ORDER BY id DESC LIMIT 1`,
        )
        .get(order.warehouse_id, order.order_no) as
        | { id: number; status: string }
        | undefined;
      if (byName && reusableStatuses.has(String(byName.status))) {
        jobId = byName.id;
      }
    }

    if (jobId == null) {
      const created = this.createJob({
        jobName: order.order_no,
        warehouseId: order.warehouse_id,
        scopeNote: `stocktake:${order.order_no}`,
        allowMultiDevice: true,
        createdBy: input.operator ?? null,
        assignments: [{ zoneName: "ALL" }],
      });
      jobId = Number(created.job.id);
      createdJob = true;
    }

    // Link quick stocktakes so PDA uploads merge into this order.
    // Detailed orders must stay unlinked — upload creates a companion quick order.
    if (order.count_mode === "quick") {
      this.db
        .prepare(
          `UPDATE mobile_count_jobs
           SET stocktake_order_id = COALESCE(stocktake_order_id, ?), updated_at = ?
           WHERE id = ?`,
        )
        .run(order.id, nowIso(), jobId);
    }

    let detail = this.getJob(jobId)!;
    if (String(detail.job.status) === "DRAFT") {
      detail = this.publishJob(jobId);
    }

    const assignment = (detail.assignments as Array<Record<string, unknown>>)[0];
    if (!assignment) {
      throw new MobileApiError("VALIDATION_ERROR", "任务无分区，无法生成领取码", 400);
    }
    const assignmentId = Number(assignment.id);
    this.issueClaimToken(assignmentId, {
      ttlHours: DEFAULT_CLAIM_TOKEN_TTL_HOURS,
      oneTime: false,
      operator: input.operator ?? null,
    });
    const qr = await this.buildAssignmentQrPayload(assignmentId, input.serverUrl);
    const refreshed = this.requireAssignmentById(assignmentId);
    return {
      jobId,
      jobUuid: String(detail.job.job_uuid),
      assignmentId,
      assignmentUuid: String(refreshed.assignment_uuid),
      zoneName: String(refreshed.zone_name ?? "ALL"),
      createdJob,
      qr,
    };
  }

  publishJob(jobId: number) {
    const job = this.requireJob(jobId);
    if (job.status !== "DRAFT" && job.status !== "PUBLISHED") {
      throw new MobileApiError("VALIDATION_ERROR", "仅草稿可发布", 400);
    }
    const ts = nowIso();
    const run = this.db.transaction(() => {
      const assignments = this.db
        .prepare(
          `SELECT * FROM mobile_count_job_assignments WHERE job_id = ? ORDER BY id`,
        )
        .all(jobId) as Array<{
        id: number;
        location_from: string | null;
        location_to: string | null;
      }>;
      if (assignments.length === 0) {
        throw new MobileApiError("VALIDATION_ERROR", "无分区，无法生成快照", 400);
      }
      for (const a of assignments) {
        this.createExpectedSnapshotLocked({
          jobId,
          assignmentId: a.id,
          warehouseId: Number(job.warehouse_id),
          locationFrom: a.location_from,
          locationTo: a.location_to,
          createdBy: (job.created_by as string | null) ?? null,
          bumpRevision: false,
        });
      }
      this.db
        .prepare(
          `UPDATE mobile_count_jobs SET status = 'PUBLISHED', updated_at = ? WHERE id = ?`,
        )
        .run(ts, jobId);
    });
    run();
    return this.getJob(jobId)!;
  }

  listJobs(filter?: { status?: string }): ReturnType<MobileCountJobService["getJob"]>[] {
    const where = filter?.status ? `WHERE status = ?` : "";
    const rows = this.db
      .prepare(
        `SELECT id FROM mobile_count_jobs ${where} ORDER BY id DESC LIMIT 200`,
      )
      .all(...(filter?.status ? [filter.status] : [])) as Array<{ id: number }>;
    return rows.map((r) => this.getJob(r.id)!);
  }

  getJob(jobId: number) {
    const job = this.db
      .prepare(`SELECT * FROM mobile_count_jobs WHERE id = ?`)
      .get(jobId) as Record<string, unknown> | undefined;
    if (!job) return null;
    const assignments = this.db
      .prepare(
        `SELECT * FROM mobile_count_job_assignments WHERE job_id = ? ORDER BY id`,
      )
      .all(jobId);
    const uploads = this.db
      .prepare(
        `SELECT ju.*, u.upload_uuid, u.status AS upload_status, u.total_quantity,
                u.matched_item_count, u.unmatched_item_count, u.ambiguous_item_count
         FROM mobile_count_job_uploads ju
         JOIN mobile_count_uploads u ON u.id = ju.upload_id
         WHERE ju.job_id = ?
         ORDER BY ju.id`,
      )
      .all(jobId);
    const summary = this.summarize(
      jobId,
      assignments as Array<Record<string, unknown>>,
      uploads as Array<Record<string, unknown>>,
    );
    return { job, assignments, uploads, summary };
  }

  listJobsForDevice(input: {
    deviceId: string;
    status?: string | null;
    cursor?: string | null;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const afterId = input.cursor ? Number(input.cursor) || 0 : 0;
    const deviceId = input.deviceId.trim();
    const rows = this.db
      .prepare(
        `SELECT j.*, a.assignment_uuid, a.zone_name, a.location_from, a.location_to,
                a.revision AS assignment_revision, a.status AS assignment_status,
                a.id AS assignment_id
         FROM mobile_count_jobs j
         JOIN mobile_count_job_assignments a ON a.job_id = j.id
         WHERE j.id > ?
           AND j.status IN ('PUBLISHED', 'IN_PROGRESS', 'PARTIALLY_RECEIVED')
           AND (a.assigned_device_id IS NULL OR a.assigned_device_id = ? OR a.assigned_device_id = '')
           AND a.status NOT IN ('CANCELLED')
         ORDER BY j.id ASC, a.id ASC
         LIMIT ?`,
      )
      .all(afterId, deviceId, limit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      ok: true as const,
      schemaVersion: JOB_SCHEMA_VERSION,
      jobs: page.map((r) => ({
        jobId: r.job_uuid,
        assignmentId: r.assignment_uuid,
        jobName: r.job_name,
        zoneName: r.zone_name,
        locationFrom: r.location_from,
        locationTo: r.location_to,
        revision: r.assignment_revision,
        status: r.status,
        assignmentStatus: r.assignment_status,
        warehouseId: r.warehouse_id,
        startsAt: r.starts_at,
        dueAt: r.due_at,
      })),
      nextCursor:
        hasMore && page.length ? String(page[page.length - 1]!.id) : null,
      hasMore,
    };
  }

  issueClaimToken(
    assignmentId: number,
    opts?: { ttlHours?: number; oneTime?: boolean; operator?: string | null },
  ) {
    const assignment = this.requireAssignmentById(assignmentId);
    const ttlHours = opts?.ttlHours ?? DEFAULT_CLAIM_TOKEN_TTL_HOURS;
    if (!Number.isFinite(ttlHours) || ttlHours <= 0) {
      throw new MobileApiError("VALIDATION_ERROR", "ttlHours 无效", 400);
    }
    const oneTime = opts?.oneTime !== false;
    const ts = nowIso();
    const token = newClaimToken();
    const expiresAt = addHours(ts, ttlHours);

    this.db
      .prepare(
        `UPDATE mobile_count_job_assignments
         SET claim_token = ?,
             claim_token_expires_at = ?,
             claim_token_one_time = ?,
             claim_token_revoked_at = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(token, expiresAt, oneTime ? 1 : 0, ts, assignmentId);

    this.writeClaimAudit({
      assignmentId,
      eventType: "TOKEN_ISSUED",
      operator: opts?.operator ?? null,
      note: `ttlHours=${ttlHours};oneTime=${oneTime ? 1 : 0}`,
      createdAt: ts,
    });

    return {
      assignmentId: String(assignment.assignment_uuid),
      claimToken: token,
      expiresAt,
      oneTime,
      assignmentRevision: Number(assignment.revision),
    };
  }

  revokeClaimToken(
    assignmentId: number,
    opts?: { operator?: string | null; note?: string | null },
  ) {
    this.requireAssignmentById(assignmentId);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE mobile_count_job_assignments
         SET claim_token_revoked_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(ts, ts, assignmentId);
    this.writeClaimAudit({
      assignmentId,
      eventType: "TOKEN_REVOKED",
      operator: opts?.operator ?? null,
      note: opts?.note ?? null,
      createdAt: ts,
    });
    return { ok: true as const, revokedAt: ts };
  }

  claimAssignment(input: {
    jobUuid: string;
    assignmentUuid: string;
    claimToken: string;
    deviceId: string;
    operatorName?: string | null;
    appVersion?: string | null;
    clientTime?: string | null;
    leaseHours?: number;
  }) {
    const deviceId = input.deviceId?.trim() ?? "";
    const claimToken = input.claimToken?.trim() ?? "";
    if (!deviceId) {
      throw new MobileApiError("VALIDATION_ERROR", "缺少 deviceId", 400, [
        { field: "deviceId", message: "必填" },
      ]);
    }
    if (!claimToken) {
      throw new MobileApiError("VALIDATION_ERROR", "缺少 claimToken", 400, [
        { field: "claimToken", message: "必填" },
      ]);
    }

    const job = this.db
      .prepare(`SELECT * FROM mobile_count_jobs WHERE job_uuid = ?`)
      .get(input.jobUuid) as Record<string, unknown> | undefined;
    if (!job) {
      throw new MobileApiError("JOB_NOT_FOUND", "移动盘点任务不存在", 404);
    }
    if (job.status === "COMPLETED" || job.status === "CANCELLED") {
      throw new MobileApiError("SESSION_LOCKED", "任务已完成或取消", 409);
    }
    if (job.status === "DRAFT") {
      throw new MobileApiError("VALIDATION_ERROR", "任务尚未发布", 400);
    }

    const assignment = this.db
      .prepare(
        `SELECT * FROM mobile_count_job_assignments WHERE assignment_uuid = ? AND job_id = ?`,
      )
      .get(input.assignmentUuid, job.id) as Record<string, unknown> | undefined;
    if (!assignment) {
      throw new MobileApiError("ASSIGNMENT_NOT_FOUND", "分区任务不存在", 404);
    }

    const storedToken = String(assignment.claim_token ?? "");
    if (!storedToken || storedToken !== claimToken) {
      throw new MobileApiError("CLAIM_TOKEN_INVALID", "领取令牌无效", 403);
    }

    const expiresAt = assignment.claim_token_expires_at
      ? String(assignment.claim_token_expires_at)
      : null;
    const now = nowIso();
    if (expiresAt && expiresAt < now) {
      throw new MobileApiError("CLAIM_TOKEN_EXPIRED", "领取令牌已过期", 403);
    }

    const claimedDevice = assignment.claimed_device_id
      ? String(assignment.claimed_device_id)
      : null;
    const hasActiveClaim =
      Boolean(claimedDevice) && isActiveClaimStatus(String(assignment.status));

    // Idempotent: same device + same token retries succeed.
    if (hasActiveClaim && claimedDevice === deviceId) {
      return this.buildClaimResponse(job, assignment, { duplicate: true });
    }

    if (assignment.claim_token_revoked_at) {
      throw new MobileApiError("CLAIM_TOKEN_REVOKED", "领取令牌已作废", 403);
    }

    if (hasActiveClaim && claimedDevice !== deviceId) {
      throw new MobileApiError(
        "ASSIGNMENT_ALREADY_CLAIMED",
        "该分区已被其他设备领取",
        409,
        [{ field: "claimedDeviceId", message: claimedDevice ?? "" }],
      );
    }

    const claimId = newUuid("CLM");
    const leaseHours = input.leaseHours ?? DEFAULT_OFFLINE_LEASE_HOURS;
    const leaseExpiresAt = addHours(now, leaseHours);
    const oneTime = Number(assignment.claim_token_one_time) !== 0;
    const operatorName = input.operatorName?.trim() || null;

    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE mobile_count_job_assignments
           SET status = CASE
                 WHEN status IN ('PENDING', 'CLAIMED') THEN 'CLAIMED'
                 ELSE status
               END,
               claimed_device_id = ?,
               claimed_operator = ?,
               claimed_at = ?,
               claim_id = ?,
               lease_expires_at = ?,
               last_sync_at = ?,
               assigned_device_id = COALESCE(NULLIF(assigned_device_id, ''), ?),
               assigned_operator = COALESCE(NULLIF(assigned_operator, ''), ?),
               claim_token_revoked_at = CASE WHEN ? = 1 THEN ? ELSE claim_token_revoked_at END,
               release_note = NULL,
               released_at = NULL,
               released_by = NULL,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          deviceId,
          operatorName,
          now,
          claimId,
          leaseExpiresAt,
          now,
          deviceId,
          operatorName,
          oneTime ? 1 : 0,
          oneTime ? now : null,
          now,
          assignment.id,
        );

      this.writeClaimAudit({
        assignmentId: Number(assignment.id),
        eventType: "CLAIMED",
        operator: operatorName,
        deviceId,
        note: input.appVersion ? `appVersion=${input.appVersion}` : null,
        createdAt: now,
      });

      if (job.status === "PUBLISHED") {
        this.db
          .prepare(
            `UPDATE mobile_count_jobs SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?`,
          )
          .run(now, job.id);
      }

      return this.db
        .prepare(`SELECT * FROM mobile_count_job_assignments WHERE id = ?`)
        .get(assignment.id) as Record<string, unknown>;
    });

    const updated = run();
    const refreshedJob = this.db
      .prepare(`SELECT * FROM mobile_count_jobs WHERE id = ?`)
      .get(job.id) as Record<string, unknown>;
    return this.buildClaimResponse(refreshedJob, updated, { duplicate: false });
  }

  releaseAssignment(
    assignmentId: number,
    opts?: { force?: boolean; operator?: string | null; note?: string | null },
  ) {
    const assignment = this.requireAssignmentById(assignmentId);
    const force = opts?.force === true;
    const status = String(assignment.status);
    if (!force && status === "UPLOADED") {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "已上传的分区需强制释放",
        409,
      );
    }
    if (status === "CANCELLED") {
      throw new MobileApiError("VALIDATION_ERROR", "分区已取消", 400);
    }
    const ts = nowIso();
    const operator = opts?.operator?.trim() || null;
    const note = opts?.note?.trim() || "released";

    this.db
      .prepare(
        `UPDATE mobile_count_job_assignments
         SET status = 'PENDING',
             claimed_device_id = NULL,
             claimed_operator = NULL,
             claimed_at = NULL,
             claim_id = NULL,
             lease_expires_at = NULL,
             last_sync_at = NULL,
             release_note = ?,
             released_at = ?,
             released_by = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(note, ts, operator, ts, assignmentId);

    this.writeClaimAudit({
      assignmentId,
      eventType: force ? "FORCE_RELEASED" : "RELEASED",
      operator,
      deviceId: assignment.claimed_device_id
        ? String(assignment.claimed_device_id)
        : null,
      note,
      createdAt: ts,
    });

    return this.getJob(Number(assignment.job_id))!;
  }

  async buildAssignmentQrPayload(
    assignment: number | Record<string, unknown>,
    serverUrl: string,
  ): Promise<AssignmentQrResult> {
    const row =
      typeof assignment === "number"
        ? this.requireAssignmentById(assignment)
        : assignment;
    const token = row.claim_token ? String(row.claim_token) : "";
    if (!token) {
      throw new MobileApiError("VALIDATION_ERROR", "请先签发领取令牌", 400);
    }
    if (row.claim_token_revoked_at) {
      throw new MobileApiError("CLAIM_TOKEN_REVOKED", "领取令牌已作废", 403);
    }
    const expiresAt = row.claim_token_expires_at
      ? String(row.claim_token_expires_at)
      : null;
    if (!expiresAt) {
      throw new MobileApiError("VALIDATION_ERROR", "领取令牌缺少过期时间", 400);
    }
    const job = this.requireJob(Number(row.job_id));
    const payload: AssignmentQrPayload = {
      type: ASSIGNMENT_QR_TYPE,
      schemaVersion: ASSIGNMENT_QR_SCHEMA_VERSION,
      serverUrl: validateServerUrl(serverUrl),
      jobId: String(job.job_uuid),
      assignmentId: String(row.assignment_uuid),
      assignmentRevision: Number(row.revision),
      assignmentCode: String(row.zone_name ?? ""),
      claimToken: token,
      expiresAt,
    };
    const json = JSON.stringify(payload);
    const logSafeJson = redactAssignmentQrJson(json);
    const dataUrl = await QRCode.toDataURL(json, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 320,
    });
    console.log(`[mobile-assignment-qr] generated ${logSafeJson}`);
    return { payload, json, dataUrl, logSafeJson };
  }

  /**
   * Attach an accepted mobile upload to a job assignment and merge into one quick order.
   */
  attachUpload(input: {
    jobUuid: string;
    assignmentUuid: string;
    assignmentRevision: number;
    uploadId: number;
    deviceId: string;
  }) {
    const job = this.db
      .prepare(`SELECT * FROM mobile_count_jobs WHERE job_uuid = ?`)
      .get(input.jobUuid) as Record<string, unknown> | undefined;
    if (!job) {
      throw new MobileApiError("JOB_NOT_FOUND", "移动盘点任务不存在", 404);
    }
    if (job.status === "COMPLETED" || job.status === "CANCELLED") {
      throw new MobileApiError("SESSION_LOCKED", "任务已完成或取消", 409);
    }
    const assignment = this.db
      .prepare(
        `SELECT * FROM mobile_count_job_assignments WHERE assignment_uuid = ? AND job_id = ?`,
      )
      .get(input.assignmentUuid, job.id) as Record<string, unknown> | undefined;
    if (!assignment) {
      throw new MobileApiError("ASSIGNMENT_NOT_FOUND", "分区任务不存在", 404);
    }
    if (input.assignmentRevision < Number(assignment.revision)) {
      throw new MobileApiError("STALE_REVISION", "assignment revision 过旧", 409);
    }

    const ts = nowIso();
    const allowMulti = Number(job.allow_multi_device) === 1;

    const priorUploads = this.db
      .prepare(`SELECT * FROM mobile_count_job_uploads WHERE assignment_id = ?`)
      .all(assignment.id) as Array<Record<string, unknown>>;
    const otherDevice = priorUploads.find(
      (u) => String(u.device_id) !== input.deviceId,
    );
    let conflictStatus: string | null = null;
    if (otherDevice && !allowMulti) {
      conflictStatus = "DEVICE_CONFLICT";
    }
    if (assignment.overlap_group === "OVERLAP") {
      conflictStatus = conflictStatus ?? "OVERLAP_REVIEW_REQUIRED";
    }

    const run = this.db.transaction(() => {
      let orderId = job.stocktake_order_id as number | null;
      if (!orderId) {
        const order = this.stocktake.createOrder({
          warehouseId: Number(job.warehouse_id),
          scopeType: "warehouse",
          countMode: "quick",
          sourceType: "mobile_quick_count",
          sourceRef: String(job.job_uuid),
          remark: `MobileJob: ${String(job.job_name)}`,
          createdBy: input.deviceId,
        });
        this.quick.start(order.id);
        orderId = order.id;
        this.db
          .prepare(
            `UPDATE mobile_count_jobs SET stocktake_order_id = ?, status = 'IN_PROGRESS', updated_at = ? WHERE id = ?`,
          )
          .run(orderId, ts, job.id);
      }

      this.db
        .prepare(
          `INSERT INTO mobile_count_job_uploads (
             job_id, assignment_id, upload_id, device_id, assignment_revision,
             conflict_status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.id,
          assignment.id,
          input.uploadId,
          input.deviceId,
          input.assignmentRevision,
          conflictStatus,
          ts,
        );

      this.db
        .prepare(
          `UPDATE mobile_count_uploads
           SET job_id = ?, assignment_id = ?, assignment_revision = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(job.id, assignment.id, input.assignmentRevision, ts, input.uploadId);

      this.db
        .prepare(
          `UPDATE mobile_count_job_assignments
           SET status = ?,
               revision = CASE WHEN revision > ? THEN revision ELSE ? END,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          conflictStatus ? "CONFLICT" : "UPLOADED",
          input.assignmentRevision,
          input.assignmentRevision,
          ts,
          assignment.id,
        );

      this.rebuildJobQuickEntries(Number(job.id), orderId!, conflictStatus);
      this.refreshJobStatus(Number(job.id));
      return this.getJob(Number(job.id))!;
    });
    return run();
  }

  canEnterReview(jobId: number): { ok: boolean; reasons: string[] } {
    const detail = this.getJob(jobId);
    if (!detail) return { ok: false, reasons: ["JOB_NOT_FOUND"] };
    const reasons: string[] = [];

    const conflictSvc = new MobileConflictService(this.db);
    conflictSvc.detect(jobId);
    if (conflictSvc.hasOpenConflicts(jobId)) {
      reasons.push("OPEN_CONFLICTS");
    }

    const assignments = detail.assignments as Array<Record<string, unknown>>;
    for (const a of assignments) {
      if (a.status === "CANCELLED") continue;
      if (a.status !== "UPLOADED") {
        reasons.push(`ASSIGNMENT_PENDING:${String(a.assignment_uuid)}`);
      }
    }
    return { ok: reasons.length === 0, reasons };
  }

  /** Public rebuild entry used after conflict resolution. */
  rebuildJobMerge(jobId: number): void {
    const job = this.requireJob(jobId);
    const orderId = job.stocktake_order_id as number | null;
    if (!orderId) return;
    this.rebuildJobQuickEntries(jobId, orderId, null);
  }

  refreshJobStatusPublic(jobId: number): void {
    this.refreshJobStatus(jobId);
  }

  private buildClaimResponse(
    job: Record<string, unknown>,
    assignment: Record<string, unknown>,
    meta: { duplicate: boolean },
  ) {
    return {
      ok: true as const,
      duplicate: meta.duplicate,
      jobId: String(job.job_uuid),
      assignmentId: String(assignment.assignment_uuid),
      assignmentRevision: Number(assignment.revision),
      claimId: String(assignment.claim_id ?? ""),
      claimedAt: String(assignment.claimed_at ?? ""),
      offlineLeaseUntil: String(assignment.lease_expires_at ?? ""),
      job: {
        jobId: job.job_uuid,
        jobName: job.job_name,
        status: job.status,
        warehouseId: job.warehouse_id,
        startsAt: job.starts_at,
        dueAt: job.due_at,
        allowMultiDevice: Number(job.allow_multi_device) === 1,
      },
      assignment: {
        assignmentId: assignment.assignment_uuid,
        zoneName: assignment.zone_name,
        locationFrom: assignment.location_from,
        locationTo: assignment.location_to,
        revision: assignment.revision,
        status: assignment.status,
        claimedDeviceId: assignment.claimed_device_id,
        claimedOperator: assignment.claimed_operator,
        leaseExpiresAt: assignment.lease_expires_at,
      },
    };
  }

  private writeClaimAudit(input: {
    assignmentId: number;
    eventType: string;
    operator?: string | null;
    deviceId?: string | null;
    note?: string | null;
    createdAt: string;
  }): void {
    try {
      this.db
        .prepare(
          `INSERT INTO mobile_assignment_claim_audit (
             assignment_id, event_type, operator, device_id, note, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.assignmentId,
          input.eventType,
          input.operator ?? null,
          input.deviceId ?? null,
          input.note ?? null,
          input.createdAt,
        );
    } catch {
      // audit table may be missing on older schemas
    }
  }

  private requireAssignmentById(assignmentId: number) {
    const row = this.db
      .prepare(`SELECT * FROM mobile_count_job_assignments WHERE id = ?`)
      .get(assignmentId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new MobileApiError("ASSIGNMENT_NOT_FOUND", "分区任务不存在", 404);
    }
    return row;
  }

  private rebuildJobQuickEntries(
    jobId: number,
    orderId: number,
    latestConflict: string | null,
  ): void {
    const ts = nowIso();
    void latestConflict;
    this.db
      .prepare(
        `UPDATE stocktake_quick_entries
         SET voided_at = ?, voided_by = ?, void_reason = ?
         WHERE stocktake_order_id = ? AND voided_at IS NULL`,
      )
      .run(ts, "mobile_job_merge", "rebuild", orderId);

    const job = this.db
      .prepare(`SELECT allow_multi_device FROM mobile_count_jobs WHERE id = ?`)
      .get(jobId) as { allow_multi_device: number };

    const mergePlan = getConflictMergePlan(this.db, jobId);

    const assignments = this.db
      .prepare(`SELECT * FROM mobile_count_job_assignments WHERE job_id = ?`)
      .all(jobId) as Array<Record<string, unknown>>;

    const totals = new Map<string, number>();

    for (const a of assignments) {
      if (a.status === "CANCELLED") continue;
      const uploads = this.db
        .prepare(
          `SELECT ju.*, u.id AS uid
           FROM mobile_count_job_uploads ju
           JOIN mobile_count_uploads u ON u.id = ju.upload_id
           WHERE ju.assignment_id = ?
           ORDER BY ju.id ASC`,
        )
        .all(a.id) as Array<Record<string, unknown>>;
      if (uploads.length === 0) continue;

      const usable = uploads.filter((u) => {
        const uploadId = Number(u.upload_id);
        if (mergePlan.skipUploadIds.has(uploadId)) return false;
        if (mergePlan.managedUploadIds.has(uploadId)) {
          return mergePlan.includeUploadIds.has(uploadId);
        }
        // Default merge (untouched by conflict records).
        if (
          u.conflict_status === "DEVICE_CONFLICT" &&
          job.allow_multi_device !== 1
        ) {
          return false;
        }
        if (
          a.overlap_group === "OVERLAP" ||
          u.conflict_status === "OVERLAP_REVIEW_REQUIRED"
        ) {
          return false;
        }
        return true;
      });

      if (usable.length === 0) continue;

      const toMerge =
        usable.length > 1 &&
        usable.some((u) => mergePlan.sumUploadIds.has(Number(u.upload_id)))
          ? usable
          : usable.length > 1 &&
              usable.every((u) =>
                mergePlan.managedUploadIds.has(Number(u.upload_id)),
              )
            ? usable
            : [usable[usable.length - 1]!];

      for (const chosen of toMerge) {
        const items = this.db
          .prepare(
            `SELECT barcode, quantity, match_status, product_id
             FROM mobile_count_upload_items
             WHERE upload_id = ? AND match_status IN ('matched','resolved')`,
          )
          .all(chosen.upload_id) as Array<{
          barcode: string;
          quantity: number;
          match_status: string;
          product_id: number | null;
        }>;
        for (const item of items) {
          const key = item.product_id
            ? `p:${item.product_id}`
            : `b:${item.barcode}`;
          totals.set(key, (totals.get(key) ?? 0) + item.quantity);
        }
      }
    }

    for (const [key, qty] of totals) {
      if (qty <= 0) continue;
      if (key.startsWith("p:")) {
        const productId = Number(key.slice(2));
        const product = this.db
          .prepare(`SELECT barcode, reference FROM products WHERE id = ?`)
          .get(productId) as
          | { barcode: string | null; reference: string }
          | undefined;
        const barcode = product?.barcode || product?.reference || key;
        this.quick.scan({
          orderId,
          barcode,
          quantity: qty,
          createdBy: "mobile_job_merge",
          deviceRef: "job-merge",
          remark: "mobile_job_merge",
          scannedAt: ts,
        });
      } else {
        this.quick.scan({
          orderId,
          barcode: key.slice(2),
          quantity: qty,
          createdBy: "mobile_job_merge",
          deviceRef: "job-merge",
          remark: "mobile_job_merge",
          scannedAt: ts,
        });
      }
    }
  }

  private refreshJobStatus(jobId: number): void {
    const assignments = this.db
      .prepare(
        `SELECT status, overlap_group FROM mobile_count_job_assignments WHERE job_id = ?`,
      )
      .all(jobId) as Array<{ status: string; overlap_group: string | null }>;
    const active = assignments.filter((a) => a.status !== "CANCELLED");
    const uploaded = active.filter((a) => a.status === "UPLOADED").length;
    const conflict = active.filter((a) => a.status === "CONFLICT").length;
    const ts = nowIso();
    let status: MobileJobStatus = "IN_PROGRESS";
    if (uploaded === 0 && conflict === 0) status = "PUBLISHED";
    else if (conflict > 0 || uploaded < active.length) {
      status = uploaded > 0 ? "PARTIALLY_RECEIVED" : "IN_PROGRESS";
    } else {
      const review = this.canEnterReview(jobId);
      status = review.ok ? "READY_FOR_REVIEW" : "PARTIALLY_RECEIVED";
    }
    this.db
      .prepare(
        `UPDATE mobile_count_jobs SET status = ?, updated_at = ? WHERE id = ?`,
      )
      .run(status, ts, jobId);
  }

  private summarize(
    _jobId: number,
    assignments: Array<Record<string, unknown>>,
    uploads: Array<Record<string, unknown>>,
  ) {
    const active = assignments.filter((a) => a.status !== "CANCELLED");
    return {
      assignmentCount: active.length,
      claimed: active.filter((a) =>
        ["CLAIMED", "IN_PROGRESS", "UPLOADED", "CONFLICT"].includes(
          String(a.status),
        ),
      ).length,
      inProgress: active.filter((a) => a.status === "IN_PROGRESS").length,
      uploaded: active.filter((a) => a.status === "UPLOADED").length,
      pending: active.filter((a) => a.status === "PENDING").length,
      conflicts: uploads.filter((u) => u.conflict_status).length,
      totalQuantity: uploads.reduce(
        (s, u) => s + Number(u.total_quantity ?? 0),
        0,
      ),
      unmatched: uploads.reduce(
        (s, u) => s + Number(u.unmatched_item_count ?? 0),
        0,
      ),
      ambiguous: uploads.reduce(
        (s, u) => s + Number(u.ambiguous_item_count ?? 0),
        0,
      ),
    };
  }

  private detectOverlaps(
    assignments: Array<{
      zoneName: string;
      locationFrom?: string | null;
      locationTo?: string | null;
    }>,
  ): Set<string> {
    const overlaps = new Set<string>();
    for (let i = 0; i < assignments.length; i++) {
      for (let j = i + 1; j < assignments.length; j++) {
        const a = assignments[i]!;
        const b = assignments[j]!;
        if (this.rangesOverlap(a, b)) {
          overlaps.add(
            `${a.locationFrom ?? ""}|${a.locationTo ?? ""}|${a.zoneName}`,
          );
          overlaps.add(
            `${b.locationFrom ?? ""}|${b.locationTo ?? ""}|${b.zoneName}`,
          );
        }
      }
    }
    return overlaps;
  }

  private rangesOverlap(
    a: {
      locationFrom?: string | null;
      locationTo?: string | null;
      zoneName: string;
    },
    b: {
      locationFrom?: string | null;
      locationTo?: string | null;
      zoneName: string;
    },
  ): boolean {
    if (a.zoneName === b.zoneName) return true;
    const af = (a.locationFrom ?? "").trim();
    const at = (a.locationTo ?? "").trim();
    const bf = (b.locationFrom ?? "").trim();
    const bt = (b.locationTo ?? "").trim();
    if (!af && !at && !bf && !bt) return false;
    if (!af || !at || !bf || !bt) {
      if (af && bf && (af.startsWith(bf) || bf.startsWith(af))) return true;
      return false;
    }
    return !(at < bf || bt < af);
  }

  /**
   * Build live inventory lines for snapshotting only — never serve this live to PDA after publish.
   */
  buildExpectedLinesFromLocations(input: {
    warehouseId: number | null;
    locationFrom?: string | null;
    locationTo?: string | null;
    limit?: number;
    offset?: number;
  }): Array<{
    barcode: string;
    expectedQuantity: number;
    expectedQuantityMinor: number;
    decimalScale: number;
    productId: string;
    productCode: string;
    productName: string;
    locationCode: string;
    locationId?: number;
    unit: string;
  }> {
    const limit = Math.min(Math.max(input.limit ?? 5000, 1), 20000);
    const offset = Math.max(input.offset ?? 0, 0);
    const from = (input.locationFrom ?? "").trim();
    const to = (input.locationTo ?? "").trim();
    const params: unknown[] = [];
    let where = "1=1";
    if (input.warehouseId != null) {
      where += " AND l.warehouse_id = ?";
      params.push(input.warehouseId);
    }
    if (from && to) {
      where += " AND l.location_code >= ? AND l.location_code <= ?";
      params.push(from, to);
    } else if (from) {
      where += " AND l.location_code >= ?";
      params.push(from);
    } else if (to) {
      where += " AND l.location_code <= ?";
      params.push(to);
    }
    params.push(limit, offset);
    const rows = this.db
      .prepare(
        `SELECT
           COALESCE(p.barcode, '') AS barcode,
           p.id AS product_id,
           p.reference AS product_code,
           p.name AS product_name,
           l.id AS location_id,
           l.location_code AS location_code,
           CAST(SUM(pl.quantity) AS INTEGER) AS expected_quantity
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         WHERE ${where}
           AND p.barcode IS NOT NULL
           AND TRIM(p.barcode) != ''
         GROUP BY p.id, p.barcode, p.reference, p.name, l.id, l.location_code
         HAVING expected_quantity > 0
         ORDER BY l.location_code ASC, p.barcode ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params) as Array<{
      barcode: string;
      product_id: number;
      product_code: string;
      product_name: string;
      location_id: number;
      location_code: string;
      expected_quantity: number;
    }>;

    // Inventory model is INTEGER → snapshot scale always 0 (no float conversion).
    return rows.map((r) => ({
      barcode: r.barcode,
      expectedQuantity: r.expected_quantity,
      expectedQuantityMinor: r.expected_quantity,
      decimalScale: 0,
      productId: String(r.product_id),
      productCode: r.product_code,
      productName: r.product_name,
      locationCode: r.location_code,
      locationId: r.location_id,
      unit: "EA",
    }));
  }

  /** Create immutable expected snapshot for an assignment (call inside transaction). */
  createExpectedSnapshotLocked(input: {
    jobId: number;
    assignmentId: number;
    warehouseId: number;
    locationFrom?: string | null;
    locationTo?: string | null;
    createdBy?: string | null;
    bumpRevision: boolean;
  }): { revision: number; checksum: string; lineCount: number } {
    const existing = this.db
      .prepare(
        `SELECT id, expected_lines_revision FROM mobile_count_expected_snapshots
         WHERE assignment_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(input.assignmentId) as
      | { id: number; expected_lines_revision: number }
      | undefined;

    // Silent refresh forbidden once counting started.
    const hasUploads = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM mobile_count_job_uploads WHERE assignment_id = ?`,
      )
      .get(input.assignmentId) as { c: number };
    if (existing && Number(hasUploads.c) > 0 && !input.bumpRevision) {
      throw new MobileApiError(
        "SNAPSHOT_LOCKED",
        "已开始盘点的任务不得静默刷新 expected 快照",
        409,
      );
    }

    const lines = this.buildExpectedLinesFromLocations({
      warehouseId: input.warehouseId,
      locationFrom: input.locationFrom ?? null,
      locationTo: input.locationTo ?? null,
      limit: 20000,
      offset: 0,
    });
    // Empty range → lock ACTUAL_ONLY snapshot (still immutable; no live recompute).
    const comparisonMode =
      lines.length === 0 ? "ACTUAL_ONLY" : "EXPECTED_COMPARISON";
    if (lines.length === 0 && input.bumpRevision) {
      // Explicit refresh with empty inventory is still a valid lock.
    }

    const rev = input.bumpRevision
      ? (existing?.expected_lines_revision ?? 0) + 1
      : (existing?.expected_lines_revision ?? 1);
    const checksum = createHash("sha256")
      .update(
        JSON.stringify(
          lines.map((l) => ({
            barcode: l.barcode,
            expectedQuantityMinor: l.expectedQuantityMinor,
            decimalScale: l.decimalScale,
            locationCode: l.locationCode,
          })),
        ),
      )
      .digest("hex");
    const ts = nowIso();
    const invRevRow = this.db
      .prepare(
        `SELECT COALESCE(MAX(revision), 0) AS r FROM product_locations`,
      )
      .get() as { r: number } | undefined;
    const invRev = Number(invRevRow?.r ?? 0);

    const snap = this.db
      .prepare(
        `INSERT INTO mobile_count_expected_snapshots (
           job_id, assignment_id, expected_lines_revision, expected_lines_checksum,
           snapshot_at, snapshot_inventory_revision, comparison_mode, line_count,
           created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.jobId,
        input.assignmentId,
        rev,
        checksum,
        ts,
        invRev,
        comparisonMode,
        lines.length,
        input.createdBy ?? null,
        ts,
      );
    const snapshotId = Number(snap.lastInsertRowid);
    const insertLine = this.db.prepare(
      `INSERT INTO mobile_count_expected_lines (
         snapshot_id, task_line_id, product_id, product_code, product_name,
         barcode, location_id, location_code, expected_quantity_minor, decimal_scale,
         unit, snapshot_inventory_revision, source_inventory_quantity, line_revision
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    let i = 0;
    for (const l of lines) {
      i += 1;
      insertLine.run(
        snapshotId,
        `TL-${input.assignmentId}-${i}`,
        l.productId,
        l.productCode,
        l.productName,
        l.barcode,
        l.locationId ?? null,
        l.locationCode,
        l.expectedQuantityMinor,
        l.decimalScale,
        l.unit,
        invRev,
        l.expectedQuantity,
      );
    }

    this.db
      .prepare(
        `UPDATE mobile_count_jobs SET
           expected_lines_revision = ?,
           expected_lines_checksum = ?,
           expected_snapshot_at = ?,
           snapshot_inventory_revision = ?,
           comparison_mode = ?,
           legacy_no_snapshot = 0,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(rev, checksum, ts, invRev, comparisonMode, ts, input.jobId);

    return { revision: rev, checksum, lineCount: lines.length };
  }

  /** Explicit admin refresh — bumps revision; forbidden if uploads exist unless force. */
  refreshExpectedSnapshot(input: {
    jobUuid: string;
    assignmentUuid: string;
    force?: boolean;
  }) {
    const asg = this.db
      .prepare(
        `SELECT a.*, j.job_uuid, j.warehouse_id, j.created_by
         FROM mobile_count_job_assignments a
         JOIN mobile_count_jobs j ON j.id = a.job_id
         WHERE a.assignment_uuid = ? AND j.job_uuid = ?`,
      )
      .get(input.assignmentUuid, input.jobUuid) as
      | {
          id: number;
          job_id: number;
          location_from: string | null;
          location_to: string | null;
          warehouse_id: number;
          created_by: string | null;
        }
      | undefined;
    if (!asg) {
      throw new MobileApiError("ASSIGNMENT_NOT_FOUND", "分区任务不存在", 404);
    }
    const hasUploads = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM mobile_count_job_uploads WHERE assignment_id = ?`,
      )
      .get(asg.id) as { c: number };
    if (Number(hasUploads.c) > 0 && !input.force) {
      throw new MobileApiError(
        "SNAPSHOT_LOCKED",
        "已开始盘点的任务不得静默刷新 expected 快照",
        409,
      );
    }
    return this.db.transaction(() =>
      this.createExpectedSnapshotLocked({
        jobId: asg.job_id,
        assignmentId: asg.id,
        warehouseId: asg.warehouse_id,
        locationFrom: asg.location_from,
        locationTo: asg.location_to,
        createdBy: asg.created_by,
        bumpRevision: true,
      }),
    )();
  }

  getExpectedLinesForAssignment(input: {
    jobUuid: string;
    assignmentUuid: string;
    limit?: number;
    cursor?: number;
  }) {
    const asg = this.db
      .prepare(
        `SELECT a.*, j.job_uuid, j.job_name, j.warehouse_id, j.status AS job_status,
                j.legacy_no_snapshot, j.id AS job_row_id
         FROM mobile_count_job_assignments a
         JOIN mobile_count_jobs j ON j.id = a.job_id
         WHERE a.assignment_uuid = ? AND j.job_uuid = ?`,
      )
      .get(input.assignmentUuid, input.jobUuid) as
      | {
          id: number;
          job_row_id: number;
          location_from: string | null;
          location_to: string | null;
          revision: number;
          warehouse_id: number;
          job_uuid: string;
          job_name: string;
          assignment_uuid: string;
          legacy_no_snapshot: number | null;
        }
      | undefined;
    if (!asg) {
      throw new MobileApiError("ASSIGNMENT_NOT_FOUND", "分区任务不存在", 404);
    }

    let snap = this.db
      .prepare(
        `SELECT * FROM mobile_count_expected_snapshots
         WHERE assignment_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(asg.id) as
      | {
          id: number;
          expected_lines_revision: number;
          expected_lines_checksum: string;
          snapshot_at: string;
          snapshot_inventory_revision: number | null;
          comparison_mode: string;
        }
      | undefined;

    // Legacy: first download generates snapshot once and locks (no live recompute later).
    if (!snap) {
      const hasUploads = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM mobile_count_job_uploads WHERE assignment_id = ?`,
        )
        .get(asg.id) as { c: number };
      if (Number(hasUploads.c) > 0 || Number(asg.legacy_no_snapshot) === 1) {
        return {
          ok: true as const,
          taskId: asg.job_uuid,
          taskCode: asg.job_name,
          taskRevision: asg.revision,
          expectedLinesRevision: 0,
          expectedLinesChecksum: "",
          countMode: "QUANTITY",
          comparisonMode: "ACTUAL_ONLY",
          legacyNoSnapshot: true,
          locationScope: {
            locationFrom: asg.location_from,
            locationTo: asg.location_to,
          },
          expectedLines: [] as Array<Record<string, unknown>>,
          nextCursor: null,
          hasMore: false,
        };
      }
      this.db.transaction(() => {
        this.createExpectedSnapshotLocked({
          jobId: asg.job_row_id,
          assignmentId: asg.id,
          warehouseId: asg.warehouse_id,
          locationFrom: asg.location_from,
          locationTo: asg.location_to,
          createdBy: null,
          bumpRevision: false,
        });
      })();
      snap = this.db
        .prepare(
          `SELECT * FROM mobile_count_expected_snapshots
           WHERE assignment_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(asg.id) as typeof snap;
    }

    if (!snap) {
      throw new MobileApiError("SNAPSHOT_EMPTY", "expected 快照不可用", 500);
    }

    const offset = Math.max(input.cursor ?? 0, 0);
    const limit = Math.min(Math.max(input.limit ?? 1000, 1), 5000);
    const rows = this.db
      .prepare(
        `SELECT * FROM mobile_count_expected_lines
         WHERE snapshot_id = ?
         ORDER BY id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(snap.id, limit + 1, offset) as Array<{
      task_line_id: string;
      product_id: string | null;
      product_code: string | null;
      product_name: string | null;
      barcode: string;
      location_id: number | null;
      location_code: string | null;
      expected_quantity_minor: number;
      decimal_scale: number;
      unit: string;
      line_revision: number;
      source_inventory_quantity: number | null;
    }>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    return {
      ok: true as const,
      taskId: asg.job_uuid,
      taskCode: asg.job_name,
      taskRevision: asg.revision,
      expectedLinesRevision: snap.expected_lines_revision,
      expectedLinesChecksum: snap.expected_lines_checksum,
      countMode: "QUANTITY",
      comparisonMode: snap.comparison_mode || "EXPECTED_COMPARISON",
      snapshotAt: snap.snapshot_at,
      snapshotInventoryRevision: snap.snapshot_inventory_revision,
      legacyNoSnapshot: false,
      locationScope: {
        locationFrom: asg.location_from,
        locationTo: asg.location_to,
      },
      expectedLines: page.map((r) => ({
        taskLineId: r.task_line_id,
        productId: r.product_id,
        productCode: r.product_code,
        productName: r.product_name,
        barcode: r.barcode,
        locationId: r.location_id,
        locationCode: r.location_code,
        expectedQuantity: r.expected_quantity_minor, // scale 0 inventory
        expectedQuantityMinor: r.expected_quantity_minor,
        decimalScale: r.decimal_scale,
        unit: r.unit,
        lineRevision: r.line_revision,
        sourceInventoryQuantity: r.source_inventory_quantity,
      })),
      nextCursor: hasMore ? offset + page.length : null,
      hasMore,
    };
  }

  private requireJob(jobId: number) {
    const job = this.db
      .prepare(`SELECT * FROM mobile_count_jobs WHERE id = ?`)
      .get(jobId) as Record<string, unknown> | undefined;
    if (!job) throw new MobileApiError("JOB_NOT_FOUND", "任务不存在", 404);
    return job;
  }
}
