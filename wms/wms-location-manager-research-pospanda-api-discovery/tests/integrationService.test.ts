import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";
import {
  canonicalJsonStringify,
  compareRevisions,
  normalizeExternalLineId,
  payloadHash,
} from "../src/services/integration/integrationUtil.js";

describe("integration util", () => {
  it("canonicalJsonStringify sorts keys so field order does not affect the hash", () => {
    expect(canonicalJsonStringify({ b: 1, a: 2 })).toBe(canonicalJsonStringify({ a: 2, b: 1 }));
    expect(payloadHash({ b: 1, a: 2 })).toBe(payloadHash({ a: 2, b: 1 }));
  });

  it("normalizeExternalLineId collapses null/undefined/blank to ''", () => {
    expect(normalizeExternalLineId(null)).toBe("");
    expect(normalizeExternalLineId(undefined)).toBe("");
    expect(normalizeExternalLineId("")).toBe("");
    expect(normalizeExternalLineId("   ")).toBe("");
    expect(normalizeExternalLineId(" L1 ")).toBe("L1");
  });

  it("compareRevisions compares numerically when possible, else as strings", () => {
    expect(compareRevisions("2", "10")).toBeLessThan(0);
    expect(compareRevisions("10", "2")).toBeGreaterThan(0);
    expect(compareRevisions(null, "1")).toBeLessThan(0);
    expect(compareRevisions("1", null)).toBeGreaterThan(0);
    expect(compareRevisions(null, null)).toBe(0);
    expect(compareRevisions("2024-01-02", "2024-01-01")).toBeGreaterThan(0);
  });
});

describe("IntegrationService", () => {
  let db: SqliteDatabase;
  let integration: IntegrationService;

  beforeEach(() => {
    db = openMemoryDatabase();
    integration = new IntegrationService(db);
  });

  it("creates and looks up a source by code, rejecting duplicates", () => {
    const source = integration.createSource({
      sourceCode: "ERP-1",
      sourceName: "Primary ERP",
      sourceType: "erp",
      connectionMode: "api",
    });
    expect(source.id).toBeGreaterThan(0);
    expect(integration.getSourceByCode("ERP-1")?.id).toBe(source.id);
    expect(() =>
      integration.createSource({
        sourceCode: "ERP-1",
        sourceName: "Dup",
        sourceType: "erp",
        connectionMode: "api",
      }),
    ).toThrow(ValidationError);
  });

  it("ensureMockSource creates once and reuses on subsequent calls", () => {
    const a = integration.ensureMockSource();
    const b = integration.ensureMockSource();
    expect(a.id).toBe(b.id);
    expect(integration.listSources()).toHaveLength(1);
  });

  it("allocates sequential job numbers with an INTJOB-YYYYMMDD-###### shape", () => {
    const source = integration.ensureMockSource();
    const job1 = integration.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "manual",
    });
    const job2 = integration.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "manual",
    });
    expect(job1.job_no).toMatch(/^INTJOB-\d{8}-\d{6}$/);
    expect(job2.job_no).not.toBe(job1.job_no);
    expect(job1.status).toBe("queued");
  });

  it("upsertExternalLink: create -> unchanged -> updated (revision advances) -> ignored (stale revision)", () => {
    const source = integration.ensureMockSource();
    const first = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      externalLineId: "L1",
      externalRevision: "1",
      payload: { qty: 5 },
    });
    expect(first.syncStatus).toBe("created");
    expect(first.wasCreated).toBe(true);

    const same = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      externalLineId: "L1",
      externalRevision: "1",
      payload: { qty: 5 },
    });
    expect(same.syncStatus).toBe("unchanged");
    expect(same.wasCreated).toBe(false);
    expect(same.link.id).toBe(first.link.id);

    const updated = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      externalLineId: "L1",
      externalRevision: "2",
      payload: { qty: 9 },
    });
    expect(updated.syncStatus).toBe("updated");
    expect(updated.link.external_revision).toBe("2");

    const stale = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      externalLineId: "L1",
      externalRevision: "1",
      payload: { qty: 100 },
    });
    expect(stale.syncStatus).toBe("ignored");
    // Stale/out-of-order payload must not clobber the already-applied revision "2" data.
    expect(stale.link.external_revision).toBe("2");
  });

  it("upsertExternalLink treats blank/undefined externalLineId as distinct from a real line id", () => {
    const source = integration.ensureMockSource();
    const header = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-2",
      payload: { header: true },
    });
    const line = integration.upsertExternalLink({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-2",
      externalLineId: "L1",
      payload: { line: true },
    });
    expect(header.link.id).not.toBe(line.link.id);
  });

  it("appendEvent writes an append-only log readable via listEvents in insertion order", () => {
    const source = integration.ensureMockSource();
    const job = integration.createJob({
      sourceId: source.id,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "manual",
    });
    integration.appendEvent({
      integrationJobId: job.id,
      sourceId: source.id,
      eventType: "test_event_1",
      status: "info",
    });
    integration.appendEvent({
      integrationJobId: job.id,
      sourceId: source.id,
      eventType: "test_event_2",
      status: "warning",
      severity: "warning",
    });
    const events = integration.listEvents(job.id);
    expect(events.map((e) => e.event_type)).toEqual(["test_event_1", "test_event_2"]);
  });

  it("createWriteback + executeMockWriteback success path acknowledges and logs an event", () => {
    const source = integration.ensureMockSource();
    const job = integration.createJob({
      sourceId: source.id,
      direction: "outbound",
      entityType: "shipment_confirmation",
      triggerType: "manual",
    });
    const wb = integration.createWriteback({
      sourceId: source.id,
      integrationJobId: job.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      eventType: "shipment_confirmed",
      payload: { trackingNo: "T1" },
    });
    expect(wb.writeback_no).toMatch(/^INTWB-\d{8}-\d{6}$/);
    expect(wb.status).toBe("pending");

    const done = integration.executeMockWriteback(wb.id, "success");
    expect(done.status).toBe("success");
    expect(done.acknowledged_at).not.toBeNull();
    expect(integration.listEvents(job.id).some((e) => e.event_type === "writeback_success")).toBe(
      true,
    );
  });

  it("executeMockWriteback failure path retries then dead-letters after 5 attempts", () => {
    const source = integration.ensureMockSource();
    const wb = integration.createWriteback({
      sourceId: source.id,
      externalEntityType: "sales_order",
      externalEntityId: "SO-1",
      eventType: "shipment_confirmed",
      payload: {},
    });
    let current = wb;
    for (let i = 0; i < 4; i += 1) {
      current = integration.executeMockWriteback(current.id, "failed", "boom");
      expect(current.status).toBe("retrying");
    }
    current = integration.executeMockWriteback(current.id, "failed", "boom");
    expect(current.status).toBe("dead_letter");
    expect(current.attempt_count).toBe(5);
  });

  describe("runMockErpSalesOrderSync", () => {
    it("creates links for new lines and reports created/unchanged/updated outcomes", () => {
      const result = integration.runMockErpSalesOrderSync({
        lines: [
          { externalOrderId: "SO-100", externalLineId: "1", externalRevision: "1", quantity: 5 },
        ],
      });
      expect(result.job.status).toBe("completed");
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]?.outcome).toBe("created");

      const again = integration.runMockErpSalesOrderSync({
        lines: [
          { externalOrderId: "SO-100", externalLineId: "1", externalRevision: "1", quantity: 5 },
        ],
      });
      expect(again.lines[0]?.outcome).toBe("unchanged");

      const revised = integration.runMockErpSalesOrderSync({
        lines: [
          { externalOrderId: "SO-100", externalLineId: "1", externalRevision: "2", quantity: 9 },
        ],
      });
      expect(revised.lines[0]?.outcome).toBe("updated");
    });

    it("flags a conflict when a picking-status order line is changed", () => {
      integration.runMockErpSalesOrderSync({
        lines: [
          {
            externalOrderId: "SO-200",
            externalLineId: "1",
            externalRevision: "1",
            orderStatus: "picking",
            quantity: 5,
          },
        ],
      });
      const result = integration.runMockErpSalesOrderSync({
        lines: [
          {
            externalOrderId: "SO-200",
            externalLineId: "1",
            externalRevision: "2",
            orderStatus: "picking",
            quantity: 9,
          },
        ],
      });
      expect(result.lines[0]?.outcome).toBe("conflict");
      expect(result.lines[0]?.reason).toBe("order_in_picking");
      expect(result.job.conflict_count).toBe(1);
    });

    it("flags a conflict when an already-shipped order line is changed", () => {
      integration.runMockErpSalesOrderSync({
        lines: [
          {
            externalOrderId: "SO-300",
            externalRevision: "1",
            orderStatus: "shipped",
            quantity: 5,
          },
        ],
      });
      const result = integration.runMockErpSalesOrderSync({
        lines: [
          {
            externalOrderId: "SO-300",
            externalRevision: "2",
            orderStatus: "shipped",
            quantity: 9,
          },
        ],
      });
      expect(result.lines[0]?.outcome).toBe("conflict");
      expect(result.lines[0]?.reason).toBe("external_update_after_shipment");
    });

    it("rejects an empty lines array", () => {
      expect(() => integration.runMockErpSalesOrderSync({ lines: [] })).toThrow(ValidationError);
    });
  });
});
