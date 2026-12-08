import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import type { ExportTemplate, ExportTemplateDraft, ExportTemplateKind } from "./types.js";

const ALLOWED_KINDS: ExportTemplateKind[] = [
  "overview",
  "staff",
  "stocktake",
  "empty",
  "warning",
  "custom",
];

interface TemplateRow {
  id: number;
  warehouse_id: number | null;
  name: string;
  kind: string;
  settings_json: string;
  created_at: string;
  updated_at: string;
}

function mapTemplateRow(row: TemplateRow): ExportTemplate {
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    name: row.name,
    kind: row.kind as ExportTemplateKind,
    settings: JSON.parse(row.settings_json) as ExportTemplate["settings"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function assertDraft(draft: ExportTemplateDraft): void {
  if (!draft || typeof draft !== "object") {
    throw new ValidationError("template payload is required");
  }
  if (typeof draft.name !== "string" || draft.name.trim() === "") {
    throw new ValidationError("template name is required");
  }
  if (!ALLOWED_KINDS.includes(draft.kind)) {
    throw new ValidationError(`kind must be one of: ${ALLOWED_KINDS.join(", ")}`);
  }
  if (!draft.settings || typeof draft.settings !== "object") {
    throw new ValidationError("template settings must be an object");
  }
}

/** Preset starter settings shown to the user before they save a customized template. */
export const EXPORT_TEMPLATE_PRESETS: Record<ExportTemplateKind, Record<string, unknown>> = {
  overview: { includeLegend: true, includeStats: true, includeScale: true, includeCodes: true, colorMode: "blockType" },
  staff: { includeLegend: true, includeStats: false, includeScale: false, includeCodes: true, colorMode: "blockType" },
  stocktake: { includeLegend: true, includeStats: true, includeScale: false, includeCodes: true, colorMode: "status" },
  empty: { includeLegend: false, includeStats: false, includeScale: false, includeCodes: false, colorMode: "monochrome" },
  warning: { includeLegend: true, includeStats: true, includeScale: false, includeCodes: true, colorMode: "status" },
  custom: {},
};

/**
 * Stage 17.3: CRUD for saved export presets (warehouse_map_export_templates).
 * A null warehouse_id means the template is global and offered for every warehouse.
 */
export class WarehouseMapExportTemplateService {
  constructor(private readonly db: SqliteDatabase) {}

  list(warehouseId?: number | null): ExportTemplate[] {
    if (warehouseId !== undefined && warehouseId !== null) {
      const id = validatePositiveInt("warehouseId", warehouseId);
      const rows = this.db
        .prepare(
          `SELECT * FROM warehouse_map_export_templates
           WHERE warehouse_id = ? OR warehouse_id IS NULL
           ORDER BY warehouse_id IS NULL, name`,
        )
        .all(id) as TemplateRow[];
      return rows.map(mapTemplateRow);
    }
    const rows = this.db
      .prepare(`SELECT * FROM warehouse_map_export_templates ORDER BY name`)
      .all() as TemplateRow[];
    return rows.map(mapTemplateRow);
  }

  get(id: number): ExportTemplate {
    const templateId = validatePositiveInt("templateId", id);
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_export_templates WHERE id = ?`)
      .get(templateId) as TemplateRow | undefined;
    if (!row) throw new NotFoundError(`Export template not found: ${templateId}`);
    return mapTemplateRow(row);
  }

  create(draft: ExportTemplateDraft): ExportTemplate {
    assertDraft(draft);
    const ts = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO warehouse_map_export_templates (
           warehouse_id, name, kind, settings_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(draft.warehouseId ?? null, draft.name.trim(), draft.kind, JSON.stringify(draft.settings), ts, ts);
    return this.get(Number(result.lastInsertRowid));
  }

  update(id: number, draft: ExportTemplateDraft): ExportTemplate {
    const templateId = validatePositiveInt("templateId", id);
    this.get(templateId);
    assertDraft(draft);
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE warehouse_map_export_templates SET
           warehouse_id = ?, name = ?, kind = ?, settings_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(draft.warehouseId ?? null, draft.name.trim(), draft.kind, JSON.stringify(draft.settings), ts, templateId);
    return this.get(templateId);
  }

  delete(id: number): { deleted: boolean } {
    const templateId = validatePositiveInt("templateId", id);
    const result = this.db
      .prepare(`DELETE FROM warehouse_map_export_templates WHERE id = ?`)
      .run(templateId);
    return { deleted: result.changes > 0 };
  }
}
