import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { StocktakeQuickService } from "../stocktake/StocktakeQuickService.js";
import { StocktakeService } from "../stocktake/StocktakeService.js";
import { MobileBarcodeMatcher } from "./MobileBarcodeMatcher.js";
import { MobileCountJobService } from "./MobileCountJobService.js";
import { buildPayloadHash } from "./MobileSettingsService.js";
import {
  aggregateActualFromEntries,
  computeDifferenceSummary,
  summariesMatch,
  type ActualAggregateInput,
  type ComparisonMode,
  type ExpectedLineInput,
} from "./MobileDifferenceService.js";
import {
  MobileApiError,
  type MobileApiSettings,
  type MobileCountUploadRow,
  type MobileMatchStatus,
  type MobileResolutionAction,
  type MobileUploadItemRow,
  type MobileUploadRequest,
  type MobileUploadStatus,
  type MobileUploadSuccessResponse,
  type MobileUploadWarning,
} from "./mobileTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function newRequestId(): string {
  return `REQ-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function newUploadId(): string {
  return `UPLOAD-${randomUUID().slice(0, 8).toUpperCase()}`;
}

export class MobileCountUploadService {
  private readonly stocktake: StocktakeService;
  private readonly quick: StocktakeQuickService;
  private readonly matcher: MobileBarcodeMatcher;
  private readonly jobs: MobileCountJobService;

  constructor(private readonly db: SqliteDatabase) {
    this.stocktake = new StocktakeService(db);
    this.quick = new StocktakeQuickService(db);
    this.matcher = new MobileBarcodeMatcher(db);
    this.jobs = new MobileCountJobService(db);
  }

  upload(
    rawBody: unknown,
    opts: {
      settings: MobileApiSettings;
      idempotencyKey: string | null;
      deviceHeader: string | null;
      requestId?: string;
    },
  ): MobileUploadSuccessResponse {
    const requestId = opts.requestId ?? newRequestId();
    const warnings: MobileUploadWarning[] = [];

    const body = this.parseBody(rawBody);
    const deviceId =
      (opts.deviceHeader?.trim() ||
        body.deviceId?.trim() ||
        "UNKNOWN-DEVICE").slice(0, 128);
    const sessionCode = body.sessionCode.trim();
    const revision =
      typeof body.revision === "number" &&
      Number.isInteger(body.revision) &&
      body.revision > 0
        ? body.revision
        : 1;
    const idempotencyKey =
      (opts.idempotencyKey?.trim() || sessionCode).slice(0, 200);
    const mobileSessionId = body.sessionId?.trim() || null;

    if (opts.settings.allowedDeviceIds.length > 0) {
      if (!opts.settings.allowedDeviceIds.includes(deviceId)) {
        throw new MobileApiError(
          "UNAUTHORIZED",
          "该设备未被授权上传",
          401,
        );
      }
    }

    if (!Array.isArray(body.items)) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "上传内容不完整：items 必须是数组",
        400,
        [{ field: "items", message: "items 必须是数组" }],
      );
    }
    const allowEmptyCount =
      Boolean(body.jobId?.trim()) && Boolean(body.assignmentId?.trim());
    if (body.items.length === 0 && !allowEmptyCount) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "上传内容不完整：items 不能为空（未扫任何条码）。请先扫码录入，或领取分区任务后再提交空盘。",
        400,
        [{ field: "items", message: "至少需要一条条码汇总" }],
      );
    }
    if (body.items.length > opts.settings.maxItems) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        `单次最多上传 ${opts.settings.maxItems} 个条码`,
        400,
        [{ field: "items", message: "超过条码数量限制" }],
      );
    }

    const normalizedItems = body.items.map((item, index) => {
      const qtyMinorRaw = (item as { quantityMinor?: unknown }).quantityMinor;
      const scaleRaw = (item as { decimalScale?: unknown }).decimalScale;
      let quantityMinor: number;
      let decimalScale: number;
      if (typeof qtyMinorRaw === "number" && Number.isInteger(qtyMinorRaw)) {
        decimalScale =
          typeof scaleRaw === "number" && Number.isInteger(scaleRaw) && scaleRaw >= 0
            ? scaleRaw
            : 0;
        quantityMinor = qtyMinorRaw;
      } else {
        const qty = item.quantity;
        if (typeof qty !== "number" || !Number.isFinite(qty)) {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "数量必须为有效数字或 quantityMinor",
            400,
            [{ field: `items[${index}].quantity`, message: "数量无效" }],
          );
        }
        if (qty < 0) {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "数量不能为负数",
            400,
            [{ field: `items[${index}].quantity`, message: "数量不能为负数" }],
          );
        }
        // Legacy integer-only payload: reject fractional to avoid silent round.
        if (!Number.isInteger(qty)) {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "小数数量必须使用 quantityMinor + decimalScale，禁止隐式 round",
            400,
            [{ field: `items[${index}].quantity`, message: "请改用 quantityMinor" }],
          );
        }
        quantityMinor = qty;
        decimalScale = 0;
      }
      if (quantityMinor <= 0) {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          "数量必须大于0",
          400,
          [{ field: `items[${index}].quantity`, message: "数量必须大于0" }],
        );
      }
      if (quantityMinor > 999_999_999) {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          "数量超过上限",
          400,
          [{ field: `items[${index}].quantity`, message: "数量过大" }],
        );
      }
      // Display/storage integer only when scale=0 (no round).
      const storageQty = decimalScale === 0 ? quantityMinor : null;
      const match = this.matcher.match(item.barcode);
      if (match.status === "invalid") {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          match.reason ?? "条码无效",
          400,
          [{ field: `items[${index}].barcode`, message: match.reason ?? "无效" }],
        );
      }
      return {
        barcode: match.barcode,
        quantity: storageQty ?? quantityMinor, // legacy field for hash/quick when scale0
        quantityMinor,
        decimalScale,
        firstScannedAt: item.firstScannedAt ?? null,
        lastScannedAt: item.lastScannedAt ?? null,
        match,
      };
    });

    // Merge duplicate barcodes in payload (sum qty) while keeping string barcodes.
    const merged = new Map<string, (typeof normalizedItems)[number]>();
    for (const item of normalizedItems) {
      const prev = merged.get(item.barcode);
      if (!prev) {
        merged.set(item.barcode, item);
      } else {
        if (prev.decimalScale !== item.decimalScale) {
          const scale = Math.max(prev.decimalScale, item.decimalScale);
          const a =
            prev.quantityMinor *
            10 ** (scale - prev.decimalScale);
          const b =
            item.quantityMinor *
            10 ** (scale - item.decimalScale);
          merged.set(item.barcode, {
            ...prev,
            decimalScale: scale,
            quantityMinor: a + b,
            quantity: scale === 0 ? a + b : a + b,
          });
        } else {
          merged.set(item.barcode, {
            ...prev,
            quantityMinor: prev.quantityMinor + item.quantityMinor,
            quantity:
              prev.decimalScale === 0
                ? prev.quantityMinor + item.quantityMinor
                : prev.quantityMinor + item.quantityMinor,
          });
        }
      }
    }
    const items = [...merged.values()].filter((i) => i.quantityMinor > 0);
    if (items.length === 0) {
      const allowEmptyCount =
        Boolean(body.jobId?.trim()) && Boolean(body.assignmentId?.trim());
      if (!allowEmptyCount) {
        throw new MobileApiError(
          "VALIDATION_ERROR",
          "没有有效的盘点数量（全部为 0）。请先扫码录入后再上传。",
          400,
          [{ field: "items", message: "全部数量为0" }],
        );
      }
      warnings.push({
        code: "ZERO_COUNT_UPLOAD",
        message: "分区空盘上传：未扫到有效数量，已按 0 接收",
      });
    }

    // Server-side difference recalculation — never trust PDA summary.
    const serverDiff = this.recomputeDifferences(body, items);
    if (serverDiff.mismatch) {
      throw new MobileApiError(
        "DIFFERENCE_CALCULATION_MISMATCH",
        "PDA 与 WMS 差异计算结果不一致",
        409,
        serverDiff.details.map((d) => ({ field: "differenceSummary", message: d })),
      );
    }

    const hasTransactions =
      Array.isArray(body.transactions) && body.transactions.length > 0;
    if (!hasTransactions) {
      warnings.push({
        code: "LEGACY_TRANSACTIONS",
        message:
          "未上传流水明细（transactions）；已按 v0.1.0 汇总兼容模式接收",
      });
    }

    const payloadHash = buildPayloadHash({
      sessionCode,
      revision,
      items: items.map((i) => ({
        barcode: i.barcode,
        quantityMinor: i.quantityMinor,
        decimalScale: i.decimalScale,
      })),
    });

    if (!mobileSessionId) {
      warnings.push({
        code: "LEGACY_CLIENT",
        message: "客户端未上传稳定 sessionId；已按 sessionCode 兼容识别",
      });
    }

    // 1) Idempotency-Key is absolute: same key+hash → replay; same key+diff hash → 409.
    //    Never reuse a key for a newer revision — client must mint a new key.
    const existingByKey = this.db
      .prepare(`SELECT * FROM mobile_count_uploads WHERE idempotency_key = ?`)
      .get(idempotencyKey) as MobileCountUploadRow | undefined;

    if (existingByKey) {
      if (existingByKey.payload_hash === payloadHash) {
        return this.toSuccess(existingByKey, true, warnings);
      }
      throw new MobileApiError(
        "IDEMPOTENCY_CONFLICT",
        "该幂等键已用于不同的上传内容",
        409,
      );
    }

    // 2) Same device + session identity + revision: duplicate or conflict.
    const existingRevision = this.findUploadAtRevision(
      deviceId,
      sessionCode,
      mobileSessionId,
      revision,
    );
    if (existingRevision) {
      if (existingRevision.payload_hash === payloadHash) {
        return this.toSuccess(existingRevision, true, warnings);
      }
      throw new MobileApiError(
        "IDEMPOTENCY_CONFLICT",
        "同一设备会话 revision 已存在不同内容",
        409,
      );
    }

    // 3) Compare against latest revision of the same mobile session.
    const latest = this.findLatestSessionUpload(
      deviceId,
      sessionCode,
      mobileSessionId,
    );
    if (latest) {
      if (revision < latest.mobile_revision) {
        throw new MobileApiError(
          "STALE_REVISION",
          `上传 revision ${revision} 低于已接收的 revision ${latest.mobile_revision}`,
          409,
        );
      }
      if (revision > latest.mobile_revision) {
        const revisionResult = this.createRevisionUpload({
          previous: latest,
          body,
          items,
          deviceId,
          sessionCode,
          revision,
          payloadHash,
          idempotencyKey,
          mobileSessionId,
          hasTransactions,
          requestId,
          warnings,
          settings: opts.settings,
        });
        this.maybeAttachJob(body, deviceId, revisionResult);
        return revisionResult;
      }
    }

    const freshResult = this.createFreshUpload({
      body,
      items,
      deviceId,
      sessionCode,
      revision,
      payloadHash,
      idempotencyKey,
      mobileSessionId,
      hasTransactions,
      requestId,
      warnings,
      settings: opts.settings,
    });
    this.maybeAttachJob(body, deviceId, freshResult);
    return freshResult;
  }

  private maybeAttachJob(
    body: MobileUploadRequest,
    deviceId: string,
    result: MobileUploadSuccessResponse,
  ): void {
    if (result.duplicate) return;
    const jobId = body.jobId?.trim();
    const assignmentId = body.assignmentId?.trim();
    if (!jobId || !assignmentId) return;

    const numericId = this.db
      .prepare(`SELECT id FROM mobile_count_uploads WHERE upload_uuid = ?`)
      .get(result.uploadId) as { id: number } | undefined;
    if (!numericId) return;

    const assignmentRevision =
      typeof body.assignmentRevision === "number" &&
      Number.isInteger(body.assignmentRevision) &&
      body.assignmentRevision > 0
        ? body.assignmentRevision
        : 1;

    this.jobs.attachUpload({
      jobUuid: jobId,
      assignmentUuid: assignmentId,
      assignmentRevision,
      uploadId: numericId.id,
      deviceId,
    });
  }

  /** Prefer mobile_session_id when present; fall back to session_code. */
  private findLatestSessionUpload(
    deviceId: string,
    sessionCode: string,
    sessionId: string | null,
  ): MobileCountUploadRow | undefined {
    if (sessionId) {
      const byId = this.db
        .prepare(
          `SELECT * FROM mobile_count_uploads
           WHERE device_id = ? AND mobile_session_id = ?
           ORDER BY mobile_revision DESC LIMIT 1`,
        )
        .get(deviceId, sessionId) as MobileCountUploadRow | undefined;
      if (byId) return byId;
    }
    return this.db
      .prepare(
        `SELECT * FROM mobile_count_uploads
         WHERE device_id = ? AND mobile_session_code = ?
         ORDER BY mobile_revision DESC LIMIT 1`,
      )
      .get(deviceId, sessionCode) as MobileCountUploadRow | undefined;
  }

  private findUploadAtRevision(
    deviceId: string,
    sessionCode: string,
    sessionId: string | null,
    revision: number,
  ): MobileCountUploadRow | undefined {
    if (sessionId) {
      const byId = this.db
        .prepare(
          `SELECT * FROM mobile_count_uploads
           WHERE device_id = ? AND mobile_session_id = ? AND mobile_revision = ?`,
        )
        .get(deviceId, sessionId, revision) as
        | MobileCountUploadRow
        | undefined;
      if (byId) return byId;
    }
    return this.db
      .prepare(
        `SELECT * FROM mobile_count_uploads
         WHERE device_id = ? AND mobile_session_code = ? AND mobile_revision = ?`,
      )
      .get(deviceId, sessionCode, revision) as
      | MobileCountUploadRow
      | undefined;
  }

  listUploads(filter?: {
    status?: string;
    deviceId?: string;
    search?: string;
  }): MobileCountUploadRow[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter?.status) {
      where.push("u.status = ?");
      params.push(filter.status);
    }
    if (filter?.deviceId) {
      where.push("u.device_id = ?");
      params.push(filter.deviceId);
    }
    if (filter?.search?.trim()) {
      where.push(
        "(u.mobile_session_name LIKE ? OR u.mobile_session_code LIKE ?)",
      );
      const q = `%${filter.search.trim()}%`;
      params.push(q, q);
    }
    const sql = `
      SELECT u.*, o.order_no AS order_no
      FROM mobile_count_uploads u
      LEFT JOIN stocktake_orders o ON o.id = u.stocktake_order_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY u.created_at DESC
      LIMIT 500`;
    return this.db.prepare(sql).all(...params) as MobileCountUploadRow[];
  }

  getUpload(id: number): {
    upload: MobileCountUploadRow;
    items: MobileUploadItemRow[];
  } | null {
    const upload = this.db
      .prepare(
        `SELECT u.*, o.order_no AS order_no
         FROM mobile_count_uploads u
         LEFT JOIN stocktake_orders o ON o.id = u.stocktake_order_id
         WHERE u.id = ?`,
      )
      .get(id) as MobileCountUploadRow | undefined;
    if (!upload) return null;
    const items = this.db
      .prepare(
        `SELECT i.*,
           p.reference AS product_reference,
           p.name AS product_name
         FROM mobile_count_upload_items i
         LEFT JOIN products p ON p.id = COALESCE(i.resolution_product_id, i.product_id)
         WHERE i.upload_id = ?
         ORDER BY i.id`,
      )
      .all(id) as MobileUploadItemRow[];
    return { upload, items };
  }

  resolveItem(input: {
    uploadId: number;
    itemId: number;
    action: MobileResolutionAction;
    productId?: number | null;
    operatorName?: string | null;
    note?: string | null;
    addAsAlias?: boolean;
  }): MobileCountUploadRow {
    const detail = this.getUpload(input.uploadId);
    if (!detail) throw new MobileApiError("VALIDATION_ERROR", "上传记录不存在", 404);
    const item = detail.items.find((i) => i.id === input.itemId);
    if (!item) throw new MobileApiError("VALIDATION_ERROR", "条目不存在", 404);

    const orderId = detail.upload.stocktake_order_id;
    if (!orderId) {
      throw new MobileApiError("VALIDATION_ERROR", "尚未关联粗盘单", 400);
    }
    const order = this.stocktake.getOrder(orderId);
    if (!order) throw new MobileApiError("VALIDATION_ERROR", "粗盘单不存在", 404);
    if (order.status === "completed" || order.status === "review") {
      throw new MobileApiError(
        "SESSION_ALREADY_REVIEWED",
        "粗盘已进入审核或完成，不能再修改匹配",
        409,
      );
    }

    const ts = nowIso();
    const run = this.db.transaction(() => {
      if (input.action === "keep_pending") {
        return;
      }
      if (input.action === "ignore") {
        this.db
          .prepare(
            `UPDATE mobile_count_upload_items
             SET match_status = 'ignored', resolution = 'ignore',
                 resolved_at = ?, resolved_by = ?, resolution_note = ?
             WHERE id = ?`,
          )
          .run(ts, input.operatorName ?? null, input.note ?? null, item.id);
      } else {
        const productId = input.productId;
        if (!productId || !Number.isInteger(productId) || productId < 1) {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "请选择目标产品",
            400,
          );
        }
        const product = this.db
          .prepare(`SELECT id, barcode FROM products WHERE id = ?`)
          .get(productId) as { id: number; barcode: string | null } | undefined;
        if (!product) {
          throw new MobileApiError("VALIDATION_ERROR", "产品不存在", 400);
        }

        if (input.action === "add_alias_barcode" || input.addAsAlias) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO product_barcodes
               (product_id, barcode, label, created_at, created_by)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(
              productId,
              item.barcode,
              "mobile_resolve",
              ts,
              input.operatorName ?? null,
            );
        } else if (!product.barcode) {
          this.db
            .prepare(`UPDATE products SET barcode = ? WHERE id = ? AND barcode IS NULL`)
            .run(item.barcode, productId);
        } else if (product.barcode !== item.barcode) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO product_barcodes
               (product_id, barcode, label, created_at, created_by)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(
              productId,
              item.barcode,
              "mobile_resolve",
              ts,
              input.operatorName ?? null,
            );
        }

        this.db
          .prepare(
            `UPDATE mobile_count_upload_items
             SET match_status = 'resolved',
                 product_id = ?,
                 resolution_product_id = ?,
                 resolution = ?,
                 resolved_at = ?,
                 resolved_by = ?,
                 resolution_note = ?
             WHERE id = ?`,
          )
          .run(
            productId,
            productId,
            input.action,
            ts,
            input.operatorName ?? null,
            input.note ?? null,
            item.id,
          );

        // Import into quick entries if quantity > 0
        if (item.quantity > 0) {
          this.quick.scan({
            orderId,
            barcode: item.barcode,
            quantity: item.quantity,
            createdBy: input.operatorName ?? detail.upload.operator_name,
            deviceRef: detail.upload.device_id,
            remark: `mobile-resolve:${item.barcode}`,
            scannedAt: item.last_scanned_at ?? ts,
          });
        }
      }

      this.db
        .prepare(
          `INSERT INTO mobile_barcode_resolutions
           (upload_id, upload_item_id, barcode, action, product_id, operator_name, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.uploadId,
          item.id,
          item.barcode,
          input.action,
          input.productId ?? null,
          input.operatorName ?? null,
          input.note ?? null,
          ts,
        );

      this.refreshMatchStats(input.uploadId);
    });
    run();
    const updated = this.getUpload(input.uploadId);
    return updated!.upload;
  }

  private createFreshUpload(input: {
    body: MobileUploadRequest;
    items: Array<{
      barcode: string;
      quantity: number;
      quantityMinor: number;
      decimalScale: number;
      firstScannedAt: string | null;
      lastScannedAt: string | null;
      match: ReturnType<MobileBarcodeMatcher["match"]>;
    }>;
    deviceId: string;
    sessionCode: string;
    revision: number;
    payloadHash: string;
    idempotencyKey: string;
    mobileSessionId: string | null;
    hasTransactions: boolean;
    requestId: string;
    warnings: MobileUploadWarning[];
    settings: MobileApiSettings;
  }): MobileUploadSuccessResponse {
    const warehouseId = this.resolveWarehouseId(input.settings);
    const uploadUuid = newUploadId();
    const ts = nowIso();

    let resultRow: MobileCountUploadRow | undefined;

    try {
      const run = this.db.transaction(() => {
        const order = this.stocktake.createOrder({
          warehouseId,
          scopeType: "warehouse",
          countMode: "quick",
          sourceType: "mobile_quick_count",
          sourceRef: uploadUuid,
          remark: `Mobile: ${input.body.sessionName ?? input.sessionCode}`,
          createdBy: input.body.operatorName ?? input.deviceId,
        });

        // Snapshot + counting
        this.quick.start(order.id);

        const matched = input.items.filter((i) => i.match.status === "matched");
        const unmatched = input.items.filter(
          (i) => i.match.status === "unmatched",
        );
        const ambiguous = input.items.filter(
          (i) => i.match.status === "ambiguous",
        );

        for (const item of matched) {
          if (item.quantityMinor <= 0) continue;
          // Quick stocktake entries are INTEGER-only; never round decimals into inventory path.
          if (item.decimalScale !== 0) {
            input.warnings.push({
              code: "QUICK_ENTRY_SKIPPED_DECIMAL",
              message: `条码 ${item.barcode} 为小数数量，已保留在 mobile 上传表，未写入 quick 整数分录`,
            });
            continue;
          }
          this.quick.scan({
            orderId: order.id,
            barcode: item.barcode,
            quantity: item.quantityMinor,
            createdBy: input.body.operatorName ?? null,
            deviceRef: input.deviceId,
            remark: "mobile_upload",
            scannedAt: item.lastScannedAt ?? ts,
          });
        }

        const status = this.deriveStatus(
          matched.length,
          unmatched.length,
          ambiguous.length,
        );
        const totalQty = input.items.reduce((s, i) => s + i.quantityMinor, 0);
        const txCount = input.hasTransactions
          ? (input.body.transactions?.length ?? 0)
          : 0;

        const hasCatalogVersion = (
          this.db.prepare(`PRAGMA table_info(mobile_count_uploads)`).all() as Array<{
            name: string;
          }>
        ).some((c) => c.name === "catalog_version");
        const catalogVersion = input.body.catalogVersion?.trim() || null;
        const metadataJson = JSON.stringify({
          schemaVersion: input.body.schemaVersion ?? 1,
          summary: input.body.summary ?? null,
          createdAt: input.body.createdAt ?? null,
          completedAt: input.body.completedAt ?? null,
          hasTransactions: input.hasTransactions,
          jobId: input.body.jobId ?? null,
          assignmentId: input.body.assignmentId ?? null,
        });

        const insert = hasCatalogVersion
          ? this.db
              .prepare(
                `INSERT INTO mobile_count_uploads (
                   upload_uuid, idempotency_key, device_id, mobile_session_id,
                   mobile_session_code, mobile_session_name, mobile_revision,
                   payload_hash, operator_name, app_version, stocktake_order_id,
                   status, received_item_count, received_transaction_count,
                   matched_item_count, unmatched_item_count, ambiguous_item_count,
                   total_quantity, request_id, last_error, raw_metadata_json,
                   catalog_version, created_at, completed_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
              )
              .run(
                uploadUuid,
                input.idempotencyKey,
                input.deviceId,
                input.mobileSessionId,
                input.sessionCode,
                input.body.sessionName ?? null,
                input.revision,
                input.payloadHash,
                input.body.operatorName ?? null,
                input.body.appVersion ?? null,
                order.id,
                status,
                input.items.length,
                txCount,
                matched.length,
                unmatched.length,
                ambiguous.length,
                totalQty,
                input.requestId,
                metadataJson,
                catalogVersion,
                ts,
                ts,
              )
          : this.db
              .prepare(
                `INSERT INTO mobile_count_uploads (
                   upload_uuid, idempotency_key, device_id, mobile_session_id,
                   mobile_session_code, mobile_session_name, mobile_revision,
                   payload_hash, operator_name, app_version, stocktake_order_id,
                   status, received_item_count, received_transaction_count,
                   matched_item_count, unmatched_item_count, ambiguous_item_count,
                   total_quantity, request_id, last_error, raw_metadata_json,
                   created_at, completed_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`,
              )
              .run(
                uploadUuid,
                input.idempotencyKey,
                input.deviceId,
                input.mobileSessionId,
                input.sessionCode,
                input.body.sessionName ?? null,
                input.revision,
                input.payloadHash,
                input.body.operatorName ?? null,
                input.body.appVersion ?? null,
                order.id,
                status,
                input.items.length,
                txCount,
                matched.length,
                unmatched.length,
                ambiguous.length,
                totalQty,
                input.requestId,
                metadataJson,
                ts,
                ts,
              );

        const uploadId = Number(insert.lastInsertRowid);
        const hasMinorCol = (
          this.db.prepare(`PRAGMA table_info(mobile_count_upload_items)`).all() as Array<{
            name: string;
          }>
        ).some((c) => c.name === "quantity_minor");
        const insertItem = hasMinorCol
          ? this.db.prepare(
              `INSERT INTO mobile_count_upload_items (
                 upload_id, barcode, quantity, quantity_minor, decimal_scale,
                 first_scanned_at, last_scanned_at,
                 match_status, product_id, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
          : this.db.prepare(
              `INSERT INTO mobile_count_upload_items (
                 upload_id, barcode, quantity, first_scanned_at, last_scanned_at,
                 match_status, product_id, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            );
        for (const item of input.items) {
          if (hasMinorCol) {
            insertItem.run(
              uploadId,
              item.barcode,
              item.decimalScale === 0 ? item.quantityMinor : 0,
              item.quantityMinor,
              item.decimalScale,
              item.firstScannedAt,
              item.lastScannedAt,
              item.match.status as MobileMatchStatus,
              item.match.productId,
              ts,
            );
          } else {
            insertItem.run(
              uploadId,
              item.barcode,
              item.quantity,
              item.firstScannedAt,
              item.lastScannedAt,
              item.match.status as MobileMatchStatus,
              item.match.productId,
              ts,
            );
          }
        }

        if (input.hasTransactions && input.body.transactions) {
          const insertTx = this.db.prepare(
            `INSERT INTO mobile_count_upload_transactions (
               upload_id, transaction_uuid, barcode, quantity_delta,
               operation_type, source, note, created_at_remote,
               is_reversed, reversed_transaction_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const tx of input.body.transactions) {
            insertTx.run(
              uploadId,
              tx.transactionUuid ?? null,
              String(tx.barcode ?? "").trim(),
              Number(tx.quantityDelta) || 0,
              tx.operationType ?? null,
              tx.source ?? null,
              tx.note ?? null,
              tx.createdAt ?? null,
              tx.isReversed ? 1 : 0,
              tx.reversedTransactionId ?? null,
              ts,
            );
          }
        }

        resultRow = this.db
          .prepare(
            `SELECT u.*, o.order_no AS order_no
             FROM mobile_count_uploads u
             LEFT JOIN stocktake_orders o ON o.id = u.stocktake_order_id
             WHERE u.id = ?`,
          )
          .get(uploadId) as MobileCountUploadRow;
      });
      run();
    } catch (err) {
      if (err instanceof MobileApiError) throw err;
      const msg =
        err instanceof Error ? err.message : "数据库写入失败";
      console.error("[mobile] upload failed:", msg);
      throw new MobileApiError(
        "DATABASE_ERROR",
        "保存失败，请稍后重试。本地盘点数据未写入电脑。",
        500,
      );
    }

    return this.toSuccess(resultRow!, false, input.warnings);
  }

  /**
   * Higher revision with a NEW Idempotency-Key.
   * Creates a new immutable upload row linked to the same quick stocktake order.
   * Never mutates prior upload rows / items / hashes.
   */
  private createRevisionUpload(input: {
    previous: MobileCountUploadRow;
    body: MobileUploadRequest;
    items: Array<{
      barcode: string;
      quantity: number;
      firstScannedAt: string | null;
      lastScannedAt: string | null;
      match: ReturnType<MobileBarcodeMatcher["match"]>;
    }>;
    deviceId: string;
    sessionCode: string;
    revision: number;
    payloadHash: string;
    idempotencyKey: string;
    mobileSessionId: string | null;
    hasTransactions: boolean;
    requestId: string;
    warnings: MobileUploadWarning[];
    settings: MobileApiSettings;
  }): MobileUploadSuccessResponse {
    const orderId = input.previous.stocktake_order_id;
    if (!orderId) {
      throw new MobileApiError(
        "INTERNAL_ERROR",
        "原上传缺少粗盘单关联",
        500,
      );
    }
    const order = this.stocktake.getOrder(orderId);
    if (!order) {
      throw new MobileApiError("VALIDATION_ERROR", "原粗盘单不存在", 404);
    }
    if (
      order.status === "review" ||
      order.status === "completed" ||
      (order.status !== "counting" && order.status !== "draft")
    ) {
      throw new MobileApiError(
        "SESSION_LOCKED",
        "该粗盘已审核或已完成，不能再接收新 revision",
        409,
      );
    }

    input.warnings.push({
      code: "REVISION_ACCEPTED",
      message: `已接收 revision ${input.revision}（前序上传 ${input.previous.upload_uuid} 保持不变）`,
    });
    const uploadUuid = newUploadId();
    const ts = nowIso();
    let resultRow: MobileCountUploadRow | undefined;

    const run = this.db.transaction(() => {
      // Snapshot previous upload immutability: do not UPDATE/DELETE previous rows.
      const prevSnapshot = this.db
        .prepare(
          `SELECT payload_hash, mobile_revision, received_item_count, total_quantity
           FROM mobile_count_uploads WHERE id = ?`,
        )
        .get(input.previous.id) as {
        payload_hash: string;
        mobile_revision: number;
        received_item_count: number;
        total_quantity: number;
      };
      const prevItemCount = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM mobile_count_upload_items WHERE upload_id = ?`,
          )
          .get(input.previous.id) as { c: number }
      ).c;

      // Replace live quick entries for this order with the new revision totals.
      this.db
        .prepare(
          `UPDATE stocktake_quick_entries
           SET voided_at = ?, voided_by = ?, void_reason = ?
           WHERE stocktake_order_id = ? AND voided_at IS NULL`,
        )
        .run(ts, "mobile_revision", `rev->${input.revision}`, orderId);

      const matched = input.items.filter((i) => i.match.status === "matched");
      for (const item of matched) {
        if (item.quantity <= 0) continue;
        this.quick.scan({
          orderId,
          barcode: item.barcode,
          quantity: item.quantity,
          createdBy: input.body.operatorName ?? null,
          deviceRef: input.deviceId,
          remark: `mobile_rev_${input.revision}`,
          scannedAt: item.lastScannedAt ?? ts,
        });
      }

      const unmatched = input.items.filter(
        (i) => i.match.status === "unmatched",
      ).length;
      const ambiguous = input.items.filter(
        (i) => i.match.status === "ambiguous",
      ).length;
      const status = this.deriveStatus(matched.length, unmatched, ambiguous);
      const totalQty = input.items.reduce((s, i) => s + i.quantity, 0);
      const txCount = input.hasTransactions
        ? (input.body.transactions?.length ?? 0)
        : 0;

      const insert = this.db
        .prepare(
          `INSERT INTO mobile_count_uploads (
             upload_uuid, idempotency_key, device_id, mobile_session_id,
             mobile_session_code, mobile_session_name, mobile_revision,
             payload_hash, operator_name, app_version, stocktake_order_id,
             status, received_item_count, received_transaction_count,
             matched_item_count, unmatched_item_count, ambiguous_item_count,
             total_quantity, request_id, last_error, raw_metadata_json,
             previous_upload_id, created_at, completed_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
        )
        .run(
          uploadUuid,
          input.idempotencyKey,
          input.deviceId,
          input.mobileSessionId,
          input.sessionCode,
          input.body.sessionName ?? null,
          input.revision,
          input.payloadHash,
          input.body.operatorName ?? null,
          input.body.appVersion ?? null,
          orderId,
          status,
          input.items.length,
          txCount,
          matched.length,
          unmatched,
          ambiguous,
          totalQty,
          input.requestId,
          JSON.stringify({
            schemaVersion: input.body.schemaVersion ?? 1,
            summary: input.body.summary ?? null,
            createdAt: input.body.createdAt ?? null,
            completedAt: input.body.completedAt ?? null,
            hasTransactions: input.hasTransactions,
            previousUploadUuid: input.previous.upload_uuid,
            previousRevision: input.previous.mobile_revision,
          }),
          input.previous.id,
          ts,
          ts,
        );

      const uploadId = Number(insert.lastInsertRowid);
      const insertItem = this.db.prepare(
        `INSERT INTO mobile_count_upload_items (
           upload_id, barcode, quantity, first_scanned_at, last_scanned_at,
           match_status, product_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const item of input.items) {
        insertItem.run(
          uploadId,
          item.barcode,
          item.quantity,
          item.firstScannedAt,
          item.lastScannedAt,
          item.match.status,
          item.match.productId,
          ts,
        );
      }

      if (input.hasTransactions && input.body.transactions) {
        const insertTx = this.db.prepare(
          `INSERT INTO mobile_count_upload_transactions (
             upload_id, transaction_uuid, barcode, quantity_delta,
             operation_type, source, note, created_at_remote,
             is_reversed, reversed_transaction_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const tx of input.body.transactions) {
          insertTx.run(
            uploadId,
            tx.transactionUuid ?? null,
            String(tx.barcode ?? "").trim(),
            Number(tx.quantityDelta) || 0,
            tx.operationType ?? null,
            tx.source ?? null,
            tx.note ?? null,
            tx.createdAt ?? null,
            tx.isReversed ? 1 : 0,
            tx.reversedTransactionId ?? null,
            ts,
          );
        }
      }

      // Assert prior upload row unchanged (immutable history).
      const afterPrev = this.db
        .prepare(
          `SELECT payload_hash, mobile_revision, received_item_count, total_quantity
           FROM mobile_count_uploads WHERE id = ?`,
        )
        .get(input.previous.id) as typeof prevSnapshot;
      const afterItemCount = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM mobile_count_upload_items WHERE upload_id = ?`,
          )
          .get(input.previous.id) as { c: number }
      ).c;
      if (
        afterPrev.payload_hash !== prevSnapshot.payload_hash ||
        afterPrev.mobile_revision !== prevSnapshot.mobile_revision ||
        afterPrev.received_item_count !== prevSnapshot.received_item_count ||
        afterPrev.total_quantity !== prevSnapshot.total_quantity ||
        afterItemCount !== prevItemCount
      ) {
        throw new MobileApiError(
          "INTERNAL_ERROR",
          "历史上传记录被意外修改",
          500,
        );
      }

      resultRow = this.db
        .prepare(
          `SELECT u.*, o.order_no AS order_no
           FROM mobile_count_uploads u
           LEFT JOIN stocktake_orders o ON o.id = u.stocktake_order_id
           WHERE u.id = ?`,
        )
        .get(uploadId) as MobileCountUploadRow;
    });
    run();
    return this.toSuccess(resultRow!, false, input.warnings);
  }

  private resolveWarehouseId(settings: MobileApiSettings): number {
    if (settings.defaultWarehouseId) {
      const wh = this.db
        .prepare(`SELECT id FROM warehouses WHERE id = ?`)
        .get(settings.defaultWarehouseId) as { id: number } | undefined;
      if (wh) return wh.id;
    }
    const first = this.db
      .prepare(`SELECT id FROM warehouses ORDER BY id LIMIT 1`)
      .get() as { id: number } | undefined;
    if (!first) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "电脑端尚未配置仓库，无法接收粗盘",
        400,
      );
    }
    return first.id;
  }

  private deriveStatus(
    matched: number,
    unmatched: number,
    ambiguous: number,
  ): MobileUploadStatus {
    if (ambiguous > 0 || unmatched > 0) {
      if (matched > 0) return "PARTIALLY_MATCHED";
      return "NEEDS_REVIEW";
    }
    return "IMPORTED";
  }

  private refreshMatchStats(uploadId: number): void {
    const stats = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN match_status IN ('matched','resolved') THEN 1 ELSE 0 END) AS matched,
           SUM(CASE WHEN match_status = 'unmatched' THEN 1 ELSE 0 END) AS unmatched,
           SUM(CASE WHEN match_status = 'ambiguous' THEN 1 ELSE 0 END) AS ambiguous
         FROM mobile_count_upload_items WHERE upload_id = ?`,
      )
      .get(uploadId) as {
      matched: number;
      unmatched: number;
      ambiguous: number;
    };
    const status = this.deriveStatus(
      Number(stats.matched ?? 0),
      Number(stats.unmatched ?? 0),
      Number(stats.ambiguous ?? 0),
    );
    this.db
      .prepare(
        `UPDATE mobile_count_uploads SET
           matched_item_count = ?,
           unmatched_item_count = ?,
           ambiguous_item_count = ?,
           status = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        Number(stats.matched ?? 0),
        Number(stats.unmatched ?? 0),
        Number(stats.ambiguous ?? 0),
        status,
        nowIso(),
        uploadId,
      );
  }

  private recomputeDifferences(
    body: MobileUploadRequest,
    items: Array<{
      barcode: string;
      quantity: number;
      quantityMinor: number;
      decimalScale: number;
    }>,
  ): {
    mismatch: boolean;
    details: string[];
    summary: ReturnType<typeof computeDifferenceSummary>;
  } {
    const comparisonMode: ComparisonMode =
      body.comparisonMode === "EXPECTED_COMPARISON"
        ? "EXPECTED_COMPARISON"
        : body.jobId || body.assignmentId
          ? "EXPECTED_COMPARISON"
          : "ACTUAL_ONLY";

    let actual: ActualAggregateInput[];
    if (Array.isArray(body.actualEntries) && body.actualEntries.length > 0) {
      actual = aggregateActualFromEntries(
        body.actualEntries.map((e) => {
          const row: {
            barcode: string;
            quantity: number;
            quantityMinor?: number;
            decimalScale?: number;
            undone?: boolean;
            isReversed?: boolean;
            note: string | null;
          } = {
            barcode: e.barcode,
            quantity: e.quantity,
            note: e.note ?? null,
          };
          const qm = (e as { quantityMinor?: number }).quantityMinor;
          const ds = (e as { decimalScale?: number }).decimalScale;
          if (typeof qm === "number") row.quantityMinor = qm;
          if (typeof ds === "number") row.decimalScale = ds;
          if (e.undone === true) {
            row.undone = true;
            row.isReversed = true;
          }
          return row;
        }),
      );
    } else if (Array.isArray(body.transactions) && body.transactions.length > 0) {
      actual = aggregateActualFromEntries(
        body.transactions.map((t) => {
          const row: {
            barcode: string;
            quantity: number;
            quantityMinor?: number;
            decimalScale?: number;
            isReversed: boolean;
            note: string | null;
          } = {
            barcode: t.barcode,
            quantity: t.quantityDelta,
            isReversed: t.isReversed === true,
            note: t.note ?? null,
          };
          const qm = (t as { quantityMinor?: number }).quantityMinor;
          const ds = (t as { decimalScale?: number }).decimalScale;
          if (typeof qm === "number") row.quantityMinor = qm;
          if (typeof ds === "number") row.decimalScale = ds;
          return row;
        }),
      );
    } else {
      actual = items.map((i) => ({
        barcode: i.barcode,
        actualQuantity: i.decimalScale === 0 ? i.quantityMinor : 0,
        actualQuantityMinor: i.quantityMinor,
        decimalScale: i.decimalScale,
      }));
    }

    if (Array.isArray(body.unknownProducts)) {
      const unknownSet = new Set(
        body.unknownProducts.map((u) => u.barcode.trim()).filter(Boolean),
      );
      actual = actual.map((a) => {
        if (!unknownSet.has(a.barcode)) return a;
        const u = body.unknownProducts!.find(
          (x) => x.barcode.trim() === a.barcode,
        );
        return {
          ...a,
          isUnknown: true,
          tempName: u?.tempName ?? a.tempName ?? null,
        };
      });
    }

    const expected: ExpectedLineInput[] =
      comparisonMode === "EXPECTED_COMPARISON"
        ? this.loadExpectedLinesForUpload(body)
        : [];

    const summary = computeDifferenceSummary({
      comparisonMode,
      expected,
      actual,
    });

    // ACTUAL_ONLY local free counts: only validate if client sent a summary.
    if (comparisonMode === "ACTUAL_ONLY" && !body.differenceSummary) {
      return { mismatch: false, details: [], summary };
    }

    const match = summariesMatch(summary, body.differenceSummary ?? undefined);
    return {
      mismatch: !match.ok,
      details: match.details,
      summary,
    };
  }

  private loadExpectedLinesForUpload(
    body: MobileUploadRequest,
  ): ExpectedLineInput[] {
    if (!body.assignmentId && !body.jobId) return [];
    try {
      const asg = this.db
        .prepare(
          `SELECT a.id AS assignment_id, a.location_from, a.location_to, j.warehouse_id,
                  j.legacy_no_snapshot
           FROM mobile_count_job_assignments a
           JOIN mobile_count_jobs j ON j.id = a.job_id
           WHERE a.assignment_uuid = ? OR j.job_uuid = ?
           LIMIT 1`,
        )
        .get(body.assignmentId ?? "", body.jobId ?? "") as
        | {
            assignment_id: number;
            location_from: string | null;
            location_to: string | null;
            warehouse_id: number | null;
            legacy_no_snapshot: number | null;
          }
        | undefined;
      if (!asg) return [];
      if (Number(asg.legacy_no_snapshot) === 1) return [];

      const snap = this.db
        .prepare(
          `SELECT id FROM mobile_count_expected_snapshots
           WHERE assignment_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(asg.assignment_id) as { id: number } | undefined;
      if (!snap) return [];

      const rows = this.db
        .prepare(
          `SELECT barcode, expected_quantity_minor, decimal_scale, product_id,
                  product_code, product_name, location_code
           FROM mobile_count_expected_lines WHERE snapshot_id = ?`,
        )
        .all(snap.id) as Array<{
        barcode: string;
        expected_quantity_minor: number;
        decimal_scale: number;
        product_id: string | null;
        product_code: string | null;
        product_name: string | null;
        location_code: string | null;
      }>;

      return rows.map((r) => ({
        barcode: r.barcode,
        expectedQuantity:
          r.decimal_scale === 0 ? r.expected_quantity_minor : 0,
        expectedQuantityMinor: r.expected_quantity_minor,
        decimalScale: r.decimal_scale,
        productId: r.product_id,
        productCode: r.product_code,
        productName: r.product_name,
        locationCode: r.location_code,
      }));
    } catch {
      return [];
    }
  }

  private parseBody(raw: unknown): MobileUploadRequest {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "上传内容不完整",
        400,
      );
    }
    const o = raw as Record<string, unknown>;
    const sessionCode =
      typeof o.sessionCode === "string"
        ? o.sessionCode
        : typeof o.session_code === "string"
          ? o.session_code
          : "";
    if (!sessionCode.trim()) {
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "缺少 sessionCode",
        400,
        [{ field: "sessionCode", message: "必填" }],
      );
    }
    return {
      schemaVersion:
        typeof o.schemaVersion === "number" ? o.schemaVersion : 1,
      sessionId:
        typeof o.sessionId === "string"
          ? o.sessionId
          : typeof o.session_id === "string"
            ? o.session_id
            : null,
      sessionCode: sessionCode.trim(),
      sessionName:
        typeof o.sessionName === "string"
          ? o.sessionName
          : typeof o.session_name === "string"
            ? o.session_name
            : null,
      operatorName:
        typeof o.operatorName === "string"
          ? o.operatorName
          : typeof o.operator_name === "string"
            ? o.operator_name
            : null,
      deviceId:
        typeof o.deviceId === "string"
          ? o.deviceId
          : typeof o.device_id === "string"
            ? o.device_id
            : null,
      appVersion:
        typeof o.appVersion === "string" ? o.appVersion : null,
      createdAt: typeof o.createdAt === "string" ? o.createdAt : null,
      completedAt:
        typeof o.completedAt === "string" ? o.completedAt : null,
      revision: typeof o.revision === "number" ? o.revision : 1,
      jobId:
        typeof o.jobId === "string"
          ? o.jobId
          : typeof o.job_id === "string"
            ? o.job_id
            : null,
      assignmentId:
        typeof o.assignmentId === "string"
          ? o.assignmentId
          : typeof o.assignment_id === "string"
            ? o.assignment_id
            : null,
      assignmentRevision:
        typeof o.assignmentRevision === "number"
          ? o.assignmentRevision
          : typeof o.assignment_revision === "number"
            ? o.assignment_revision
            : null,
      catalogVersion:
        typeof o.catalogVersion === "string"
          ? o.catalogVersion
          : typeof o.catalog_version === "string"
            ? o.catalog_version
            : null,
      items: Array.isArray(o.items)
        ? (o.items as MobileUploadRequest["items"])
        : [],
      ...(o.summary && typeof o.summary === "object"
        ? { summary: o.summary as NonNullable<MobileUploadRequest["summary"]> }
        : {}),
      ...(Array.isArray(o.transactions)
        ? {
            transactions:
              o.transactions as NonNullable<MobileUploadRequest["transactions"]>,
          }
        : {}),
      comparisonMode:
        o.comparisonMode === "EXPECTED_COMPARISON" ||
        o.comparisonMode === "ACTUAL_ONLY"
          ? o.comparisonMode
          : null,
      checksum: typeof o.checksum === "string" ? o.checksum : null,
      ...(o.differenceSummary && typeof o.differenceSummary === "object"
        ? {
            differenceSummary:
              o.differenceSummary as NonNullable<
                MobileUploadRequest["differenceSummary"]
              >,
          }
        : {}),
      ...(Array.isArray(o.actualEntries)
        ? {
            actualEntries: o.actualEntries as NonNullable<
              MobileUploadRequest["actualEntries"]
            >,
          }
        : {}),
      ...(Array.isArray(o.unknownProducts)
        ? {
            unknownProducts: o.unknownProducts as NonNullable<
              MobileUploadRequest["unknownProducts"]
            >,
          }
        : {}),
    };
  }

  private toSuccess(
    row: MobileCountUploadRow,
    duplicate: boolean,
    warnings: MobileUploadWarning[],
  ): MobileUploadSuccessResponse {
    return {
      ok: true,
      duplicate,
      uploadId: row.upload_uuid,
      stocktakeOrderId: row.stocktake_order_id,
      stocktakeOrderCode: row.order_no ?? null,
      receivedItems: row.received_item_count,
      matchedItems: row.matched_item_count,
      unmatchedItems: row.unmatched_item_count,
      ambiguousItems: row.ambiguous_item_count,
      receivedTransactions: row.received_transaction_count,
      status: row.status,
      warnings,
    };
  }
}
