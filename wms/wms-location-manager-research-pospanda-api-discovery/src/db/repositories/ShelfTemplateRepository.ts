import type { SqliteDatabase } from "../../db/connection.js";
import type { LocationStatus } from "../../db/types.js";
import {
  validateLocationStatus,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";

export interface ShelfTemplate {
  id: number;
  name: string;
  levels: number;
  positions: number;
  default_status: LocationStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateShelfTemplateInput {
  name: string;
  levels: number;
  positions: number;
  defaultStatus?: LocationStatus;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeName(name: string): string {
  if (typeof name !== "string") {
    throw new ValidationError("template name must be a string");
  }
  const trimmed = name.trim();
  if (!trimmed) throw new ValidationError("template name is required");
  return trimmed;
}

export class ShelfTemplateRepository {
  constructor(private readonly db: SqliteDatabase) {}

  listAll(): ShelfTemplate[] {
    return this.db
      .prepare(`SELECT * FROM shelf_templates ORDER BY name COLLATE NOCASE`)
      .all() as ShelfTemplate[];
  }

  findById(id: number): ShelfTemplate | null {
    const row = this.db
      .prepare(`SELECT * FROM shelf_templates WHERE id = ?`)
      .get(id) as ShelfTemplate | undefined;
    return row ?? null;
  }

  create(input: CreateShelfTemplateInput): ShelfTemplate {
    const name = normalizeName(input.name);
    const levels = validatePositiveInt("levels", input.levels);
    const positions = validatePositiveInt("positions", input.positions);
    const default_status = validateLocationStatus(
      input.defaultStatus ?? "active",
    ) as LocationStatus;
    const ts = nowIso();
    try {
      const result = this.db
        .prepare(
          `INSERT INTO shelf_templates
            (name, levels, positions, default_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(name, levels, positions, default_status, ts, ts);
      const created = this.findById(Number(result.lastInsertRowid));
      if (!created) throw new Error("Failed to read template after insert");
      return created;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code: string }).code === "SQLITE_CONSTRAINT_UNIQUE"
      ) {
        throw new ValidationError(`Template name already exists: ${name}`);
      }
      throw error;
    }
  }

  deleteById(id: number): boolean {
    const result = this.db
      .prepare(`DELETE FROM shelf_templates WHERE id = ?`)
      .run(id);
    return result.changes > 0;
  }
}
