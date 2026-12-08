# SIGLOW WMS 1.0.0-rc.1 — Backup & Restore

## Production database location

```text
Production: <Electron userData>/wms.sqlite
Development: <project>/data/wms-dev.sqlite
Override: WMS_DB_PATH
```

WAL mode may create sibling files:

```text
wms.sqlite
wms.sqlite-wal
wms.sqlite-shm
```

## Controlled CLI (Release Readiness)

```text
npx tsx scripts/release-db-backup-restore.ts --backup <dbPath> --outDir <dir>
npx tsx scripts/release-db-backup-restore.ts --restore <backupDir> --target <dbPath>
```

Backup writes a timestamped folder with DB copies + SHA-256 manifest.  
Restore copies into a new path, opens DB, runs migrations, and writes consistency counts to `docs/release-1.0-backup-restore.json`.

## Recommended operator procedure

1. Quit the application (ensure DB closed)
2. Copy `wms.sqlite` (+ `-wal`/`-shm` if present) to secure storage
3. Record file hashes
4. To restore: stop app, replace files (or restore to a new path and set `WMS_DB_PATH` for verification), start app
5. Confirm migrations apply once; verify stock totals

## Map backup (existing UI)

Warehouse floor map has a separate backup panel (DB + backgrounds) requiring an edit session PIN. That path is for map assets + DB bundle — see Floor Map UI. It does not replace whole-app DR policy.

## Rules

- Do not auto-repair stock during restore
- Prefer restore-to-new-path verification before overwriting production
- Never commit backup files into Git
