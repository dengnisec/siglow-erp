/**
 * SQLite backup / restore with sha256 manifest and post-restore consistency counts.
 *
 * backup: npx tsx scripts/release-db-backup-restore.ts --backup <dbPath> --outDir <dir>
 * restore: npx tsx scripts/release-db-backup-restore.ts --restore <backupDir> --target <dbPath>
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, type SqliteDatabase } from "../src/db/index.js";
import { runStockConsistencyChecks } from "./release-1.0-acceptance.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = path.join(ROOT, "docs");

function nowIso(): string {
  return new Date().toISOString();
}

function parseArgs(argv: string[]) {
  const out: Record<string, string> = {};
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) throw new Error(`Missing value for --${key}`);
      out[key] = val;
      i += 1;
    }
  }
  return out;
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function copyIfExists(src: string, dest: string): boolean {
  if (!fs.existsSync(src)) return false;
  fs.copyFileSync(src, dest);
  return true;
}

function backupDb(dbPath: string, outDir: string) {
  if (!fs.existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = nowIso().replace(/[:.]/g, "-");
  const backupDir = path.join(outDir, `backup-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const base = path.basename(dbPath);
  const destDb = path.join(backupDir, base);
  fs.copyFileSync(dbPath, destDb);

  const files: Array<{ name: string; sha256: string; bytes: number }> = [
    {
      name: base,
      sha256: sha256File(destDb),
      bytes: fs.statSync(destDb).size,
    },
  ];

  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${dbPath}${suffix}`;
    if (copyIfExists(sidecar, path.join(backupDir, `${base}${suffix}`))) {
      const p = path.join(backupDir, `${base}${suffix}`);
      files.push({ name: `${base}${suffix}`, sha256: sha256File(p), bytes: fs.statSync(p).size });
    }
  }

  const manifest = {
    createdAt: nowIso(),
    sourceDb: path.resolve(dbPath),
    backupDir: path.resolve(backupDir),
    files,
  };
  fs.writeFileSync(path.join(backupDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  return { backupDir, manifest };
}

function consistencySnapshot(db: SqliteDatabase) {
  const checks = runStockConsistencyChecks(db);
  return {
    relationCount: checks.relationCount,
    totalQuantity: checks.totalQuantity,
    negativeStock: checks.negativeStock,
    orphanRelations: checks.orphanRelations,
    ledgerDeltaVsOnHand: checks.ledgerDeltaVsOnHand,
    pass: checks.pass,
  };
}

function restoreDb(backupDir: string, targetPath: string) {
  const manifestPath = path.join(backupDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error(`manifest.json not found in ${backupDir}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    files: Array<{ name: string; sha256: string }>;
  };

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  for (const f of manifest.files) {
    const src = path.join(backupDir, f.name);
    if (!fs.existsSync(src)) throw new Error(`Missing backup file: ${src}`);
    const hash = sha256File(src);
    if (hash !== f.sha256) throw new Error(`Checksum mismatch for ${f.name}`);
    const dest =
      f.name.endsWith("-wal") || f.name.endsWith("-shm")
        ? `${targetPath}${f.name.slice(f.name.lastIndexOf("-"))}`
        : targetPath;
    fs.copyFileSync(src, dest);
  }

  const db = openDatabase(targetPath);
  const checks = consistencySnapshot(db);
  db.close();

  return { targetPath: path.resolve(targetPath), checks, manifestVerified: true };
}

function writeResult(payload: unknown) {
  fs.mkdirSync(DOCS, { recursive: true });
  const p = path.join(DOCS, "release-1.0-backup-restore.json");
  fs.writeFileSync(p, `${JSON.stringify(payload, null, 2)}\n`);
  return p;
}

async function main() {
  const args = parseArgs(process.argv);
  const startedAt = nowIso();
  let result: Record<string, unknown>;

  if (args.backup && args.outDir) {
    const { backupDir, manifest } = backupDb(path.resolve(args.backup), path.resolve(args.outDir));
    result = {
      mode: "backup",
      startedAt,
      finishedAt: nowIso(),
      pass: true,
      backupDir,
      manifest,
    };
    console.log(`Backup OK → ${backupDir}`);
  } else if (args.restore && args.target) {
    const restored = restoreDb(path.resolve(args.restore), path.resolve(args.target));
    result = {
      mode: "restore",
      startedAt,
      finishedAt: nowIso(),
      pass: restored.checks.pass,
      ...restored,
    };
    console.log(`Restore ${restored.checks.pass ? "PASS" : "FAIL"} → ${restored.targetPath}`);
  } else {
    console.error(
      "Usage:\n  --backup <dbPath> --outDir <dir>\n  --restore <backupDir> --target <dbPath>",
    );
    process.exitCode = 1;
    return;
  }

  const outPath = writeResult(result);
  console.log(`Report: ${outPath}`);
  if (result.pass === false) process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
