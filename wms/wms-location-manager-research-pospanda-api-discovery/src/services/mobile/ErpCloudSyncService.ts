import type { SqliteDatabase } from "../../db/connection.js";

type UploadRow = {
  upload_uuid: string;
  mobile_session_code: string;
  device_id: string;
  operator_name: string | null;
  created_at: string;
  completed_at: string | null;
  warehouse_code: string | null;
};

type OutboxRow = { upload_uuid: string; payload_json: string; attempt_count: number };

function nowIso(): string {
  return new Date().toISOString();
}

export class ErpCloudSyncService {
  private readonly endpoint = process.env.SIGLOW_ERP_SYNC_URL?.trim() ?? "";
  private readonly token = process.env.SIGLOW_ERP_SYNC_TOKEN?.trim() ?? "";
  private syncing = false;

  constructor(private readonly db: SqliteDatabase) {}

  isConfigured(): boolean {
    return Boolean(this.endpoint && this.token);
  }

  enqueueMissingUploads(): void {
    const uploads = this.db.prepare(`
      SELECT u.upload_uuid
      FROM mobile_count_uploads u
      LEFT JOIN wms_cloud_sync_outbox q ON q.upload_uuid = u.upload_uuid
      WHERE q.upload_uuid IS NULL
      ORDER BY u.created_at
      LIMIT 100
    `).all() as Array<{ upload_uuid: string }>;
    for (const upload of uploads) this.enqueueUpload(upload.upload_uuid);
  }

  enqueueUpload(uploadUuid: string): void {
    const upload = this.db.prepare(`
      SELECT u.upload_uuid, u.mobile_session_code, u.device_id, u.operator_name,
             u.created_at, u.completed_at, w.code AS warehouse_code
      FROM mobile_count_uploads u
      LEFT JOIN stocktake_orders o ON o.id = u.stocktake_order_id
      LEFT JOIN warehouses w ON w.id = o.warehouse_id
      WHERE u.upload_uuid = ?
    `).get(uploadUuid) as UploadRow | undefined;
    if (!upload) return;

    const items = this.db.prepare(`
      SELECT i.barcode, i.quantity_minor AS quantityMinor,
             i.decimal_scale AS decimalScale, i.match_status AS matchStatus,
             COALESCE(p.reference, '') AS productReference,
             COALESCE(p.name, '') AS productName
      FROM mobile_count_upload_items i
      LEFT JOIN products p ON p.id = COALESCE(i.resolution_product_id, i.product_id)
      WHERE i.upload_id = (SELECT id FROM mobile_count_uploads WHERE upload_uuid = ?)
      ORDER BY i.id
    `).all(uploadUuid) as Array<Record<string, unknown>>;
    const payload = {
      uploadId: upload.upload_uuid,
      warehouseCode: upload.warehouse_code ?? "",
      sessionCode: upload.mobile_session_code,
      deviceId: upload.device_id,
      operatorName: upload.operator_name ?? "",
      uploadedAt: upload.completed_at ?? upload.created_at,
      items,
    };
    this.db.prepare(`
      INSERT INTO wms_cloud_sync_outbox
        (upload_uuid, payload_json, status, next_attempt_at, created_at)
      VALUES (?, ?, 'pending', ?, ?)
      ON CONFLICT(upload_uuid) DO NOTHING
    `).run(uploadUuid, JSON.stringify(payload), nowIso(), nowIso());
  }

  async syncPending(): Promise<void> {
    if (!this.isConfigured() || this.syncing) return;
    this.syncing = true;
    try {
      this.enqueueMissingUploads();
      const candidates = this.db.prepare(`
        SELECT upload_uuid, payload_json, attempt_count
        FROM wms_cloud_sync_outbox
        WHERE status = 'pending' AND next_attempt_at <= ?
        ORDER BY created_at, upload_uuid
        LIMIT 25
      `).all(nowIso()) as OutboxRow[];
      for (const row of candidates) await this.send(row);
    } finally {
      this.syncing = false;
    }
  }

  private async send(row: OutboxRow): Promise<void> {
    try {
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Token ${this.token}`,
          "Idempotency-Key": row.upload_uuid,
        },
        body: row.payload_json,
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        throw new Error(`ERP returned ${response.status}: ${detail}`);
      }
      this.db.prepare(`
        UPDATE wms_cloud_sync_outbox
        SET status = 'synced', synced_at = ?, last_error = ''
        WHERE upload_uuid = ?
      `).run(nowIso(), row.upload_uuid);
    } catch (error) {
      const attempts = row.attempt_count + 1;
      const delaySeconds = Math.min(3600, 15 * 2 ** Math.min(attempts - 1, 8));
      const nextAttempt = new Date(Date.now() + delaySeconds * 1000).toISOString();
      const message = error instanceof Error ? error.message : String(error);
      this.db.prepare(`
        UPDATE wms_cloud_sync_outbox
        SET attempt_count = ?, next_attempt_at = ?, last_error = ?
        WHERE upload_uuid = ?
      `).run(attempts, nextAttempt, message.slice(0, 500), row.upload_uuid);
    }
  }
}
