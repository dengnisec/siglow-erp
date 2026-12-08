import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { MobileBarcodeMatcher } from "../mobile/MobileBarcodeMatcher.js";

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeScan(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d+\.0+$/.test(trimmed)) return trimmed.slice(0, trimmed.indexOf("."));
  return trimmed;
}

export type PutawayPdaAssignmentInput = {
  taskId: number;
  locationId: number;
  quantity?: number;
  runId?: number | null;
};

export type PutawayPdaLookupHit = {
  found: true;
  taskId: number;
  taskNo: string;
  productId: number;
  productReference: string;
  productName: string;
  barcode: string | null;
  quantity: number;
  remainingQuantity: number;
  locationId: number;
  locationCode: string;
  sourceLocationCode: string | null;
};

export type PutawayPdaLookupMiss = {
  found: false;
  query: string;
  reason: "empty" | "unknown_sku" | "no_putaway_task";
};

export type PutawayPdaLookupResult = PutawayPdaLookupHit | PutawayPdaLookupMiss;

export type PutawayPdaListItem = {
  taskId: number;
  taskNo: string;
  productReference: string;
  productName: string;
  barcode: string | null;
  quantity: number;
  remainingQuantity: number;
  locationId: number;
  locationCode: string;
};

/**
 * Publishes recommended/actual putaway locations for PDA scan lookup.
 * Never mutates inventory.
 */
export class PutawayPdaService {
  private readonly matcher: MobileBarcodeMatcher;

  constructor(private readonly db: SqliteDatabase) {
    this.matcher = new MobileBarcodeMatcher(db);
  }

  publish(input: {
    warehouseId: number;
    items: PutawayPdaAssignmentInput[];
    actor?: string | null;
  }): { count: number } {
    if (!Number.isInteger(input.warehouseId) || input.warehouseId < 1) {
      throw new ValidationError("warehouse_required");
    }
    const ts = nowIso();
    const actor = input.actor ?? null;
    const upsert = this.db.prepare(
      `INSERT INTO putaway_pda_assignments (
         warehouse_id, task_id, product_id, location_id, quantity, run_id, published_at, published_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         warehouse_id = excluded.warehouse_id,
         product_id = excluded.product_id,
         location_id = excluded.location_id,
         quantity = excluded.quantity,
         run_id = excluded.run_id,
         published_at = excluded.published_at,
         published_by = excluded.published_by`,
    );
    const loadTask = this.db.prepare(
      `SELECT id, warehouse_id, product_id, quantity_to_putaway, quantity_putaway, status
       FROM putaway_tasks WHERE id = ?`,
    );
    const locOk = this.db.prepare(
      `SELECT id FROM locations WHERE id = ? AND warehouse_id = ? AND status = 'active'`,
    );

    const run = this.db.transaction(() => {
      let count = 0;
      for (const item of input.items) {
        const task = loadTask.get(item.taskId) as
          | {
              id: number;
              warehouse_id: number;
              product_id: number;
              quantity_to_putaway: number;
              quantity_putaway: number;
              status: string;
            }
          | undefined;
        if (!task) throw new ValidationError("putaway_task_not_found");
        if (task.warehouse_id !== input.warehouseId) {
          throw new ValidationError("warehouse_mismatch");
        }
        if (["completed", "cancelled"].includes(task.status)) continue;
        const remaining = task.quantity_to_putaway - task.quantity_putaway;
        if (remaining <= 0) continue;
        if (!locOk.get(item.locationId, input.warehouseId)) {
          throw new ValidationError("unknown_location");
        }
        const qty =
          item.quantity != null && item.quantity > 0
            ? Math.min(item.quantity, remaining)
            : remaining;
        upsert.run(
          input.warehouseId,
          task.id,
          task.product_id,
          item.locationId,
          qty,
          item.runId ?? null,
          ts,
          actor,
        );
        count += 1;
      }
      this.db
        .prepare(
          `DELETE FROM putaway_pda_assignments
           WHERE warehouse_id = ?
             AND task_id IN (
               SELECT id FROM putaway_tasks
               WHERE warehouse_id = ?
                 AND (status IN ('completed', 'cancelled')
                      OR quantity_putaway >= quantity_to_putaway)
             )`,
        )
        .run(input.warehouseId, input.warehouseId);
      return count;
    });
    return { count: run() };
  }

  publishFromOpenRecommendations(warehouseId: number, actor?: string | null): { count: number } {
    const rows = this.db
      .prepare(
        `SELECT t.id AS task_id,
                t.quantity_to_putaway - t.quantity_putaway AS remaining,
                COALESCE(a.location_id, r.recommended_location_id) AS location_id,
                r.id AS run_id
         FROM putaway_tasks t
         LEFT JOIN putaway_pda_assignments a ON a.task_id = t.id
         LEFT JOIN putaway_recommendation_runs r
           ON r.id = (
             SELECT r2.id FROM putaway_recommendation_runs r2
             WHERE r2.task_id = t.id AND r2.recommended_location_id IS NOT NULL
             ORDER BY r2.id DESC LIMIT 1
           )
         WHERE t.warehouse_id = ?
           AND t.status NOT IN ('completed', 'cancelled')
           AND t.quantity_putaway < t.quantity_to_putaway
           AND COALESCE(a.location_id, r.recommended_location_id) IS NOT NULL`,
      )
      .all(warehouseId) as Array<{
      task_id: number;
      remaining: number;
      location_id: number;
      run_id: number | null;
    }>;
    return this.publish({
      warehouseId,
      ...(actor !== undefined ? { actor } : {}),
      items: rows.map((r) => ({
        taskId: r.task_id,
        locationId: r.location_id,
        quantity: r.remaining,
        runId: r.run_id,
      })),
    });
  }

  list(warehouseId: number): PutawayPdaListItem[] {
    return this.db
      .prepare(
        `SELECT a.task_id AS taskId, t.task_no AS taskNo,
                p.reference AS productReference, p.name AS productName, p.barcode AS barcode,
                a.quantity AS quantity,
                t.quantity_to_putaway - t.quantity_putaway AS remainingQuantity,
                a.location_id AS locationId, l.location_code AS locationCode
         FROM putaway_pda_assignments a
         JOIN putaway_tasks t ON t.id = a.task_id
         JOIN products p ON p.id = a.product_id
         JOIN locations l ON l.id = a.location_id
         WHERE a.warehouse_id = ?
           AND t.status NOT IN ('completed', 'cancelled')
           AND t.quantity_putaway < t.quantity_to_putaway
         ORDER BY p.reference COLLATE NOCASE`,
      )
      .all(warehouseId) as PutawayPdaListItem[];
  }

  lookup(query: string, warehouseId?: number | null): PutawayPdaLookupResult {
    const q = normalizeScan(query);
    if (!q) return { found: false, query: "", reason: "empty" };
    const productId = this.resolveProductId(q);
    if (productId == null) return { found: false, query: q, reason: "unknown_sku" };

    const row = this.db
      .prepare(
        `SELECT t.id AS taskId, t.task_no AS taskNo, t.product_id AS productId,
                p.reference AS productReference, p.name AS productName, p.barcode AS barcode,
                COALESCE(a.quantity, t.quantity_to_putaway - t.quantity_putaway) AS quantity,
                t.quantity_to_putaway - t.quantity_putaway AS remainingQuantity,
                COALESCE(a.location_id, r.recommended_location_id) AS locationId,
                COALESCE(al.location_code, rl.location_code) AS locationCode,
                sl.location_code AS sourceLocationCode
         FROM putaway_tasks t
         JOIN products p ON p.id = t.product_id
         JOIN locations sl ON sl.id = t.current_location_id
         LEFT JOIN putaway_pda_assignments a ON a.task_id = t.id
         LEFT JOIN locations al ON al.id = a.location_id
         LEFT JOIN putaway_recommendation_runs r
           ON r.id = (
             SELECT r2.id FROM putaway_recommendation_runs r2
             WHERE r2.task_id = t.id AND r2.recommended_location_id IS NOT NULL
             ORDER BY r2.id DESC LIMIT 1
           )
         LEFT JOIN locations rl ON rl.id = r.recommended_location_id
         WHERE t.product_id = ?
           AND t.status NOT IN ('completed', 'cancelled')
           AND t.quantity_putaway < t.quantity_to_putaway
           AND (? IS NULL OR t.warehouse_id = ?)
           AND COALESCE(a.location_id, r.recommended_location_id) IS NOT NULL
         ORDER BY CASE WHEN a.id IS NOT NULL THEN 0 ELSE 1 END, t.id
         LIMIT 1`,
      )
      .get(productId, warehouseId ?? null, warehouseId ?? null) as
      | Omit<PutawayPdaLookupHit, "found">
      | undefined;

    if (!row || !row.locationCode) {
      return { found: false, query: q, reason: "no_putaway_task" };
    }
    return { found: true, ...row };
  }

  private resolveProductId(scan: string): number | null {
    const match = this.matcher.match(scan);
    if (match.status === "matched" && match.productId != null) return match.productId;

    const byRef = this.db
      .prepare(
        `SELECT id FROM products WHERE reference = ? COLLATE NOCASE LIMIT 1`,
      )
      .get(scan) as { id: number } | undefined;
    if (byRef) return byRef.id;

    const byBarcode = this.db
      .prepare(
        `SELECT id FROM products WHERE barcode = ? COLLATE NOCASE LIMIT 1`,
      )
      .get(scan) as { id: number } | undefined;
    if (byBarcode) return byBarcode.id;

    const alias = this.db
      .prepare(
        `SELECT product_id AS id FROM product_barcodes WHERE barcode = ? COLLATE NOCASE LIMIT 1`,
      )
      .get(scan) as { id: number } | undefined;
    return alias?.id ?? null;
  }
}

export function buildPutawayPdaPageHtml(opts: {
  warehouseId: number | null;
  token: string | null;
}): string {
  const warehouseId = opts.warehouseId != null ? String(opts.warehouseId) : "";
  const token = opts.token ? JSON.stringify(opts.token) : "null";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"/>
  <title>上架扫码</title>
  <style>
    body { font-family: sans-serif; margin: 0; background: #111; color: #fff; }
    .wrap { padding: 12px; max-width: 640px; margin: 0 auto; }
    h1 { font-size: 1.1rem; margin: 0 0 8px; font-weight: 600; }
    input { width: 100%; box-sizing: border-box; font-size: 1.4rem; padding: 12px; border-radius: 8px; border: 0; }
    .loc { font-size: 3.2rem; font-weight: 800; letter-spacing: 1px; margin: 16px 0 8px; color: #ffe566; word-break: break-all; }
    .sku { font-size: 1.4rem; color: #9fd; }
    .meta { color: #bbb; font-size: 1rem; }
    .err { color: #ff8a80; font-size: 1.2rem; margin-top: 12px; }
    .ok { display: none; }
    .ok.show { display: block; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>扫货号 / 条码 → 显示货位</h1>
    <input id="scan" type="text" inputmode="text" autocomplete="off" autofocus placeholder="扫描或输入货号"/>
    <div id="ok" class="ok">
      <div id="loc" class="loc"></div>
      <div id="sku" class="sku"></div>
      <div id="meta" class="meta"></div>
    </div>
    <div id="err" class="err"></div>
  </div>
  <script>
    const warehouseId = ${JSON.stringify(warehouseId)};
    const token = ${token};
    const scan = document.getElementById("scan");
    const ok = document.getElementById("ok");
    const loc = document.getElementById("loc");
    const sku = document.getElementById("sku");
    const meta = document.getElementById("meta");
    const err = document.getElementById("err");
    function headers() {
      const h = { "Accept": "application/json" };
      if (token) h["Authorization"] = "Bearer " + token;
      return h;
    }
    async function lookup(q) {
      err.textContent = "";
      ok.classList.remove("show");
      const params = new URLSearchParams({ q });
      if (warehouseId) params.set("warehouseId", warehouseId);
      const res = await fetch("/api/mobile/putaway/lookup?" + params.toString(), { headers: headers() });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        err.textContent = data.message || "查询失败";
        return;
      }
      if (!data.found) {
        err.textContent = data.reason === "unknown_sku" ? "未找到该货号" : "该货号没有待上架货位";
        return;
      }
      loc.textContent = data.locationCode;
      sku.textContent = data.productReference + (data.productName ? "  " + data.productName : "");
      meta.textContent = "数量 " + data.remainingQuantity + (data.sourceLocationCode ? "  · 从 " + data.sourceLocationCode : "");
      ok.classList.add("show");
    }
    scan.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const q = scan.value.trim();
        if (q) lookup(q).then(() => { scan.select(); });
      }
    });
    scan.focus();
  </script>
</body>
</html>`;
}
