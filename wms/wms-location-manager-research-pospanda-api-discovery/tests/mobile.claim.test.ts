import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  openMemoryDatabase,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  MobileApiError,
  MobileCountJobService,
} from "../src/services/mobile/index.js";

describe("MobileCountJobService assignment claim", () => {
  let db: SqliteDatabase;
  let jobs: MobileCountJobService;
  let warehouseId: number;
  let jobId: number;
  let assignmentId: number;
  let jobUuid: string;
  let assignmentUuid: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    jobs = new MobileCountJobService(db);
    const warehouses = new WarehouseRepository(db);
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    warehouseId = wh.id;

    const created = jobs.createJob({
      jobName: "Claim test",
      warehouseId,
      assignments: [{ zoneName: "A区", locationFrom: "A01", locationTo: "A20" }],
    });
    jobId = Number(created.job.id);
    jobs.publishJob(jobId);
    const a = (created.assignments as Array<Record<string, unknown>>)[0]!;
    assignmentId = Number(a.id);
    jobUuid = String(created.job.job_uuid);
    assignmentUuid = String(a.assignment_uuid);
  });

  it("claims assignment with valid token", () => {
    const issued = jobs.issueClaimToken(assignmentId, {
      ttlHours: 24,
      oneTime: true,
    });
    const claimed = jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
      operatorName: "Mario",
      appVersion: "0.1.3",
    });
    expect(claimed.ok).toBe(true);
    expect(claimed.duplicate).toBe(false);
    expect(claimed.claimId).toMatch(/^CLM-/);
    expect(claimed.assignment.status).toBe("CLAIMED");
    expect(claimed.assignment.claimedDeviceId).toBe("PDA-01");
    expect(claimed.offlineLeaseUntil).toBeTruthy();
  });

  it("rejects expired claim token", () => {
    const issued = jobs.issueClaimToken(assignmentId, { ttlHours: 1 });
    db.prepare(
      `UPDATE mobile_count_job_assignments
       SET claim_token_expires_at = ? WHERE id = ?`,
    ).run(new Date(Date.now() - 60_000).toISOString(), assignmentId);

    expect(() =>
      jobs.claimAssignment({
        jobUuid,
        assignmentUuid,
        claimToken: issued.claimToken,
        deviceId: "PDA-01",
      }),
    ).toThrow(MobileApiError);

    try {
      jobs.claimAssignment({
        jobUuid,
        assignmentUuid,
        claimToken: issued.claimToken,
        deviceId: "PDA-01",
      });
    } catch (e) {
      expect((e as MobileApiError).code).toBe("CLAIM_TOKEN_EXPIRED");
    }
  });

  it("rejects wrong claim token", () => {
    jobs.issueClaimToken(assignmentId, { ttlHours: 24 });
    try {
      jobs.claimAssignment({
        jobUuid,
        assignmentUuid,
        claimToken: "not-the-real-token",
        deviceId: "PDA-01",
      });
      expect.fail("should throw");
    } catch (e) {
      expect((e as MobileApiError).code).toBe("CLAIM_TOKEN_INVALID");
    }
  });

  it("second device cannot claim active assignment", () => {
    const issued = jobs.issueClaimToken(assignmentId, {
      ttlHours: 24,
      oneTime: false,
    });
    jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
    });
    try {
      jobs.claimAssignment({
        jobUuid,
        assignmentUuid,
        claimToken: issued.claimToken,
        deviceId: "PDA-02",
      });
      expect.fail("should throw");
    } catch (e) {
      expect((e as MobileApiError).code).toBe("ASSIGNMENT_ALREADY_CLAIMED");
    }
  });

  it("release then reclaim succeeds", () => {
    const issued = jobs.issueClaimToken(assignmentId, {
      ttlHours: 24,
      oneTime: false,
    });
    jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
      operatorName: "Mario",
    });
    jobs.releaseAssignment(assignmentId, {
      operator: "admin",
      note: "wrong device",
    });
    const row = db
      .prepare(`SELECT status, claimed_device_id, release_note FROM mobile_count_job_assignments WHERE id = ?`)
      .get(assignmentId) as {
      status: string;
      claimed_device_id: string | null;
      release_note: string | null;
    };
    expect(row.status).toBe("PENDING");
    expect(row.claimed_device_id).toBeNull();
    expect(row.release_note).toBe("wrong device");

    const again = jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-02",
      operatorName: "Luigi",
    });
    expect(again.ok).toBe(true);
    expect(again.assignment.claimedDeviceId).toBe("PDA-02");
  });

  it("does not log claim token in console", async () => {
    const issued = jobs.issueClaimToken(assignmentId, { ttlHours: 24 });
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const qr = await jobs.buildAssignmentQrPayload(
        assignmentId,
        "http://192.168.1.100:8080",
      );
      expect(qr.payload.claimToken).toBe(issued.claimToken);
      expect(qr.logSafeJson).not.toContain(issued.claimToken);
      expect(qr.logSafeJson).toContain("***REDACTED***");
      const joined = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      expect(joined).not.toContain(issued.claimToken);
      expect(joined).toContain("***REDACTED***");
    } finally {
      spy.mockRestore();
    }
  });

  it("duplicate claim same device is idempotent", () => {
    const issued = jobs.issueClaimToken(assignmentId, {
      ttlHours: 24,
      oneTime: true,
    });
    const first = jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
      operatorName: "Mario",
    });
    const second = jobs.claimAssignment({
      jobUuid,
      assignmentUuid,
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
      operatorName: "Mario",
    });
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.claimId).toBe(first.claimId);
  });
});
