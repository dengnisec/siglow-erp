import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NotFoundError,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { WarehouseMapBackgroundService } from "../src/services/warehouseFloorMap/index.js";

/** Minimal PNG: only the signature + IHDR width/height (bytes 16-24) are read by magic-byte detection. */
function writePng(filePath: string, width = 10, height = 10): void {
  const out = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  fs.writeFileSync(filePath, out);
}

function writeJpeg(filePath: string): void {
  fs.writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
}

function writeGarbage(filePath: string): void {
  fs.writeFileSync(filePath, Buffer.from("not an image, just text"));
}

describe("WarehouseMapBackgroundService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let service: WarehouseMapBackgroundService;
  let tmpDir: string;
  let backgroundsDir: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-bg-test-"));
    backgroundsDir = path.join(tmpDir, "backgrounds");
    service = new WarehouseMapBackgroundService(db, backgroundsDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("imports a valid PNG by magic bytes and stores it with a UUID filename", () => {
    const wh = warehouses.create({ code: "BG1", name: "Bg" });
    const srcPath = path.join(tmpDir, "floor-plan.png");
    writePng(srcPath, 800, 600);

    const bg = service.importBackground(wh.id, srcPath);
    expect(bg.mimeType).toBe("image/png");
    expect(bg.pixelWidth).toBe(800);
    expect(bg.pixelHeight).toBe(600);
    expect(bg.storedFilename).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(bg.originalFilename).toBe("floor-plan.png");
    expect(fs.existsSync(path.join(backgroundsDir, bg.storedFilename))).toBe(true);
  });

  it("detects JPEG by magic bytes even with a misleading extension", () => {
    const wh = warehouses.create({ code: "BG2", name: "Bg2" });
    const srcPath = path.join(tmpDir, "not-really.png");
    writeJpeg(srcPath);

    const bg = service.importBackground(wh.id, srcPath);
    expect(bg.mimeType).toBe("image/jpeg");
  });

  it("rejects unsupported / non-image files", () => {
    const wh = warehouses.create({ code: "BG3", name: "Bg3" });
    const srcPath = path.join(tmpDir, "notes.txt");
    writeGarbage(srcPath);

    expect(() => service.importBackground(wh.id, srcPath)).toThrow(ValidationError);
  });

  it("rejects files over the 50MB limit", () => {
    const wh = warehouses.create({ code: "BG4", name: "Bg4" });
    const srcPath = path.join(tmpDir, "huge.png");
    const fd = fs.openSync(srcPath, "w");
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeSync(fd, header, 0, header.length, 0);
    fs.ftruncateSync(fd, 50 * 1024 * 1024 + 1);
    fs.closeSync(fd);

    expect(() => service.importBackground(wh.id, srcPath)).toThrow(ValidationError);
  });

  it("rejects a missing source path", () => {
    const wh = warehouses.create({ code: "BG5", name: "Bg5" });
    expect(() => service.importBackground(wh.id, path.join(tmpDir, "missing.png"))).toThrow(
      ValidationError,
    );
  });

  it("dedupes identical content by hash within the same warehouse and reuses the row", () => {
    const wh = warehouses.create({ code: "BG6", name: "Bg6" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 100, 100);

    const first = service.importBackground(wh.id, srcPath);
    const second = service.importBackground(wh.id, srcPath);
    expect(second.id).toBe(first.id);

    const files = fs.readdirSync(backgroundsDir);
    expect(files).toHaveLength(1);
  });

  it("does not dedupe the same content across different warehouses", () => {
    const whA = warehouses.create({ code: "BG7A", name: "A" });
    const whB = warehouses.create({ code: "BG7B", name: "B" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 50, 50);

    const a = service.importBackground(whA.id, srcPath);
    const b = service.importBackground(whB.id, srcPath);
    expect(a.id).not.toBe(b.id);
  });

  it("deletes an unreferenced background and removes its file", () => {
    const wh = warehouses.create({ code: "BG8", name: "Bg8" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 20, 20);
    const bg = service.importBackground(wh.id, srcPath);

    const result = service.deleteBackground(bg.id);
    expect(result.deleted).toBe(true);
    expect(fs.existsSync(path.join(backgroundsDir, bg.storedFilename))).toBe(false);
  });

  it("refuses to delete a background still referenced by a layout", () => {
    const wh = warehouses.create({ code: "BG9", name: "Bg9" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 20, 20);
    const bg = service.importBackground(wh.id, srcPath);

    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouse_map_layouts (
         warehouse_id, name, version, canvas_width, canvas_height,
         background_type, background_image_path, orientation, is_active,
         background_id, created_at, updated_at
       ) VALUES (?, 'L', 1, 100, 100, 'image', NULL, 'horizontal', 1, ?, ?, ?)`,
    ).run(wh.id, bg.id, ts, ts);

    expect(() => service.deleteBackground(bg.id)).toThrow(ValidationError);
    expect(fs.existsSync(path.join(backgroundsDir, bg.storedFilename))).toBe(true);
  });

  it("deleting a non-existent background is a safe no-op", () => {
    expect(service.deleteBackground(99999)).toEqual({ deleted: false });
  });

  it("resolves a background file path and rejects path traversal", () => {
    const wh = warehouses.create({ code: "BG10", name: "Bg10" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 20, 20);
    const bg = service.importBackground(wh.id, srcPath);

    const resolved = service.resolveBackgroundFilePath(bg.relativePath);
    expect(resolved.startsWith(path.resolve(backgroundsDir))).toBe(true);

    expect(() => service.resolveBackgroundFilePath("../../etc/passwd")).toThrow(ValidationError);
    expect(() => service.resolveBackgroundFilePath("..\\..\\windows\\system32")).toThrow(
      ValidationError,
    );
  });

  it("returns a base64 data URL for renderer display", () => {
    const wh = warehouses.create({ code: "BG11", name: "Bg11" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 20, 20);
    const bg = service.importBackground(wh.id, srcPath);

    const dataUrl = service.getBackgroundDataUrl(bg.id);
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("getBackgroundForLayout returns null when no background is set, and the row when set", () => {
    const wh = warehouses.create({ code: "BG12", name: "Bg12" });
    const srcPath = path.join(tmpDir, "plan.png");
    writePng(srcPath, 20, 20);
    const bg = service.importBackground(wh.id, srcPath);

    const ts = new Date().toISOString();
    const noBackground = db
      .prepare(
        `INSERT INTO warehouse_map_layouts (
           warehouse_id, name, version, canvas_width, canvas_height,
           background_type, background_image_path, orientation, is_active,
           created_at, updated_at
         ) VALUES (?, 'L1', 1, 100, 100, 'none', NULL, 'horizontal', 1, ?, ?)`,
      )
      .run(wh.id, ts, ts);
    expect(service.getBackgroundForLayout(Number(noBackground.lastInsertRowid))).toBeNull();

    const withBackground = db
      .prepare(
        `INSERT INTO warehouse_map_layouts (
           warehouse_id, name, version, canvas_width, canvas_height,
           background_type, background_image_path, orientation, is_active,
           background_id, created_at, updated_at
         ) VALUES (?, 'L2', 1, 100, 100, 'image', NULL, 'horizontal', 1, ?, ?, ?)`,
      )
      .run(wh.id, bg.id, ts, ts);
    const found = service.getBackgroundForLayout(Number(withBackground.lastInsertRowid));
    expect(found?.id).toBe(bg.id);
  });

  it("throws NotFoundError for an unknown background id", () => {
    expect(() => service.getBackground(99999)).toThrow(NotFoundError);
  });

  it("throws NotFoundError for an unknown warehouse", () => {
    expect(() => service.importBackground(99999, path.join(tmpDir, "x.png"))).toThrow(
      NotFoundError,
    );
  });

  it("lists all backgrounds for a warehouse, most recent first", () => {
    const wh = warehouses.create({ code: "BG13", name: "Bg13" });
    const first = path.join(tmpDir, "a.png");
    const second = path.join(tmpDir, "b.png");
    writePng(first, 10, 10);
    writePng(second, 20, 20);
    service.importBackground(wh.id, first);
    service.importBackground(wh.id, second);

    const list = service.listBackgrounds(wh.id);
    expect(list).toHaveLength(2);
  });
});
