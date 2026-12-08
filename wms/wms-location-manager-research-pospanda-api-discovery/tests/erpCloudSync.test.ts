import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErpCloudSyncService } from "../src/services/mobile/ErpCloudSyncService.js";

function makeDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE warehouses (id INTEGER PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE stocktake_orders (id INTEGER PRIMARY KEY, warehouse_id INTEGER);
    CREATE TABLE mobile_count_uploads (
      id INTEGER PRIMARY KEY, upload_uuid TEXT, mobile_session_code TEXT, device_id TEXT,
      operator_name TEXT, created_at TEXT, completed_at TEXT, stocktake_order_id INTEGER
    );
    CREATE TABLE mobile_count_upload_items (
      id INTEGER PRIMARY KEY, upload_id INTEGER, barcode TEXT, quantity_minor INTEGER,
      decimal_scale INTEGER, match_status TEXT, resolution_product_id INTEGER, product_id INTEGER
    );
    CREATE TABLE products (id INTEGER PRIMARY KEY, reference TEXT, name TEXT);
    CREATE TABLE wms_cloud_sync_outbox (
      upload_uuid TEXT PRIMARY KEY, payload_json TEXT NOT NULL, status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL,
      last_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, synced_at TEXT
    );
    INSERT INTO warehouses VALUES (1, 'MAIN');
    INSERT INTO stocktake_orders VALUES (1, 1);
    INSERT INTO mobile_count_uploads VALUES
      (1, 'UPLOAD-1', 'COUNT-1', 'PDA-1', 'Test', '2026-12-08T10:00:00Z', NULL, 1);
    INSERT INTO products VALUES (1, 'SKU-1', 'Test item');
    INSERT INTO mobile_count_upload_items VALUES
      (1, 1, '8050000000100', 125, 1, 'matched', NULL, 1);
  `);
  return db;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SIGLOW_ERP_SYNC_URL;
  delete process.env.SIGLOW_ERP_SYNC_TOKEN;
});

describe("ERP cloud outbox", () => {
  it("retries local PDA uploads to ERP and preserves exact count units", async () => {
    process.env.SIGLOW_ERP_SYNC_URL = "https://erp.example.test/api/v1/integrations/wms/count-uploads/";
    process.env.SIGLOW_ERP_SYNC_TOKEN = "test-token";
    const fetchMock = vi.fn().mockResolvedValue(new Response("{\"duplicate\":false}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const db = makeDb();
    try {
      const sync = new ErpCloudSyncService(db as never);
      sync.enqueueUpload("UPLOAD-1");
      await sync.syncPending();

      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(process.env.SIGLOW_ERP_SYNC_URL);
      expect((request.headers as Record<string, string>).Authorization).toBe("Token test-token");
      expect(JSON.parse(String(request.body))).toMatchObject({
        uploadId: "UPLOAD-1",
        warehouseCode: "MAIN",
        items: [{ barcode: "8050000000100", quantityMinor: 125, decimalScale: 1 }],
      });
      expect(db.prepare("SELECT status FROM wms_cloud_sync_outbox").get()).toEqual({ status: "synced" });
    } finally {
      db.close();
    }
  });

  it("retains failed uploads and records a retry time", async () => {
    process.env.SIGLOW_ERP_SYNC_URL = "https://erp.example.test/api/v1/integrations/wms/count-uploads/";
    process.env.SIGLOW_ERP_SYNC_TOKEN = "test-token";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    const db = makeDb();
    try {
      const sync = new ErpCloudSyncService(db as never);
      sync.enqueueUpload("UPLOAD-1");
      await sync.syncPending();

      const row = db.prepare("SELECT status, attempt_count, last_error FROM wms_cloud_sync_outbox").get() as {
        status: string; attempt_count: number; last_error: string;
      };
      expect(row.status).toBe("pending");
      expect(row.attempt_count).toBe(1);
      expect(row.last_error).toContain("503");
    } finally {
      db.close();
    }
  });
});
