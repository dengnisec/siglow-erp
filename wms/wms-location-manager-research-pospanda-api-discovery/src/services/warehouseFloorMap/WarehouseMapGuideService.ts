import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import type { FloorMapGuide, FloorMapGuideDraft } from "./types.js";

interface GuideRow {
  id: number;
  layout_id: number;
  orientation: string;
  position: number;
  label: string | null;
  is_locked: number;
  created_at: string;
  updated_at: string;
}

function mapGuideRow(row: GuideRow): FloorMapGuide {
  return {
    id: row.id,
    layoutId: row.layout_id,
    orientation: row.orientation as FloorMapGuide["orientation"],
    position: row.position,
    label: row.label,
    isLocked: row.is_locked === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function assertDraft(draft: FloorMapGuideDraft): void {
  if (!draft || typeof draft !== "object") {
    throw new ValidationError("guide payload is required");
  }
  if (draft.orientation !== "horizontal" && draft.orientation !== "vertical") {
    throw new ValidationError("orientation must be 'horizontal' or 'vertical'");
  }
  if (typeof draft.position !== "number" || !Number.isFinite(draft.position)) {
    throw new ValidationError("position must be a finite number");
  }
}

/**
 * Stage 17.3: CRUD for snapping guides attached to a layout row (draft or
 * published — guides follow whichever layout_id the caller passes, same as
 * blocks/bindings). Never touches warehouse_map_blocks or bindings.
 */
export class WarehouseMapGuideService {
  constructor(private readonly db: SqliteDatabase) {}

  list(layoutId: number): FloorMapGuide[] {
    const id = validatePositiveInt("layoutId", layoutId);
    this.requireLayout(id);
    const rows = this.db
      .prepare(`SELECT * FROM warehouse_map_guides WHERE layout_id = ? ORDER BY orientation, position`)
      .all(id) as GuideRow[];
    return rows.map(mapGuideRow);
  }

  /**
   * Replaces the full guide set for a layout in one transaction — the UI
   * always sends the complete, current guide list (add/edit/remove is
   * handled client-side before calling save).
   */
  save(layoutId: number, guides: FloorMapGuideDraft[]): FloorMapGuide[] {
    const id = validatePositiveInt("layoutId", layoutId);
    this.requireLayout(id);
    if (!Array.isArray(guides)) {
      throw new ValidationError("guides must be an array");
    }
    for (const guide of guides) {
      assertDraft(guide);
    }

    const ts = nowIso();
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM warehouse_map_guides WHERE layout_id = ?`).run(id);
      const insert = this.db.prepare(
        `INSERT INTO warehouse_map_guides (
           layout_id, orientation, position, label, is_locked, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const guide of guides) {
        insert.run(
          id,
          guide.orientation,
          guide.position,
          guide.label ?? null,
          guide.isLocked ? 1 : 0,
          ts,
          ts,
        );
      }
    })();

    return this.list(id);
  }

  addGuide(layoutId: number, guide: FloorMapGuideDraft): FloorMapGuide {
    const id = validatePositiveInt("layoutId", layoutId);
    this.requireLayout(id);
    assertDraft(guide);
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO warehouse_map_guides (
           layout_id, orientation, position, label, is_locked, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, guide.orientation, guide.position, guide.label ?? null, guide.isLocked ? 1 : 0, ts, ts);
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_guides WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as GuideRow;
    return mapGuideRow(row);
  }

  deleteGuide(guideId: number): { deleted: boolean } {
    const id = validatePositiveInt("guideId", guideId);
    const result = this.db.prepare(`DELETE FROM warehouse_map_guides WHERE id = ?`).run(id);
    return { deleted: result.changes > 0 };
  }

  private requireLayout(layoutId: number): void {
    const row = this.db.prepare(`SELECT id FROM warehouse_map_layouts WHERE id = ?`).get(layoutId);
    if (!row) {
      throw new NotFoundError(`Layout not found: ${layoutId}`);
    }
  }
}
