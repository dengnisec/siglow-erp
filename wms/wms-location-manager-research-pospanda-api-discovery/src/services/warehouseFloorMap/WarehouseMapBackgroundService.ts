import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabase } from "../../db/connection.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import type { WarehouseMapBackground } from "./types.js";

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

interface DetectedImage {
  mimeType: string;
  extension: string;
  pixelWidth: number | null;
  pixelHeight: number | null;
}

interface BackgroundRow {
  id: number;
  warehouse_id: number;
  original_filename: string;
  stored_filename: string;
  relative_path: string;
  mime_type: string;
  file_size: number;
  file_hash: string;
  pixel_width: number | null;
  pixel_height: number | null;
  created_at: string;
  updated_at: string;
}

function mapBackgroundRow(row: BackgroundRow): WarehouseMapBackground {
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    originalFilename: row.original_filename,
    storedFilename: row.stored_filename,
    relativePath: row.relative_path,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    fileHash: row.file_hash,
    pixelWidth: row.pixel_width,
    pixelHeight: row.pixel_height,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readPngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function readJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1]!;
    // SOF0..SOF15 except DHT/JPG markers carry frame dimensions.
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = buf.readUInt16BE(offset + 2);
    offset += 2 + segmentLength;
  }
  return null;
}

function readWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
    return { width, height };
  }
  if (chunk === "VP8 ") {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  if (chunk === "VP8L") {
    const b0 = buf[21]!;
    const b1 = buf[22]!;
    const b2 = buf[23]!;
    const b3 = buf[24]!;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  return null;
}

/** Detects PNG/JPEG/WebP by magic bytes only — never trusts file extensions. */
function detectImage(buf: Buffer): DetectedImage | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const dims = readPngDimensions(buf);
    return {
      mimeType: "image/png",
      extension: "png",
      pixelWidth: dims?.width ?? null,
      pixelHeight: dims?.height ?? null,
    };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const dims = readJpegDimensions(buf);
    return {
      mimeType: "image/jpeg",
      extension: "jpg",
      pixelWidth: dims?.width ?? null,
      pixelHeight: dims?.height ?? null,
    };
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const dims = readWebpDimensions(buf);
    return {
      mimeType: "image/webp",
      extension: "webp",
      pixelWidth: dims?.width ?? null,
      pixelHeight: dims?.height ?? null,
    };
  }
  return null;
}

/**
 * Stage 17.2: import/store/resolve warehouse map background images.
 * Files are copied into a per-install internal directory with a UUID
 * filename; the DB never stores an absolute or user-controlled path.
 */
export class WarehouseMapBackgroundService {
  private readonly warehouses: WarehouseRepository;

  constructor(
    private readonly db: SqliteDatabase,
    private readonly backgroundsDir: string,
  ) {
    this.warehouses = new WarehouseRepository(db);
    fs.mkdirSync(this.backgroundsDir, { recursive: true });
  }

  importBackground(warehouseId: number, sourcePath: string): WarehouseMapBackground {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    if (typeof sourcePath !== "string" || sourcePath.trim() === "") {
      throw new ValidationError("sourcePath is required");
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(sourcePath);
    } catch {
      throw new ValidationError("Source file could not be read");
    }
    if (!stat.isFile()) {
      throw new ValidationError("Source path is not a file");
    }
    if (stat.size <= 0) {
      throw new ValidationError("Source file is empty");
    }
    if (stat.size > MAX_FILE_SIZE_BYTES) {
      throw new ValidationError("Background image exceeds the 50MB size limit");
    }

    const fileBuffer = fs.readFileSync(sourcePath);
    const detected = detectImage(fileBuffer);
    if (!detected) {
      throw new ValidationError("Unsupported image format — only PNG, JPEG and WebP are allowed");
    }

    const fileHash = createHash("sha256").update(fileBuffer).digest("hex");

    const existing = this.db
      .prepare(
        `SELECT * FROM warehouse_map_backgrounds WHERE warehouse_id = ? AND file_hash = ?`,
      )
      .get(id, fileHash) as BackgroundRow | undefined;
    if (existing) {
      return mapBackgroundRow(existing);
    }

    const storedFilename = `${randomUUID()}.${detected.extension}`;
    const destPath = path.join(this.backgroundsDir, storedFilename);
    fs.writeFileSync(destPath, fileBuffer);

    const ts = new Date().toISOString();
    const originalFilename = path.basename(sourcePath);
    const result = this.db
      .prepare(
        `INSERT INTO warehouse_map_backgrounds (
           warehouse_id, original_filename, stored_filename, relative_path,
           mime_type, file_size, file_hash, pixel_width, pixel_height,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        originalFilename,
        storedFilename,
        storedFilename,
        detected.mimeType,
        stat.size,
        fileHash,
        detected.pixelWidth,
        detected.pixelHeight,
        ts,
        ts,
      );

    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_backgrounds WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as BackgroundRow;
    return mapBackgroundRow(row);
  }

  deleteBackground(id: number): { deleted: boolean } {
    const backgroundId = validatePositiveInt("backgroundId", id);
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_backgrounds WHERE id = ?`)
      .get(backgroundId) as BackgroundRow | undefined;
    if (!row) {
      return { deleted: false };
    }

    const refCount = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_layouts WHERE background_id = ?`)
      .get(backgroundId) as { cnt: number };
    if (refCount.cnt > 0) {
      throw new ValidationError(
        "Background is still referenced by a layout and cannot be deleted",
      );
    }

    this.db.prepare(`DELETE FROM warehouse_map_backgrounds WHERE id = ?`).run(backgroundId);

    const otherReference = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM warehouse_map_backgrounds WHERE relative_path = ? AND warehouse_id = ?`,
      )
      .get(row.relative_path, row.warehouse_id) as { cnt: number };
    if (otherReference.cnt === 0) {
      const filePath = this.resolveBackgroundFilePath(row.relative_path);
      try {
        fs.unlinkSync(filePath);
      } catch {
        // File already gone — not fatal.
      }
    }
    return { deleted: true };
  }

  getBackgroundForLayout(layoutId: number): WarehouseMapBackground | null {
    const id = validatePositiveInt("layoutId", layoutId);
    const row = this.db
      .prepare(
        `SELECT b.* FROM warehouse_map_backgrounds b
         INNER JOIN warehouse_map_layouts l ON l.background_id = b.id
         WHERE l.id = ?`,
      )
      .get(id) as BackgroundRow | undefined;
    return row ? mapBackgroundRow(row) : null;
  }

  getBackground(id: number): WarehouseMapBackground {
    const backgroundId = validatePositiveInt("backgroundId", id);
    const row = this.db
      .prepare(`SELECT * FROM warehouse_map_backgrounds WHERE id = ?`)
      .get(backgroundId) as BackgroundRow | undefined;
    if (!row) throw new NotFoundError(`Background not found: ${backgroundId}`);
    return mapBackgroundRow(row);
  }

  listBackgrounds(warehouseId: number): WarehouseMapBackground[] {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    const rows = this.db
      .prepare(
        `SELECT * FROM warehouse_map_backgrounds WHERE warehouse_id = ? ORDER BY created_at DESC`,
      )
      .all(id) as BackgroundRow[];
    return rows.map(mapBackgroundRow);
  }

  /** Renderer-safe base64 data URL (avoids exposing filesystem paths to the CSP-restricted renderer). */
  getBackgroundDataUrl(id: number): string {
    const background = this.getBackground(id);
    const filePath = this.resolveBackgroundFilePath(background.relativePath);
    const data = fs.readFileSync(filePath);
    return `data:${background.mimeType};base64,${data.toString("base64")}`;
  }

  /** Resolves a stored relative path to an absolute path, rejecting traversal outside the backgrounds dir. */
  resolveBackgroundFilePath(relativePath: string): string {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
      throw new ValidationError("relativePath is required");
    }
    const base = path.resolve(this.backgroundsDir);
    const resolved = path.resolve(base, relativePath);
    const relativeCheck = path.relative(base, resolved);
    if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
      throw new ValidationError("Invalid background path");
    }
    return resolved;
  }

  private requireWarehouse(warehouseId: number): void {
    if (!this.warehouses.findById(warehouseId)) {
      throw new NotFoundError(`Warehouse not found: ${warehouseId}`);
    }
  }
}
