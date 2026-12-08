# Warehouse Map Backup & Restore (Stage 17.3)

Combined ZIP backup of the SQLite database **and** the
`warehouse-map-backgrounds` directory, with a SHA-256 manifest. Manual
file-copy guidance from Stage 17.2 still applies if you prefer OS-level
snapshots; the in-app flow below is the supported product path.

## What is in a combined backup

1. **SQLite database file** (and WAL/SHM sidecars when present) — layouts,
   blocks, bindings, backgrounds metadata, versions, PIN hash, guides,
   export templates, backup run history.
2. **`warehouse-map-backgrounds` directory** — image bytes referenced by
   `relative_path` / hash rows.
3. **`manifest.json`** — `schemaVersion`, `appVersion`,
   `databaseSchemaVersion`, `createdAt`, and per-file SHA-256 for background
   files.

## In-app create (Settings)

1. Open **设置 → 组合备份**.
2. Click **创建备份** — a save dialog picks the `.zip` path.
3. `WarehouseMapBackupService.createBackup` writes the archive and records a
   row in `warehouse_map_backup_runs`.

IPC: `wms:floor-map:backup-create` →
`{ cancelled } | { cancelled: false, outputPath, manifest, sizeBytes }`.

## In-app restore (Settings)

Restore is destructive and requires a **valid edit session** (PIN):

1. Click **还原备份**. If no session is open, the UI prompts for PIN setup /
   verify via the existing floor-map PIN dialog.
2. Confirm the warning dialog. The service attempts a **pre-restore backup**
   of the current DB + backgrounds before replacing anything
   (`preRestoreBackupPath` on success).
3. Pick the `.zip` in the open dialog.
4. On success the DB is swapped and reopened; on failure the original files
   are kept and the UI surfaces
   `restoreFailedKeptOriginal`.

IPC: `wms:floor-map:backup-restore(sessionToken)` →
`{ cancelled } | { cancelled: false, restored, preRestoreBackupPath, manifest }`.

## Manual procedure (still valid)

1. (Optional) Pause active editing — publish or cancel drafts first.
2. Copy the SQLite file (+ WAL/SHM) and the entire
   `warehouse-map-backgrounds` directory together.
3. Restore both to their original locations, restart the app, confirm
   Settings → About schema list, then open the floor overview and run
   publish validation if a draft exists.

## Tables / settings of note

| Table / key | Purpose |
| --- | --- |
| `warehouse_map_backgrounds` | Background image metadata |
| `warehouse_map_layout_versions` | Immutable snapshots (+ Stage 17.3 `diff_summary_json`) |
| `warehouse_map_guides` | Alignment guides |
| `warehouse_map_export_templates` | Export presets |
| `warehouse_map_backup_runs` | Create-backup audit trail |
| `app_settings` PIN keys | Restoring an old backup restores the PIN in effect at that time |

## Known limitations

- Restoring reverts the PIN hash to the backup’s value — communicate this
  before handing the machine back to operators.
- Pre-restore backup may be `null` if the safety copy itself fails; the
  restore then aborts without replacing the live DB.
