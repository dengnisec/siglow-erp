import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError, normalizeBatchNo } from "../../db/validation.js";
import { InventoryAgingLayerService } from "./InventoryAgingLayerService.js";
import type {
  AgingRebuildRun,
  AgingRebuildScope,
  AgingSourceType,
} from "./agingTypes.js";

function mapRun(row: Record<string, unknown>): AgingRebuildRun {
  return {
    id: Number(row.id),
    runNo: String(row.run_no),
    mode: row.mode as AgingRebuildRun["mode"],
    status: String(row.status),
    scopeJson: (row.scope_json as string | null) ?? null,
    checkpointRelationId:
      row.checkpoint_relation_id == null ? null : Number(row.checkpoint_relation_id),
    relationsTotal: Number(row.relations_total),
    relationsDone: Number(row.relations_done),
    layersCreated: Number(row.layers_created),
    layersUnknown: Number(row.layers_unknown),
    mismatches: Number(row.mismatches),
    previewJson: (row.preview_json as string | null) ?? null,
    errorMessage: (row.error_message as string | null) ?? null,
    actor: (row.actor as string | null) ?? null,
    startedAt: (row.started_at as string | null) ?? null,
    completedAt: (row.completed_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function dayKey(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

/**
 * Safe aging rebuild: dry-run / preview / commit with checkpoint + resume.
 * Never mutates on_hand, revision, reservations, shipped_quantity, or stock txs.
 */
export class InventoryAgingRebuildService {
  private readonly layers: InventoryAgingLayerService;

  constructor(private readonly db: SqliteDatabase) {
    this.layers = new InventoryAgingLayerService(db);
  }

  getRun(id: number): AgingRebuildRun | null {
    const row = this.db
      .prepare(`SELECT * FROM inventory_aging_rebuild_runs WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRun(row) : null;
  }

  start(input: {
    mode: "dry-run" | "preview" | "commit";
    scope?: AgingRebuildScope;
    actor?: string | null;
    resumeRunId?: number | null;
  }): AgingRebuildRun {
    if (input.resumeRunId != null) {
      return this.resume(input.resumeRunId);
    }

    const now = new Date().toISOString();
    const runNo = this.nextRunNo(now);
    const scopeJson = JSON.stringify(input.scope ?? {});
    const relationIds = this.resolveRelationIds(input.scope ?? {});

    const info = this.db
      .prepare(
        `INSERT INTO inventory_aging_rebuild_runs (
           run_no, mode, status, scope_json, checkpoint_relation_id,
           relations_total, relations_done, layers_created, layers_unknown, mismatches,
           preview_json, error_message, actor, started_at, completed_at, created_at, updated_at
         ) VALUES (?, ?, 'running', ?, NULL, ?, 0, 0, 0, 0, NULL, NULL, ?, ?, NULL, ?, ?)`,
      )
      .run(
        runNo,
        input.mode,
        scopeJson,
        relationIds.length,
        input.actor ?? null,
        now,
        now,
        now,
      );

    const runId = Number(info.lastInsertRowid);
    return this.processRun(runId, relationIds, input.mode);
  }

  resume(runId: number): AgingRebuildRun {
    const run = this.getRun(runId);
    if (!run) throw new ValidationError("aging_rebuild_not_found");
    if (run.status === "completed") return run;
    if (run.status !== "paused" && run.status !== "running" && run.status !== "failed") {
      throw new ValidationError("aging_rebuild_conflict");
    }

    const scope = run.scopeJson ? (JSON.parse(run.scopeJson) as AgingRebuildScope) : {};
    const allIds = this.resolveRelationIds(scope);
    const done = new Set(
      (
        this.db
          .prepare(
            `SELECT inventory_relation_id FROM inventory_aging_rebuild_checkpoints WHERE run_id = ?`,
          )
          .all(runId) as Array<{ inventory_relation_id: number }>
      ).map((r) => r.inventory_relation_id),
    );
    const remaining = allIds.filter((id) => !done.has(id));

    this.db
      .prepare(
        `UPDATE inventory_aging_rebuild_runs
         SET status = 'running', updated_at = ?, error_message = NULL
         WHERE id = ?`,
      )
      .run(new Date().toISOString(), runId);

    return this.processRun(runId, remaining, run.mode, { append: true });
  }

  private processRun(
    runId: number,
    relationIds: number[],
    mode: "dry-run" | "preview" | "commit",
    opts?: { append?: boolean },
  ): AgingRebuildRun {
    const preview: unknown[] = [];
    let layersCreated = 0;
    let layersUnknown = 0;
    let mismatches = 0;
    let done = 0;

    if (opts?.append) {
      const cur = this.getRun(runId)!;
      layersCreated = cur.layersCreated;
      layersUnknown = cur.layersUnknown;
      mismatches = cur.mismatches;
      done = cur.relationsDone;
    }

    try {
      for (const relationId of relationIds) {
        const result = this.rebuildRelation(relationId, mode, runId);
        layersCreated += result.layersCreated;
        layersUnknown += result.layersUnknown;
        if (result.mismatch) mismatches += 1;
        done += 1;
        preview.push({
          inventoryRelationId: relationId,
          onHand: result.onHand,
          layeredRemaining: result.layeredRemaining,
          layersCreated: result.layersCreated,
          layersUnknown: result.layersUnknown,
          mismatch: result.mismatch,
        });

        const now = new Date().toISOString();
        this.db
          .prepare(
            `INSERT INTO inventory_aging_rebuild_checkpoints (
               run_id, inventory_relation_id, status, layers_created, on_hand,
               layered_remaining, detail_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(run_id, inventory_relation_id) DO UPDATE SET
               status = excluded.status,
               layers_created = excluded.layers_created,
               on_hand = excluded.on_hand,
               layered_remaining = excluded.layered_remaining,
               detail_json = excluded.detail_json`,
          )
          .run(
            runId,
            relationId,
            result.mismatch ? "error" : "done",
            result.layersCreated,
            result.onHand,
            result.layeredRemaining,
            JSON.stringify(result),
            now,
          );

        this.db
          .prepare(
            `UPDATE inventory_aging_rebuild_runs SET
               relations_done = ?, layers_created = ?, layers_unknown = ?, mismatches = ?,
               checkpoint_relation_id = ?, updated_at = ?,
               preview_json = CASE WHEN mode IN ('dry-run','preview') THEN ? ELSE preview_json END
             WHERE id = ?`,
          )
          .run(
            done,
            layersCreated,
            layersUnknown,
            mismatches,
            relationId,
            now,
            mode === "commit" ? null : JSON.stringify(preview.slice(-200)),
            runId,
          );
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE inventory_aging_rebuild_runs SET
             status = 'completed', completed_at = ?, updated_at = ?,
             preview_json = COALESCE(?, preview_json)
           WHERE id = ?`,
        )
        .run(
          now,
          now,
          mode === "commit" ? JSON.stringify({ committed: true, relations: done }) : JSON.stringify(preview),
          runId,
        );
    } catch (error) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE inventory_aging_rebuild_runs
           SET status = 'failed', error_message = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(error instanceof Error ? error.message : String(error), now, runId);
      throw error;
    }

    return this.getRun(runId)!;
  }

  /**
   * Rebuild one relation from ledger. Commit replaces derived layers.
   * Dry-run / preview compute without writing layers.
   */
  rebuildRelation(
    inventoryRelationId: number,
    mode: "dry-run" | "preview" | "commit",
    rebuildRunId?: number,
  ): {
    onHand: number;
    layeredRemaining: number;
    layersCreated: number;
    layersUnknown: number;
    mismatch: boolean;
    planned: Array<{
      sourceType: AgingSourceType;
      receivedAt: string | null;
      quantity: number;
      sourceTransactionId: number | null;
    }>;
  } {
    const pl = this.db
      .prepare(`SELECT * FROM product_locations WHERE id = ?`)
      .get(inventoryRelationId) as Record<string, unknown> | undefined;
    if (!pl) throw new ValidationError("inventory_relation_not_found");

    const productId = Number(pl.product_id);
    const locationId = Number(pl.location_id);
    const batchNo = normalizeBatchNo(pl.batch_no as string | null);
    const onHand = Number(pl.quantity);
    const warehouseId = this.layers.resolveWarehouseId(locationId);

    const txs = this.db
      .prepare(
        `SELECT id, transaction_type, quantity_delta, created_at, source_ref, source_id, correlation_id
         FROM inventory_transactions
         WHERE product_id = ? AND location_id = ?
           AND IFNULL(batch_no,'') = IFNULL(?, '')
         ORDER BY created_at ASC, id ASC`,
      )
      .all(productId, locationId, batchNo) as Array<{
      id: number;
      transaction_type: string | null;
      quantity_delta: number;
      created_at: string;
      source_ref: string | null;
      source_id: number | null;
      correlation_id: string | null;
    }>;

    type LayerPlan = {
      sourceType: AgingSourceType;
      receivedAt: string | null;
      quantity: number;
      remaining: number;
      sourceTransactionId: number | null;
      sourceId: string | null;
      expiryDate: string | null;
      allowUnknown: boolean;
    };

    const planned: LayerPlan[] = [];

    const consumeFifo = (qty: number) => {
      let left = qty;
      for (const layer of planned) {
        if (left <= 0) break;
        const take = Math.min(layer.remaining, left);
        layer.remaining -= take;
        left -= take;
      }
      return left;
    };

    for (const tx of txs) {
      const delta = Number(tx.quantity_delta);
      if (delta > 0) {
        const sourceType = this.layers.mapTransactionTypeToSource(tx.transaction_type);
        planned.push({
          sourceType,
          receivedAt: tx.created_at,
          quantity: delta,
          remaining: delta,
          sourceTransactionId: tx.id,
          sourceId: tx.source_ref ?? (tx.source_id != null ? String(tx.source_id) : null),
          expiryDate: null,
          allowUnknown: false,
        });
      } else if (delta < 0) {
        consumeFifo(-delta);
      }
    }

    let layeredRemaining = planned.reduce((s, p) => s + p.remaining, 0);
    let layersUnknown = 0;

    if (layeredRemaining < onHand) {
      const gap = onHand - layeredRemaining;
      planned.push({
        sourceType: "AGING_SOURCE_UNKNOWN",
        receivedAt: null,
        quantity: gap,
        remaining: gap,
        sourceTransactionId: null,
        sourceId: null,
        expiryDate: null,
        allowUnknown: true,
      });
      layersUnknown = 1;
      layeredRemaining = onHand;
    }

    const activePlanned = planned.filter((p) => p.remaining > 0);
    // If layered > on_hand after consume (ledger inconsistency), trim FIFO remaining for report only
    if (layeredRemaining > onHand) {
      let excess = layeredRemaining - onHand;
      for (let i = activePlanned.length - 1; i >= 0 && excess > 0; i--) {
        const layer = activePlanned[i];
        if (!layer) continue;
        const take = Math.min(layer.remaining, excess);
        layer.remaining -= take;
        excess -= take;
      }
      layeredRemaining = activePlanned.reduce((s, p) => s + p.remaining, 0);
    }

    const mismatch = layeredRemaining !== onHand;
    const layersCreated = activePlanned.filter((p) => p.remaining > 0).length;

    if (mode === "commit") {
      this.layers.deleteLayersForRelation(inventoryRelationId);
      for (const p of activePlanned) {
        if (p.remaining <= 0) continue;
        this.layers.createLayer({
          inventoryRelationId,
          warehouseId,
          locationId,
          productId,
          batchNo,
          sourceType: p.sourceType,
          sourceId: p.sourceId,
          sourceTransactionId: p.sourceTransactionId,
          receivedAt: p.receivedAt,
          quantity: p.remaining,
          expiryDate: p.expiryDate,
          rebuildRunId: rebuildRunId ?? null,
          allowUnknownReceiptDate: p.allowUnknown || p.sourceType === "AGING_SOURCE_UNKNOWN",
        });
      }
      // Ensure sync even if no layers (zero stock)
      this.layers.syncRelationDates(inventoryRelationId);

      if (mismatch) {
        this.layers.recordOpenAnomaly({
          anomalyType: "aging_layer_quantity_mismatch",
          severity: "error",
          inventoryRelationId,
          details: { onHand, layeredRemaining },
        });
      }
      if (layersUnknown > 0) {
        this.layers.recordOpenAnomaly({
          anomalyType: "aging_unknown_receipt_date",
          severity: "warning",
          inventoryRelationId,
          details: { unknownLayers: layersUnknown },
        });
      }
    }

    return {
      onHand,
      layeredRemaining,
      layersCreated,
      layersUnknown,
      mismatch,
      planned: activePlanned.map((p) => ({
        sourceType: p.sourceType,
        receivedAt: p.receivedAt,
        quantity: p.remaining,
        sourceTransactionId: p.sourceTransactionId,
      })),
    };
  }

  private resolveRelationIds(scope: AgingRebuildScope): number[] {
    if (scope.inventoryRelationIds?.length) {
      return [...new Set(scope.inventoryRelationIds)].sort((a, b) => a - b);
    }
    const where: string[] = ["1=1"];
    const params: unknown[] = [];
    if (scope.warehouseId != null) {
      where.push("l.warehouse_id = ?");
      params.push(scope.warehouseId);
    }
    if (scope.productId != null) {
      where.push("pl.product_id = ?");
      params.push(scope.productId);
    }
    if (scope.locationId != null) {
      where.push("pl.location_id = ?");
      params.push(scope.locationId);
    }
    const rows = this.db
      .prepare(
        `SELECT pl.id FROM product_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE ${where.join(" AND ")} AND pl.quantity > 0
         ORDER BY pl.id`,
      )
      .all(...params) as Array<{ id: number }>;
    return rows.map((r) => r.id);
  }

  private nextRunNo(nowIso: string): string {
    const day = dayKey(nowIso);
    const row = this.db
      .prepare(`SELECT last_seq FROM inventory_aging_rebuild_sequences WHERE day = ?`)
      .get(day) as { last_seq: number } | undefined;
    const next = (row?.last_seq ?? 0) + 1;
    if (row) {
      this.db
        .prepare(`UPDATE inventory_aging_rebuild_sequences SET last_seq = ? WHERE day = ?`)
        .run(next, day);
    } else {
      this.db
        .prepare(`INSERT INTO inventory_aging_rebuild_sequences (day, last_seq) VALUES (?, ?)`)
        .run(day, next);
    }
    return `AGR-${day}-${String(next).padStart(4, "0")}`;
  }
}
