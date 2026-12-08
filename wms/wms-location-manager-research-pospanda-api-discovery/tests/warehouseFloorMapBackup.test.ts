import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZipArchive } from "archiver";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError, WarehouseRepository, openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { WarehouseMapBackupService } from "../src/services/warehouseFloorMap/index.js";
import { readZipEntries } from "../src/services/warehouseFloorMap/zipUtil.js";

/**
 * Rewrites a zip in place with mutated entry contents. Entries are compressed, so tampering must
 * go through a real decode/re-encode round-trip rather than patching raw bytes in the archive.
 */
async function rewriteZipEntries(zipPath: string, mutate: (entries: Map<string, Buffer>) => void): Promise<void> {
  const entries = new Map(readZipEntries(fs.readFileSync(zipPath)).map((e) => [e.name, e.data]));
  mutate(entries);

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });
    output.on("close", () => resolve());
    output.on("error", reject);
    archive.on("error", reject);
    archive.pipe(output);
    for (const [name, data] of entries) {
      archive.append(data, { name });
    }
    archive.finalize().catch(reject);
  });
}

describe("WarehouseMapBackupService", () => {
  let tmpDir: string;
  let dataDir: string;
  let databasePath: string;
  let backgroundsDir: string;
  let db: SqliteDatabase;

  function writeBackgroundFile(name: string, contents: string): void {
    fs.mkdirSync(backgroundsDir, { recursive: true });
    fs.writeFileSync(path.join(backgroundsDir, name), contents);
  }

  /** Closing db is deferred to the service's beforeDatabaseReplace hook so the pre-restore backup can still read it. */
  function makeService(closesDbOnReplace = false): WarehouseMapBackupService {
    const closeHook = (): void => {
      try {
        db.close();
      } catch {
        /* already closed */
      }
    };
    return new WarehouseMapBackupService(
      closesDbOnReplace
        ? { db, databasePath, backgroundsDir, appVersion: "0.3.0", beforeDatabaseReplace: closeHook }
        : { db, databasePath, backgroundsDir, appVersion: "0.3.0" },
    );
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-backup-svc-test-"));
    dataDir = path.join(tmpDir, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    databasePath = path.join(dataDir, "wms.sqlite");
    backgroundsDir = path.join(dataDir, "warehouse-map-backgrounds");
    db = openDatabase(databasePath, { wal: false });
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      /* already closed by a test */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("createBackup produces a zip with manifest.json, wms.sqlite and background files", async () => {
    writeBackgroundFile("bg1.png", "fake-png-bytes-1");
    writeBackgroundFile("bg2.png", "fake-png-bytes-2");
    const service = makeService();

    const outputPath = path.join(tmpDir, "out", "backup.zip");
    const result = await service.createBackup(outputPath);

    expect(fs.existsSync(outputPath)).toBe(true);
    expect(result.manifest.schemaVersion).toBe(1);
    expect(result.manifest.appVersion).toBe("0.3.0");
    expect(result.manifest.backgroundFiles).toHaveLength(2);
    expect(result.sizeBytes).toBeGreaterThan(0);

    const header = fs.readFileSync(outputPath).subarray(0, 2).toString("utf8");
    expect(header).toBe("PK");
  });

  it("createBackup includes the current applied migration id as databaseSchemaVersion", async () => {
    const service = makeService();
    const result = await service.createBackup(path.join(tmpDir, "out2.zip"));
    expect(result.manifest.databaseSchemaVersion).toMatch(/^\d{3}_/);
  });

  it("createBackup works with no background files present yet", async () => {
    const service = makeService();
    const result = await service.createBackup(path.join(tmpDir, "out3.zip"));
    expect(result.manifest.backgroundFiles).toEqual([]);
  });

  it("restoreBackup round-trips the database content and background files", async () => {
    const warehouses = new WarehouseRepository(db);
    warehouses.create({ code: "BK1", name: "Before Restore" });
    writeBackgroundFile("bg1.png", "original-bytes");
    const service = makeService(true);
    const backupPath = path.join(tmpDir, "roundtrip.zip");
    await service.createBackup(backupPath);

    // Mutate current state after the backup was taken.
    warehouses.create({ code: "BK2", name: "Added After Backup" });
    fs.writeFileSync(path.join(backgroundsDir, "bg1.png"), "mutated-bytes");

    const result = await service.restoreBackup(backupPath);
    expect(result.restored).toBe(true);
    expect(result.preRestoreBackupPath).toBeTruthy();
    expect(fs.existsSync(result.preRestoreBackupPath!)).toBe(true);

    const restoredDb = openDatabase(databasePath, { wal: false, migrate: false });
    const rows = restoredDb.prepare(`SELECT code FROM warehouses ORDER BY code`).all() as Array<{ code: string }>;
    expect(rows.map((r) => r.code)).toEqual(["BK1"]);
    restoredDb.close();

    expect(fs.readFileSync(path.join(backgroundsDir, "bg1.png"), "utf8")).toBe("original-bytes");
  });

  it("restoreBackup rejects a zip missing manifest.json", async () => {
    const service = makeService();
    const badZipPath = path.join(tmpDir, "not-a-backup.zip");
    fs.writeFileSync(badZipPath, "not actually a zip");
    await expect(service.restoreBackup(badZipPath)).rejects.toThrow(ValidationError);
  });

  it(
    "restoreBackup rejects a backup with a tampered background file (hash mismatch) without touching disk",
    async () => {
    writeBackgroundFile("bg1.png", "original-bytes");
    const service = makeService();
    const backupPath = path.join(tmpDir, "tamper.zip");
    await service.createBackup(backupPath);

    // Corrupt the archive's background entry payload while keeping manifest hashes unchanged.
    await rewriteZipEntries(backupPath, (entries) => {
      entries.set("warehouse-map-backgrounds/bg1.png", Buffer.from("TAMPERED-BYTES"));
    });

    const dbContentBefore = fs.readFileSync(databasePath);
    await expect(service.restoreBackup(backupPath)).rejects.toThrow(ValidationError);
    expect(fs.readFileSync(databasePath)).toEqual(dbContentBefore);
  },
    15_000,
  );
  it("restoreBackup rejects a backup whose manifest reports an unsupported schemaVersion", async () => {
    const service = makeService();
    const backupPath = path.join(tmpDir, "wrong-schema.zip");
    await service.createBackup(backupPath);

    await rewriteZipEntries(backupPath, (entries) => {
      const manifest = JSON.parse(entries.get("manifest.json")!.toString("utf8")) as { schemaVersion: number };
      manifest.schemaVersion = 2;
      entries.set("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
    });

    await expect(service.restoreBackup(backupPath)).rejects.toThrow(ValidationError);
  });

  it("restoreBackup rejects a non-existent zip path", async () => {
    const service = makeService();
    await expect(service.restoreBackup(path.join(tmpDir, "missing.zip"))).rejects.toThrow(ValidationError);
  });

  it("restoreBackup rolls back to the pre-restore snapshot when the disk swap fails", async () => {
    const warehouses = new WarehouseRepository(db);
    warehouses.create({ code: "RB1", name: "Original" });
    const service = makeService(true);
    const backupPath = path.join(tmpDir, "for-rollback.zip");
    await service.createBackup(backupPath);

    warehouses.create({ code: "RB2", name: "Changed before failed restore" });

    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("simulated disk failure");
    });

    await expect(service.restoreBackup(backupPath)).rejects.toThrow("simulated disk failure");
    renameSpy.mockRestore();

    // Rollback re-applied the pre-restore snapshot (taken just before this restore attempt), so the
    // DB is back to exactly the logical state it was in right before the failed swap (RB1 + RB2),
    // not the older "for-rollback.zip" state (RB1 only). Raw bytes aren't compared: the online
    // backup API used for the pre-restore snapshot doesn't guarantee byte-identical files.
    const restoredDb = openDatabase(databasePath, { wal: false, migrate: false });
    const rows = restoredDb.prepare(`SELECT code FROM warehouses ORDER BY code`).all() as Array<{ code: string }>;
    restoredDb.close();
    expect(rows.map((r) => r.code)).toEqual(["RB1", "RB2"]);
  });

  it("restoreBackup calls beforeDatabaseReplace/afterDatabaseReplace hooks around the disk swap", async () => {
    const events: string[] = [];
    const service = new WarehouseMapBackupService({
      db,
      databasePath,
      backgroundsDir,
      appVersion: "0.3.0",
      beforeDatabaseReplace: () => {
        events.push("before");
        try {
          db.close();
        } catch {
          /* already closed */
        }
      },
      afterDatabaseReplace: () => events.push("after"),
    });
    const backupPath = path.join(tmpDir, "hooks.zip");
    await service.createBackup(backupPath);

    await service.restoreBackup(backupPath);
    expect(events).toEqual(["before", "after"]);
  });

  it("restoreBackup uses a default output path (under a backups/ directory) for the automatic pre-restore backup", async () => {
    const service = makeService(true);
    const backupPath = path.join(tmpDir, "default-path.zip");
    await service.createBackup(backupPath);

    const result = await service.restoreBackup(backupPath);
    expect(result.preRestoreBackupPath).toContain("backups");
    expect(fs.existsSync(result.preRestoreBackupPath!)).toBe(true);
  });
});
