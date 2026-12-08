import type { SqliteDatabase } from "../../db/connection.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { LayoutValidationService } from "./LayoutValidationService.js";
import { assertNoRackOverlap } from "./geometry.js";
import {
  type BindingRow,
  type BlockRow,
  type LayoutRow,
  mapBindingRow,
  mapBlockRow,
  mapLayoutRow,
} from "./WarehouseFloorMapService.js";
import { WarehouseMapDiffService } from "./WarehouseMapDiffService.js";
import {
  DiffChangeType,
  FloorMapBlockType,
  type FloorMapDiffResult,
  type FloorMapDiffSummary,
  type FloorMapDraftSavePayload,
  type FloorMapLayout,
  type LayoutSnapshot,
  type LayoutValidationIssue,
  type PublishDraftResult,
  type PublishHighRiskFlags,
  PublishStatus,
} from "./types.js";

/** deletedBlockRatio strictly above this fraction is flagged as high-risk on publish. */
const HIGH_RISK_DELETED_BLOCK_RATIO = 0.5;

interface LayoutVersionRow {
  id: number;
  layout_id: number;
  version_number: number;
  status: string;
  snapshot_json: string;
  background_snapshot_json: string | null;
  created_by: string | null;
  created_at: string;
  note: string | null;
  source_version_id: number | null;
  diff_summary_json?: string | null;
  publish_note?: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function mapVersionRow(row: LayoutVersionRow) {
  return {
    id: row.id,
    layoutId: row.layout_id,
    versionNumber: row.version_number,
    status: row.status as "PUBLISHED" | "ARCHIVED",
    createdBy: row.created_by,
    createdAt: row.created_at,
    note: row.note,
    sourceVersionId: row.source_version_id,
    diffSummary: row.diff_summary_json
      ? (JSON.parse(row.diff_summary_json) as FloorMapDiffSummary)
      : null,
  };
}

/**
 * Stage 17.2: draft / publish / version-history workflow layered on top of
 * the Stage 17.1 warehouse_map_layouts table. A layout row's publish_status
 * is DRAFT, PUBLISHED, or ARCHIVED; exactly one PUBLISHED row may exist per
 * warehouse at a time. Layout rows are never physically deleted on publish —
 * only DRAFT rows can be deleted (deleteDraft), preserving full history.
 */
export class WarehouseMapVersionService {
  private readonly warehouses: WarehouseRepository;
  private readonly validation: LayoutValidationService;

  constructor(
    private readonly db: SqliteDatabase,
    backgroundsDir: string,
  ) {
    this.warehouses = new WarehouseRepository(db);
    this.validation = new LayoutValidationService(db, backgroundsDir);
  }

  getPublishedLayout(warehouseId: number): FloorMapLayout | null {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    const row = this.findLayoutRow(id, PublishStatus.PUBLISHED);
    return row ? this.loadFullLayout(row) : null;
  }

  getOrCreateDraft(warehouseId: number): FloorMapLayout {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    const existingDraft = this.findLayoutRow(id, PublishStatus.DRAFT);
    if (existingDraft) {
      return this.loadFullLayout(existingDraft);
    }

    const published = this.findLayoutRow(id, PublishStatus.PUBLISHED);
    const ts = nowIso();

    const draftId = this.db.transaction(() => {
      let newId: number;
      if (published) {
        const result = this.db
          .prepare(
            `INSERT INTO warehouse_map_layouts (
               warehouse_id, name, version, canvas_width, canvas_height,
               background_type, background_image_path, orientation,
               is_active, publish_status, background_id, background_x,
               background_y, background_width, background_height,
               background_rotation, background_opacity, background_visible,
               background_locked, calibration_json, units_per_meter,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            published.name,
            published.version,
            published.canvas_width,
            published.canvas_height,
            published.background_type,
            published.background_image_path,
            published.orientation,
            published.background_id,
            published.background_x,
            published.background_y,
            published.background_width,
            published.background_height,
            published.background_rotation,
            published.background_opacity,
            published.background_visible,
            published.background_locked,
            published.calibration_json,
            published.units_per_meter,
            ts,
            ts,
          );
        newId = Number(result.lastInsertRowid);
        this.cloneBlocksAndBindings(published.id, newId, ts);
      } else {
        const result = this.db
          .prepare(
            `INSERT INTO warehouse_map_layouts (
               warehouse_id, name, version, canvas_width, canvas_height,
               background_type, background_image_path, orientation,
               is_active, publish_status, background_x, background_y,
               background_rotation, background_opacity, background_visible,
               background_locked, created_at, updated_at
             ) VALUES (?, ?, 1, ?, ?, 'none', NULL, 'horizontal', 0, 'DRAFT', 0, 0, 0, 0.4, 1, 1, ?, ?)`,
          )
          .run(id, "Draft", 1000, 1000, ts, ts);
        newId = Number(result.lastInsertRowid);
      }
      return newId;
    })();

    return this.loadFullLayout(this.requireLayoutRow(draftId));
  }

  saveDraft(layoutId: number, payload: FloorMapDraftSavePayload): FloorMapLayout {
    const id = validatePositiveInt("layoutId", layoutId);
    const layoutRow = this.requireLayoutRow(id);
    if (layoutRow.publish_status !== PublishStatus.DRAFT) {
      throw new ValidationError("Only draft layouts can be saved");
    }
    if (!payload || typeof payload !== "object") {
      throw new ValidationError("draft payload is required");
    }
    if (typeof payload.name !== "string" || payload.name.trim() === "") {
      throw new ValidationError("layout name is required");
    }
    if (!Array.isArray(payload.blocks) || !Array.isArray(payload.bindings)) {
      throw new ValidationError("blocks and bindings are required");
    }
    if (
      typeof payload.canvasWidth !== "number" ||
      payload.canvasWidth <= 0 ||
      typeof payload.canvasHeight !== "number" ||
      payload.canvasHeight <= 0
    ) {
      throw new ValidationError("canvasWidth and canvasHeight must be positive numbers");
    }

    const entityKeys = new Set<string>();
    for (const block of payload.blocks) {
      if (block.entityKey) {
        if (entityKeys.has(block.entityKey)) {
          throw new ValidationError(`Duplicate block entityKey in payload: ${block.entityKey}`);
        }
        entityKeys.add(block.entityKey);
      }
    }
    for (const binding of payload.bindings) {
      if (!entityKeys.has(binding.blockEntityKey)) {
        throw new ValidationError(
          `Binding references unknown block entityKey: ${binding.blockEntityKey}`,
        );
      }
    }
    assertNoRackOverlap(payload.blocks.filter((b) => b.blockType === FloorMapBlockType.RACK));

    if (payload.calibration) {
      const { pointA, pointB, realDistanceMeters } = payload.calibration;
      if (
        !pointA ||
        !pointB ||
        typeof pointA.x !== "number" ||
        typeof pointA.y !== "number" ||
        typeof pointB.x !== "number" ||
        typeof pointB.y !== "number" ||
        typeof realDistanceMeters !== "number" ||
        realDistanceMeters <= 0
      ) {
        throw new ValidationError("Invalid calibration payload");
      }
      if (pointA.x === pointB.x && pointA.y === pointB.y) {
        throw new ValidationError("Calibration points must not be identical");
      }
    }

    const ts = nowIso();
    const seenLocations = new Set<number>();
    for (const binding of payload.bindings) {
      if (seenLocations.has(binding.locationId)) {
        throw new ValidationError(`Duplicate binding for location ${binding.locationId} in payload`);
      }
      seenLocations.add(binding.locationId);
    }

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE warehouse_map_layouts SET
             name = ?, canvas_width = ?, canvas_height = ?, orientation = ?,
             background_id = ?, background_x = ?, background_y = ?,
             background_width = ?, background_height = ?, background_rotation = ?,
             background_opacity = ?, background_visible = ?, background_locked = ?,
             calibration_json = ?, units_per_meter = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          payload.name.trim(),
          payload.canvasWidth,
          payload.canvasHeight,
          payload.orientation,
          payload.backgroundId ?? null,
          payload.backgroundX ?? 0,
          payload.backgroundY ?? 0,
          payload.backgroundWidth ?? null,
          payload.backgroundHeight ?? null,
          payload.backgroundRotation ?? 0,
          payload.backgroundOpacity ?? 0.4,
          payload.backgroundVisible === false ? 0 : 1,
          payload.backgroundLocked === false ? 0 : 1,
          payload.calibration ? JSON.stringify(payload.calibration) : null,
          payload.unitsPerMeter ?? null,
          ts,
          id,
        );

      // ON DELETE CASCADE on warehouse_map_location_bindings.block_id removes
      // stale bindings automatically when the old blocks are removed.
      this.db.prepare(`DELETE FROM warehouse_map_blocks WHERE layout_id = ?`).run(id);

      const entityKeyToBlockId = new Map<string, number>();
      const insertBlock = this.db.prepare(
        `INSERT INTO warehouse_map_blocks (
           layout_id, block_type, entity_type, entity_key, block_code, label,
           x, y, width, height, rotation, z_index, metadata_json, is_locked,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const block of payload.blocks) {
        const result = insertBlock.run(
          id,
          block.blockType,
          block.entityType,
          block.entityKey,
          block.blockCode,
          block.label,
          block.x,
          block.y,
          block.width,
          block.height,
          block.rotation,
          block.zIndex,
          block.metadata ? JSON.stringify(block.metadata) : null,
          block.isLocked ? 1 : 0,
          ts,
          ts,
        );
        if (block.entityKey) {
          entityKeyToBlockId.set(block.entityKey, Number(result.lastInsertRowid));
        }
      }

      const insertBinding = this.db.prepare(
        `INSERT INTO warehouse_map_location_bindings (
           layout_id, block_id, location_id, local_row, local_column, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const binding of payload.bindings) {
        const blockId = entityKeyToBlockId.get(binding.blockEntityKey);
        if (blockId === undefined) {
          throw new ValidationError(
            `Binding references unknown block entityKey: ${binding.blockEntityKey}`,
          );
        }
        insertBinding.run(id, blockId, binding.locationId, binding.localRow, binding.localColumn, ts);
      }
    })();

    return this.loadFullLayout(this.requireLayoutRow(id));
  }

  /**
   * Lightweight partial update of only the background placement fields on a
   * DRAFT layout — used for live drag/resize/opacity feedback without
   * round-tripping the full blocks/bindings payload.
   */
  updateBackgroundTransform(
    layoutId: number,
    transform: {
      backgroundId?: number | null;
      backgroundX?: number;
      backgroundY?: number;
      backgroundWidth?: number | null;
      backgroundHeight?: number | null;
      backgroundRotation?: number;
      backgroundOpacity?: number;
      backgroundVisible?: boolean;
      backgroundLocked?: boolean;
    },
  ): FloorMapLayout {
    const id = validatePositiveInt("layoutId", layoutId);
    const layoutRow = this.requireLayoutRow(id);
    if (layoutRow.publish_status !== PublishStatus.DRAFT) {
      throw new ValidationError("Only draft layouts can be edited");
    }
    if (
      transform.backgroundOpacity !== undefined &&
      (transform.backgroundOpacity < 0 || transform.backgroundOpacity > 1)
    ) {
      throw new ValidationError("backgroundOpacity must be between 0 and 1");
    }

    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE warehouse_map_layouts SET
           background_id = ?, background_x = ?, background_y = ?,
           background_width = ?, background_height = ?, background_rotation = ?,
           background_opacity = ?, background_visible = ?, background_locked = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        transform.backgroundId !== undefined ? transform.backgroundId : layoutRow.background_id,
        transform.backgroundX ?? layoutRow.background_x,
        transform.backgroundY ?? layoutRow.background_y,
        transform.backgroundWidth !== undefined ? transform.backgroundWidth : layoutRow.background_width,
        transform.backgroundHeight !== undefined ? transform.backgroundHeight : layoutRow.background_height,
        transform.backgroundRotation ?? layoutRow.background_rotation,
        transform.backgroundOpacity ?? layoutRow.background_opacity,
        transform.backgroundVisible !== undefined
          ? (transform.backgroundVisible ? 1 : 0)
          : layoutRow.background_visible,
        transform.backgroundLocked !== undefined
          ? (transform.backgroundLocked ? 1 : 0)
          : layoutRow.background_locked,
        ts,
        id,
      );

    return this.loadFullLayout(this.requireLayoutRow(id));
  }

  /**
   * Stage 17.3: read-only preview of what `publishDraft` would do — the same
   * validation issues, draft-vs-published diff and high-risk flags, computed
   * without writing anything. Used by the publish confirmation UI, and by
   * `publishDraft` itself so the two never compute diverging results.
   */
  previewPublish(warehouseId: number): {
    issues: LayoutValidationIssue[];
    diffResult: FloorMapDiffResult;
    diffSummary: FloorMapDiffSummary;
    highRisk: PublishHighRiskFlags;
  } {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    const draft = this.findLayoutRow(id, PublishStatus.DRAFT);
    if (!draft) {
      throw new ValidationError("No draft exists for this warehouse");
    }

    const issues = this.validation.validateLayoutForPublish(draft.id);
    const publishedBefore = this.findLayoutRow(id, PublishStatus.PUBLISHED);
    const draftLayout = this.loadFullLayout(draft);
    const diffService = new WarehouseMapDiffService(this.db);
    const diffResult: FloorMapDiffResult = publishedBefore
      ? diffService.diffLayouts(this.buildSnapshot(publishedBefore), this.buildSnapshot(draft))
      : { changes: [] };
    const diffSummary = diffService.summarize(diffResult);
    const publishedBlockCount = publishedBefore
      ? (this.db
          .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_blocks WHERE layout_id = ?`)
          .get(publishedBefore.id) as { cnt: number }).cnt
      : 0;
    const draftBindingCountByBlockId = new Map<number, number>();
    for (const binding of draftLayout.bindings) {
      draftBindingCountByBlockId.set(
        binding.blockId,
        (draftBindingCountByBlockId.get(binding.blockId) ?? 0) + 1,
      );
    }
    const highRisk = this.computeHighRiskFlags(diffResult, publishedBlockCount, draftBindingCountByBlockId);

    return { issues, diffResult, diffSummary, highRisk };
  }

  publishDraft(
    warehouseId: number,
    opts?: { note?: string | null; createdBy?: string | null },
  ): PublishDraftResult {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    const draft = this.findLayoutRow(id, PublishStatus.DRAFT);
    if (!draft) {
      throw new ValidationError("No draft exists for this warehouse");
    }

    const { issues, diffSummary, highRisk } = this.previewPublish(warehouseId);
    const hasError = issues.some((issue) => issue.severity === "ERROR");
    if (hasError) {
      return { published: false, issues, layout: null };
    }

    const ts = nowIso();
    this.db.transaction(() => {
      const published = this.findLayoutRow(id, PublishStatus.PUBLISHED);
      if (published) {
        const snapshot = this.buildSnapshot(published);
        const nextVersionNumber = this.nextVersionNumber(id);
        this.db
          .prepare(
            `INSERT INTO warehouse_map_layout_versions (
               layout_id, version_number, status, snapshot_json,
               background_snapshot_json, created_by, created_at, note, source_version_id,
               diff_summary_json
             ) VALUES (?, ?, 'ARCHIVED', ?, NULL, ?, ?, ?, NULL, ?)`,
          )
          .run(
            published.id,
            nextVersionNumber,
            JSON.stringify(snapshot),
            opts?.createdBy ?? null,
            ts,
            opts?.note ?? null,
            JSON.stringify(diffSummary),
          );
        this.db
          .prepare(
            `UPDATE warehouse_map_layouts SET is_active = 0, publish_status = 'ARCHIVED', updated_at = ?
             WHERE id = ?`,
          )
          .run(ts, published.id);
      }

      const nextVersion = published ? published.version + 1 : draft.version;
      this.db
        .prepare(
          `UPDATE warehouse_map_layouts SET is_active = 1, publish_status = 'PUBLISHED', version = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextVersion, ts, draft.id);
    })();

    const publishedLayout = this.loadFullLayout(this.requireLayoutRow(draft.id));
    return { published: true, issues, layout: publishedLayout, diffSummary, highRisk };
  }

  /**
   * Stage 17.3: flags a publish as high-risk when it deletes racks that still
   * had bound locations, moves heavily-bound racks a long distance, swaps the
   * background image, changes calibration by more than a few percent, or
   * removes more than half of the previously published blocks.
   */
  private computeHighRiskFlags(
    diff: FloorMapDiffResult,
    publishedBlockCount: number,
    draftBindingCountByBlockId: Map<number, number>,
  ): PublishHighRiskFlags {
    let deletedBoundRacksCount = 0;
    let largeBindingMovesCount = 0;
    let backgroundChanged = false;
    let calibrationChangedMuch = false;
    let blocksRemoved = 0;

    for (const change of diff.changes) {
      if (change.type === DiffChangeType.BLOCK_REMOVED) {
        blocksRemoved += 1;
        const boundLocationCount =
          (change.oldValue as { boundLocationCount?: number } | undefined)?.boundLocationCount ?? 0;
        if (boundLocationCount > 0) deletedBoundRacksCount += 1;
      }
      if (change.type === DiffChangeType.BLOCK_MOVED && change.severity === "MEDIUM" && change.blockId) {
        const boundCount = draftBindingCountByBlockId.get(change.blockId) ?? 0;
        if (boundCount > 0) largeBindingMovesCount += 1;
      }
      if (change.type === DiffChangeType.BACKGROUND_CHANGED) {
        backgroundChanged = true;
      }
      if (change.type === DiffChangeType.CALIBRATION_CHANGED && change.severity === "HIGH") {
        calibrationChangedMuch = true;
      }
    }

    const deletedBlockRatio = publishedBlockCount > 0 ? blocksRemoved / publishedBlockCount : 0;

    return {
      deletedBoundRacks: deletedBoundRacksCount > 0,
      deletedBoundRacksCount,
      largeBindingMoves: largeBindingMovesCount > 0,
      largeBindingMovesCount,
      backgroundChanged,
      calibrationChangedMuch,
      deletedBlockRatioExceeded: deletedBlockRatio > HIGH_RISK_DELETED_BLOCK_RATIO,
      deletedBlockRatio,
    };
  }

  listVersions(warehouseId: number) {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    const rows = this.db
      .prepare(
        `SELECT v.* FROM warehouse_map_layout_versions v
         INNER JOIN warehouse_map_layouts l ON l.id = v.layout_id
         WHERE l.warehouse_id = ?
         ORDER BY v.created_at DESC, v.id DESC`,
      )
      .all(id) as LayoutVersionRow[];
    return rows.map(mapVersionRow);
  }

  restoreVersion(versionId: number): FloorMapLayout {
    const id = validatePositiveInt("versionId", versionId);
    const versionRow = this.db
      .prepare(`SELECT * FROM warehouse_map_layout_versions WHERE id = ?`)
      .get(id) as LayoutVersionRow | undefined;
    if (!versionRow) {
      throw new NotFoundError(`Version not found: ${id}`);
    }
    const sourceLayout = this.db
      .prepare(`SELECT warehouse_id FROM warehouse_map_layouts WHERE id = ?`)
      .get(versionRow.layout_id) as { warehouse_id: number } | undefined;
    if (!sourceLayout) {
      throw new NotFoundError(`Layout for version not found: ${versionRow.layout_id}`);
    }
    const snapshot = JSON.parse(versionRow.snapshot_json) as LayoutSnapshot;

    const ts = nowIso();
    const warehouseId = sourceLayout.warehouse_id;

    const newDraftId = this.db.transaction(() => {
      const existingDraft = this.findLayoutRow(warehouseId, PublishStatus.DRAFT);
      if (existingDraft) {
        this.db.prepare(`DELETE FROM warehouse_map_layouts WHERE id = ?`).run(existingDraft.id);
      }

      const l = snapshot.layout;
      const result = this.db
        .prepare(
          `INSERT INTO warehouse_map_layouts (
             warehouse_id, name, version, canvas_width, canvas_height,
             background_type, background_image_path, orientation,
             is_active, publish_status, background_id, background_x,
             background_y, background_width, background_height,
             background_rotation, background_opacity, background_visible,
             background_locked, calibration_json, units_per_meter,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          warehouseId,
          l.name,
          l.version,
          l.canvasWidth,
          l.canvasHeight,
          l.backgroundType,
          l.backgroundImagePath,
          l.orientation,
          l.backgroundId,
          l.backgroundX,
          l.backgroundY,
          l.backgroundWidth,
          l.backgroundHeight,
          l.backgroundRotation,
          l.backgroundOpacity,
          l.backgroundVisible ? 1 : 0,
          l.backgroundLocked ? 1 : 0,
          l.calibration ? JSON.stringify(l.calibration) : null,
          l.unitsPerMeter,
          ts,
          ts,
        );
      const newId = Number(result.lastInsertRowid);

      const entityKeyToBlockId = new Map<string, number>();
      const insertBlock = this.db.prepare(
        `INSERT INTO warehouse_map_blocks (
           layout_id, block_type, entity_type, entity_key, block_code, label,
           x, y, width, height, rotation, z_index, metadata_json, is_locked,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const block of snapshot.blocks) {
        const key = block.entityKey ?? `__restored_${block.id}`;
        const result2 = insertBlock.run(
          newId,
          block.blockType,
          block.entityType,
          key,
          block.blockCode,
          block.label,
          block.x,
          block.y,
          block.width,
          block.height,
          block.rotation,
          block.zIndex,
          block.metadata ? JSON.stringify(block.metadata) : null,
          block.isLocked ? 1 : 0,
          ts,
          ts,
        );
        entityKeyToBlockId.set(String(block.id), Number(result2.lastInsertRowid));
      }
      const insertBinding = this.db.prepare(
        `INSERT INTO warehouse_map_location_bindings (
           layout_id, block_id, location_id, local_row, local_column, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const existingLocationIds = new Set(
        (this.db.prepare(`SELECT id FROM locations WHERE warehouse_id = ?`).all(warehouseId) as Array<{ id: number }>).map(
          (r) => r.id,
        ),
      );
      for (const binding of snapshot.bindings) {
        const newBlockId = entityKeyToBlockId.get(String(binding.blockId));
        if (newBlockId === undefined) continue;
        if (!existingLocationIds.has(binding.locationId)) continue;
        insertBinding.run(newId, newBlockId, binding.locationId, binding.localRow, binding.localColumn, ts);
      }
      return newId;
    })();

    return this.loadFullLayout(this.requireLayoutRow(newDraftId));
  }

  deleteDraft(draftLayoutId: number): { deleted: boolean } {
    const id = validatePositiveInt("draftLayoutId", draftLayoutId);
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`)
      .get(id) as LayoutRow | undefined;
    if (!row) return { deleted: false };
    if (row.publish_status !== PublishStatus.DRAFT) {
      throw new ValidationError("Only draft layouts can be deleted");
    }
    this.db.prepare(`DELETE FROM warehouse_map_layouts WHERE id = ?`).run(id);
    return { deleted: true };
  }

  private buildSnapshot(layoutRow: LayoutRow): LayoutSnapshot {
    const full = this.loadFullLayout(layoutRow);
    const { blocks, bindings, ...layout } = full;
    return { layout, blocks, bindings };
  }

  private nextVersionNumber(warehouseId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(v.version_number), 0) + 1 AS next
         FROM warehouse_map_layout_versions v
         INNER JOIN warehouse_map_layouts l ON l.id = v.layout_id
         WHERE l.warehouse_id = ?`,
      )
      .get(warehouseId) as { next: number };
    return row.next;
  }

  private cloneBlocksAndBindings(sourceLayoutId: number, destLayoutId: number, ts: string): void {
    const blockRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ?`)
      .all(sourceLayoutId) as BlockRow[];
    const bindingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`)
      .all(sourceLayoutId) as BindingRow[];

    const idMap = new Map<number, number>();
    const insertBlock = this.db.prepare(
      `INSERT INTO warehouse_map_blocks (
         layout_id, block_type, entity_type, entity_key, block_code, label,
         x, y, width, height, rotation, z_index, metadata_json, is_locked,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of blockRows) {
      const result = insertBlock.run(
        destLayoutId,
        row.block_type,
        row.entity_type,
        row.entity_key,
        row.block_code,
        row.label,
        row.x,
        row.y,
        row.width,
        row.height,
        row.rotation,
        row.z_index,
        row.metadata_json,
        row.is_locked,
        ts,
        ts,
      );
      idMap.set(row.id, Number(result.lastInsertRowid));
    }

    const insertBinding = this.db.prepare(
      `INSERT INTO warehouse_map_location_bindings (
         layout_id, block_id, location_id, local_row, local_column, created_at
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const binding of bindingRows) {
      const newBlockId = idMap.get(binding.block_id);
      if (newBlockId === undefined) continue;
      insertBinding.run(destLayoutId, newBlockId, binding.location_id, binding.local_row, binding.local_column, ts);
    }
  }

  private loadFullLayout(layoutRow: LayoutRow): FloorMapLayout {
    const blockRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ? ORDER BY z_index, id`)
      .all(layoutRow.id) as BlockRow[];
    const bindingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`)
      .all(layoutRow.id) as BindingRow[];
    return {
      ...mapLayoutRow(layoutRow),
      blocks: blockRows.map(mapBlockRow),
      bindings: bindingRows.map(mapBindingRow),
    };
  }

  private findLayoutRow(warehouseId: number, status: string): LayoutRow | undefined {
    return this.db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE warehouse_id = ? AND publish_status = ?`)
      .get(warehouseId, status) as LayoutRow | undefined;
  }

  private requireLayoutRow(layoutId: number): LayoutRow {
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`)
      .get(layoutId) as LayoutRow | undefined;
    if (!row) throw new NotFoundError(`Layout not found: ${layoutId}`);
    return row;
  }

  private requireWarehouse(warehouseId: number): void {
    if (!this.warehouses.findById(warehouseId)) {
      throw new NotFoundError(`Warehouse not found: ${warehouseId}`);
    }
  }
}

export type { LayoutValidationIssue };
