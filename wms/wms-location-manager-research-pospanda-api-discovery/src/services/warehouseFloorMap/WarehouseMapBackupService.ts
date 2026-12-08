import { ZipArchive } from "archiver";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SqliteDatabase } from "../../db/connection.js";
import { listAppliedMigrations } from "../../db/migrate.js";
import { ValidationError } from "../../db/validation.js";
import type { BackupManifest, CreateBackupResult, RestoreBackupResult } from "./types.js";
import { readZipEntries } from "./zipUtil.js";

const DB_ENTRY_NAME = "wms.sqlite";
const MANIFEST_ENTRY_NAME = "manifest.json";
const BACKGROUNDS_ENTRY_PREFIX = "warehouse-map-backgrounds/";

/** @types/better-sqlite3 does not declare the native `backup()` online-backup method. */
interface BackupCapableDatabase {
  backup(destinationFile: string): Promise<{ totalPages: number; remainingPages: number }>;
}

async function backupDatabaseFile(db: SqliteDatabase, destinationFile: string): Promise<void> {
  await (db as unknown as BackupCapableDatabase).backup(destinationFile);
}

export interface WarehouseMapBackupServiceOptions {
  db: SqliteDatabase;
  databasePath: string;
  backgroundsDir: string;
  appVersion: string;
  /** Called right before the on-disk database file is overwritten during restore — e.g. to close the live connection. */
  beforeDatabaseReplace?: () => void;
  /** Called right after the on-disk database file has been overwritten during restore — e.g. to reopen the connection. */
  afterDatabaseReplace?: () => void;
}

function nowStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * Stage 17.3: full application backup/restore as a single zip containing a
 * consistent copy of the SQLite database, every warehouse-map background
 * image, and a manifest with content hashes. Restoring is validate-first
 * (manifest shape + per-file SHA-256) and always takes a fresh pre-restore
 * backup before touching any live file, so a failed or corrupt restore can
 * be rolled back automatically.
 */
export class WarehouseMapBackupService {
  constructor(private readonly options: WarehouseMapBackupServiceOptions) {}

  async createBackup(outputPath?: string, opts?: { createdBy?: string | null }): Promise<CreateBackupResult> {
    void opts;
    const targetPath = outputPath ?? this.defaultBackupPath();
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-backup-"));
    try {
      const tempDbPath = path.join(tempDir, DB_ENTRY_NAME);
      await backupDatabaseFile(this.options.db, tempDbPath);

      const backgroundFiles = this.collectBackgroundFiles();
      const manifest: BackupManifest = {
        schemaVersion: 1,
        appVersion: this.options.appVersion,
        databaseSchemaVersion: this.latestMigrationId(),
        createdAt: new Date().toISOString(),
        backgroundFiles: backgroundFiles.map(({ relativePath, sha256, size }) => ({
          relativePath,
          sha256,
          size,
        })),
      };

      await this.writeZip(targetPath, tempDbPath, backgroundFiles, manifest);

      const sizeBytes = fs.statSync(targetPath).size;
      return { outputPath: targetPath, manifest, sizeBytes };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  async restoreBackup(zipPath: string, opts?: { createdBy?: string | null }): Promise<RestoreBackupResult> {
    if (typeof zipPath !== "string" || zipPath.trim() === "") {
      throw new ValidationError("zipPath is required");
    }
    if (!fs.existsSync(zipPath)) {
      throw new ValidationError("Backup file not found");
    }

    const { manifest, entryByName } = this.readAndValidateArchive(zipPath);

    const preRestore = await this.createBackup(undefined, { createdBy: opts?.createdBy ?? "pre-restore" });

    try {
      this.applyEntriesToDisk(manifest, entryByName);
      return { restored: true, preRestoreBackupPath: preRestore.outputPath, manifest };
    } catch (error) {
      try {
        const rollback = this.readAndValidateArchive(preRestore.outputPath);
        this.applyEntriesToDisk(rollback.manifest, rollback.entryByName);
      } catch {
        /* best effort — surfaces the original error either way */
      }
      throw error;
    }
  }

  private readAndValidateArchive(zipPath: string): {
    manifest: BackupManifest;
    entryByName: Map<string, Buffer>;
  } {
    const zipBuffer = fs.readFileSync(zipPath);
    const entries = readZipEntries(zipBuffer);
    const entryByName = new Map(entries.map((e) => [e.name, e.data]));

    const manifestEntry = entryByName.get(MANIFEST_ENTRY_NAME);
    if (!manifestEntry) {
      throw new ValidationError("Backup archive is missing manifest.json");
    }
    let manifest: BackupManifest;
    try {
      manifest = JSON.parse(manifestEntry.toString("utf8")) as BackupManifest;
    } catch {
      throw new ValidationError("Backup manifest is not valid JSON");
    }
    if (manifest.schemaVersion !== 1) {
      throw new ValidationError(`Unsupported backup schemaVersion: ${manifest.schemaVersion}`);
    }
    if (!Array.isArray(manifest.backgroundFiles)) {
      throw new ValidationError("Backup manifest is missing backgroundFiles");
    }

    if (!entryByName.has(DB_ENTRY_NAME)) {
      throw new ValidationError("Backup archive is missing wms.sqlite");
    }

    for (const file of manifest.backgroundFiles) {
      const entry = entryByName.get(`${BACKGROUNDS_ENTRY_PREFIX}${file.relativePath}`);
      if (!entry) {
        throw new ValidationError(`Backup archive is missing background file: ${file.relativePath}`);
      }
      if (entry.length !== file.size) {
        throw new ValidationError(`Background file size mismatch: ${file.relativePath}`);
      }
      const hash = createHash("sha256").update(entry).digest("hex");
      if (hash !== file.sha256) {
        throw new ValidationError(`Background file hash mismatch: ${file.relativePath}`);
      }
    }

    return { manifest, entryByName };
  }

  /** Stages the restore in a temp dir, then atomically swaps it into place. Never called before validation. */
  private applyEntriesToDisk(manifest: BackupManifest, entryByName: Map<string, Buffer>): void {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-restore-"));
    try {
      const tempDbPath = path.join(tempDir, DB_ENTRY_NAME);
      fs.writeFileSync(tempDbPath, entryByName.get(DB_ENTRY_NAME)!);

      const tempBackgroundsDir = path.join(tempDir, "warehouse-map-backgrounds");
      fs.mkdirSync(tempBackgroundsDir, { recursive: true });
      for (const file of manifest.backgroundFiles) {
        const entry = entryByName.get(`${BACKGROUNDS_ENTRY_PREFIX}${file.relativePath}`)!;
        fs.writeFileSync(path.join(tempBackgroundsDir, file.relativePath), entry);
      }

      this.options.beforeDatabaseReplace?.();
      try {
        this.replaceFileAtomically(tempDbPath, this.options.databasePath);
        this.replaceDirectoryAtomically(tempBackgroundsDir, this.options.backgroundsDir);
      } finally {
        this.options.afterDatabaseReplace?.();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  private replaceFileAtomically(srcPath: string, destPath: string): void {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    try {
      fs.renameSync(srcPath, destPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EXDEV") {
        fs.copyFileSync(srcPath, destPath);
        fs.unlinkSync(srcPath);
      } else {
        throw error;
      }
    }
  }

  private replaceDirectoryAtomically(srcDir: string, destDir: string): void {
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    try {
      fs.renameSync(srcDir, destDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EXDEV") {
        fs.mkdirSync(destDir, { recursive: true });
        for (const entry of fs.readdirSync(srcDir)) {
          fs.copyFileSync(path.join(srcDir, entry), path.join(destDir, entry));
        }
      } else {
        throw error;
      }
    }
  }

  private writeZip(
    targetPath: string,
    dbPath: string,
    backgroundFiles: Array<{ relativePath: string; absolutePath: string }>,
    manifest: BackupManifest,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(targetPath);
      const archive = new ZipArchive({ zlib: { level: 9 } });

      output.on("close", () => resolve());
      output.on("error", reject);
      archive.on("error", reject);
      archive.pipe(output);

      archive.append(fs.readFileSync(dbPath), { name: DB_ENTRY_NAME });
      for (const file of backgroundFiles) {
        archive.append(fs.readFileSync(file.absolutePath), {
          name: `${BACKGROUNDS_ENTRY_PREFIX}${file.relativePath}`,
        });
      }
      archive.append(Buffer.from(JSON.stringify(manifest, null, 2), "utf8"), { name: MANIFEST_ENTRY_NAME });

      archive.finalize().catch(reject);
    });
  }

  private collectBackgroundFiles(): Array<{ relativePath: string; absolutePath: string; sha256: string; size: number }> {
    if (!fs.existsSync(this.options.backgroundsDir)) return [];
    const entries = fs.readdirSync(this.options.backgroundsDir, { withFileTypes: true });
    const files: Array<{ relativePath: string; absolutePath: string; sha256: string; size: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue; // backgrounds dir is flat (UUID filenames)
      const absolutePath = path.join(this.options.backgroundsDir, entry.name);
      const buf = fs.readFileSync(absolutePath);
      files.push({
        relativePath: entry.name,
        absolutePath,
        sha256: createHash("sha256").update(buf).digest("hex"),
        size: buf.length,
      });
    }
    return files;
  }

  private latestMigrationId(): string {
    const applied = listAppliedMigrations(this.options.db);
    return applied.length > 0 ? applied[applied.length - 1]! : "none";
  }

  private defaultBackupPath(): string {
    return path.join(path.dirname(this.options.databasePath), "backups", `wms-backup-${nowStamp()}.zip`);
  }
}
