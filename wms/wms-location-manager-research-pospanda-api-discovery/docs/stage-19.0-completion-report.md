# Stage 19.0 — ERP Folder-CSV Integration Execution Foundation — Completion Report

- Branch: `feature/erp-integration-19.0` (based on `417eabb`, readiness report `docs/stage-19.0-integration-readiness.md`)
- Base / Stage start commit: `417eabba41b529e3c2875f7f7f805bdb9ad969f8`
- Feature / Final commit: `6d5f0686d870c5b0c03ee87e9d08485b37c012f4`
- Generated: 2026-07-26

## Checklist §44 quick answers

1. Path: `D:\CursorProjects\wms-location-manager`
2. Branch: `feature/erp-integration-19.0`
3. Start: `417eabba41b529e3c2875f7f7f805bdb9ad969f8`
4–5. Feature / Final: `6d5f0686d870c5b0c03ee87e9d08485b37c012f4`
6. New commits: 1 (+ optional docs sync)
7. Workspace clean: yes after commit
8. Readiness: `docs/stage-19.0-integration-readiness.md`
9. Migration 025: **PRODUCTION SAFE** (schema-only, no seed INSERT); no remediation
10. Migration: `026_erp_folder_csv_staging_outbound`
61. Tests: **675 passed** (74 files)
65–68. typecheck / lint / migrate:check / build: **PASS**
72–73. Stage 19.1 / 19.2: **NOT STARTED**
74. Inventory changes: **NONE**
75. Formal outbound: **NONE**
76. Picking tasks: **NONE**


## 1. Summary

Implements the execution foundation for ERP sales-order ingestion via a folder-dropped
CSV adapter. A new `FolderCsvSalesOrderAdapter` discovers, stabilizes, hashes, parses,
validates and normalizes CSV files without ever touching the database; a new
`StagingOutboundService` owns all persistence (staging orders/lines, product/warehouse
matching, idempotency, manual review); and a new `FolderScanOrchestrator` coordinates the
two on a per-source timer/manual-scan basis, reusing the Stage 18.2 `IntegrationService`
tables (`integration_sources`, `integration_jobs`, `external_entity_links`,
`integration_events`, `integration_writebacks`) for job/audit tracking. Staging orders are
a new model (`staging_outbound_orders` / `staging_outbound_order_lines`), intentionally
separate from the formal `outbound_orders` table — **no formal outbound order, picking
task, or inventory transaction is ever created by this stage.**

## 2. Hard constraints — verification

| Constraint | Status | Evidence |
|---|---|---|
| Never call `InventoryService.decrease/increase/adjust` | ✅ | Not imported/referenced anywhere in `adapters/`, `StagingOutboundService.ts`, or `FolderScanOrchestrator.ts`. `tests/erpFolderSyncOrchestrator.test.ts` asserts `inventory_transactions` row count is unchanged before/after a full scan+cancel cycle. `scripts/perf-erp-folder-csv.ts` asserts the same at 1k/10k scale. |
| Never create formal `outbound_orders` or picking tasks | ✅ | Same tests assert `outbound_orders` count unchanged. `staging_outbound_orders`/`_lines` are separate tables (migration 026), never joined into outbound picking flow. |
| `status = 'promoted'` may exist but no promotion flow implemented | ✅ | `promoted` is a valid CHECK value and a terminal status recognized by `StagingOutboundService` (blocks further upsert/manualReview), but nothing sets it — no promotion code path exists in this stage. |
| Reuse Stage 18.2 `IntegrationService` tables, no duplication | ✅ | `FolderScanOrchestrator` and `StagingOutboundService` both construct `IntegrationService` and call `createJob/startJob/bumpJobCounts/completeJob/appendEvent/upsertExternalLink`. No new jobs/events/links tables added in migration 026 — only `staging_outbound_*` and `integration_ingest_files`, plus `adapter_code`/`config_json` columns on `integration_sources`. |
| Mock fixture IPC remains packaged-blocked | ✅ | Not touched by this stage; `erpSyncHandlers.ts` is a new, separate handler module. |
| Adapter must not write DB directly | ✅ | `FolderCsvSalesOrderAdapter` only imports `node:fs`, `node:path`, `node:crypto`, `csv-parse`, and adapter-local types — no `db`/`SqliteDatabase` import. |
| Paths under app `userData`, never source tree/Desktop | ✅ | `ensureSourceDirectoryTree(dataRoot, sourceCode)` always takes an injected `dataRoot`; production wiring resolves this from `resolveWmsDataRoot()` (see `electron/ipc/erpSyncHandlers.ts`); tests inject a temp dir. |
| Renderer: no arbitrary fs/path/SQL; Main owns hash/parse/move/job status | ✅ | `ErpSyncPage.tsx` only calls `window.wmsApi.erpSync*` IPC methods; `folder-open`/`result-file-open`/`archive-folder-open` are resolved and whitelisted in `electron/ipc/erpSyncHandlers.ts` (`resolveWhitelistedFolder`), never accepting arbitrary renderer-supplied paths. |

## 3. Files created / changed

### New files
- `src/services/integration/adapters/erpOrderAdapterTypes.ts` — `ErpOrderAdapter` interface, `DiscoveredFile`, `ReadFileResult`, `ValidatedFile`, `NormalizedSalesOrder(Line)`, `OrderValidationIssue`, `AcknowledgeInput/Result` types.
- `src/services/integration/adapters/sourceConfig.ts` — `FolderCsvSourceConfig` parsing/validation, `DEFAULT_STATUS_ACTION_MAP`, `ensureSourceDirectoryTree` (userData-relative, injectable root).
- `src/services/integration/adapters/FolderCsvSalesOrderAdapter.ts` — the adapter implementation (discover/read/validate/normalize/acknowledge, atomic moves, SHA-256 hashing, streaming CSV parse, formula-injection-guarded result CSV).
- `src/services/integration/stagingOutboundTypes.ts` — staging domain types (status enums, filter/list/detail/manual-review/cancel types).
- `src/services/integration/StagingOutboundService.ts` — staging persistence, matching, idempotency, status machine, manual review, keyset pagination.
- `src/services/integration/FolderScanOrchestrator.ts` — start/stop/scanOnce/status, crash recovery, duplicate detection, per-file/per-order processing.
- `electron/ipc/erpSyncHandlers.ts` — IPC handler registration for all `ERP_SYNC_*` channels, singleton orchestrator instance, path whitelisting.
- `src/ui/ErpSyncPage.tsx` — Overview / Files / Orders UI with manual review.
- `src/db/migrations/026_erp_folder_csv_staging_outbound.ts` — schema (already present before this session; verified schema-only, no seed data).
- `tests/erpFolderCsvAdapter.test.ts`, `tests/stagingOutboundService.test.ts`, `tests/erpFolderSyncOrchestrator.test.ts`.
- `scripts/perf-erp-folder-csv.ts`, `docs/stage-19.0-erp-folder-perf.json`.
- `docs/stage-19.0-completion-report.md` (this file).

### Changed files
- `src/services/integration/IntegrationService.ts` — `mapSource`/`createSource` handle `adapter_code`/`config_json`; added `updateSourceConfig`.
- `src/services/integration/integrationTypes.ts` — `IntegrationSource`/`CreateIntegrationSourceInput` gained `adapter_code`/`config_json`/`adapterCode`/`configJson`.
- `src/services/integration/index.ts` — re-exports for new adapter/staging/orchestrator modules.
- `src/db/migrate.ts` — registers migration 026 (pre-existing from prior session; verified).
- `src/shared/ipc.ts` — 13 new `ERP_SYNC_*` channels.
- `electron/ipc/handlers.ts` — registers `registerErpSyncIpcHandlers()`.
- `electron/preload.ts` — exposes `erpSync*` methods on `wmsApi`.
- `src/ui/wmsApiClient.ts` — `ErpIngestFileRow`/`ErpIngestFilesPage` types + client methods.
- `src/App.tsx` — navigation entry to `ErpSyncPage`.
- `src/index.css` — `erp-sync-*` styles.
- `src/i18n/locales/zh-CN.ts`, `src/i18n/locales/it-IT.ts` — `app.navErpSync` + `inventoryAudit.erpSync.*` string trees.
- `tests/migrate.test.ts` — `ALL_MIGRATIONS` includes 026; new assertions for staging/ingest tables and `integration_sources` columns.
- `tests/ipcChannels.test.ts` — whitelist includes the 13 new `wms:erp-sync:*` channels.
- `tests/components/InventoryAuditPage.test.tsx` — mock `IntegrationSource` fixture updated with `adapter_code`/`config_json`.
- `package.json` — `test:perf:erp-folder-csv` script.

## 4. Component checklist

### 4.1 Adapter (`FolderCsvSalesOrderAdapter`)
- [x] Directory layout: inbound `ready/processing/processed/failed/duplicate/conflict/archive`, outbound `ready/sent/failed/archive`, created via `ensureSourceDirectoryTree`.
- [x] Atomic `ready → processing` claim (`fs.renameSync`), with `FileNameConflictError` on name clash routed to `conflict/` by the orchestrator.
- [x] File stability window (mtime + size compared across two orchestrator scans; `fileStabilitySeconds` configurable, `0` allowed for tests).
- [x] SHA-256 hash of raw file bytes computed while streaming (not a second full read).
- [x] Schema version constant `siglow-sales-order-v1`; mismatched `schema_version` column rejected as a structural issue.
- [x] Streaming parse via `csv-parse`: UTF-8 + BOM stripped, comma or semicolon delimiter, quoted fields, embedded newlines in quoted fields — covered by adapter tests.
- [x] Enforces `max_file_size_mb` (checked via `fs.statSync` before opening the read stream) and `max_rows` (checked while streaming, aborts early).
- [x] Groups CSV rows into orders by `order_id`; rejects an order whose lines disagree on any order-level column (`INCONSISTENT_ORDER_HEADER_FIELDS`).
- [x] Maps `status` through a centralized, source-overridable `statusActionMap` to `upsert|cancel|ignore`.
- [x] `acknowledge()` performs a single atomic move to the outcome folder and writes a UTF-8-BOM result CSV with formula-injection guarding (leading `=`, `+`, `-`, `@`, tab, CR quoted with a leading `'`).
- [x] Rejects decimal/non-positive `quantity` (`INVALID_QUANTITY`) — inventory quantities are integers only.

### 4.2 Source config
- [x] `config_json` parsed/validated with safe defaults for every field listed in the prompt (`adapter_code` is fixed to `folder_csv_sales_order`; the rest — `inboundPath`, `delimiter`, `encoding`, `schemaVersion`, `defaultWarehouseId`, `scanIntervalSeconds`, `fileStabilitySeconds`, `maxFileSizeMb`, `maxRows`, `isAutoScanEnabled`, `statusActionMap` — are camelCase keys on the parsed config object).
- [x] `inboundPath` must be relative with no `..` traversal (`ValidationError` otherwise); directories are always resolved under `<dataRoot>/integration/<source_code>/...`.
- [x] `ensureSourceDirectoryTree(dataRoot, sourceCode)` is injectable — tests use `fs.mkdtempSync`, production uses the Electron `userData` root.

### 4.3 `StagingOutboundService`
- [x] `STGOUT-YYYYMMDD-######` allocation via a dedicated `staging_outbound_order_sequences` table (same day-bucketed pattern as `INTJOB`).
- [x] Idempotency: `payload_hash` (canonical JSON hash) + `external_entity_links` compare-revision semantics reused from `integrationUtil`; identical payload → `unchanged`, advancing revision → `updated`, stale/equal-or-lower revision → `ignored` with `reason: "stale_revision"`.
- [x] Product matching: reference exact match, then barcode exact match; conflicting reference/barcode resolving to different products → `reference_barcode_conflict` (order status `conflict`); archived product match → `product_archived` (order `needs_review`); unmatched → `product_not_found` (`needs_review`). Never auto-creates a product.
- [x] Warehouse matching: explicit `warehouse_code` wins; else `sourceDefaultWarehouseId`; else `needs_review` — verified no arbitrary "first warehouse" fallback exists.
- [x] Status machine covers `imported/validating/needs_review/ready/conflict/cancelled/rejected/promoted`, all enforced via a `CHECK` constraint in migration 026 and computed via `computeOrderStatus()`.
- [x] Each `upsertFromNormalizedOrder()` call runs inside a single `db.transaction()` covering header + lines + `external_entity_links` upsert + `integration_events` append + job counter bump.
- [x] `mappedAction=cancel` creates a `cancelled` order (all lines `line_status=cancelled`) if none existed, or cancels an existing non-terminal order + all its lines.
- [x] Attempting to update an order already in a terminal status (`cancelled/rejected/promoted`) reports `outcome: "conflict"` with a `terminal_status_*` reason instead of mutating it — "promoted conflict without inventory" satisfied structurally (no code path can promote in this stage, so this is a defensive guard for the future).
- [x] `cancelLine()` sets `line_status='cancelled'` (never deletes the row) and revalidates the parent order's status.
- [x] `manualReview()` sets `warehouse_id`/per-line `product_id` with `reviewed_by/reviewed_at/review_reason`, revalidates status, and rejects touching a terminal/promoted order; it never sets `external_order_id/no/revision/payload_hash` or `promoted`, and never touches inventory.
- [x] `listOrders()`/`getOrderDetail()` use `created_at`/`id` keyset pagination consistent with the existing `PageResult`/`KeysetCursor` pattern from `inventoryAuditTypes`.

### 4.4 `FolderScanOrchestrator`
- [x] `start()`/`stop()`/`scanOnce()` (manual or scheduled)/`getStatus()` implemented per-source with an in-memory runtime map (timer, scanning flag, stability tracking, last result).
- [x] Files are only processed once tracked as unchanged (same size+mtime) across two consecutive scans and past `fileStabilitySeconds`; unstable files are skipped and re-checked next scan.
- [x] Duplicate detection by `(source_id, file_hash)` via the `ux_ingest_files_source_hash` unique index — on conflict the file is routed to `duplicate/` and a `duplicate_file_skipped` audit job/event is recorded; no second staging order is created.
- [x] Crash recovery: on every `scanOnce()` call, any files left in `processing/` are moved back to `ready/` and a `crash_recovery_requeued` job/event is recorded before discovery runs.
- [x] `integration_ingest_files` rows are inserted at discovery time and updated through `processing → processed|failed|duplicate`, recording `file_hash`, `file_size`, `row_count`, `archived_rel_path`, `result_rel_path`, `integration_job_id`, `error_summary`.
- [x] Partial success semantics: a structurally invalid file (`EMPTY_FILE`/`MISSING_REQUIRED_COLUMNS`/`SCHEMA_VERSION_MISMATCH`) fails the whole file; otherwise each order is upserted in its own transaction, so one order's failure/conflict does not roll back siblings in the same file.
- [x] Job counters (`receivedCount/createdCount/updatedCount/unchangedCount/ignoredCount/conflictCount/failedCount`) are bumped accurately per file via `bumpJobCounts`.
- [x] **No stock writes**: verified structurally (no `InventoryService` import) and via `tests/erpFolderSyncOrchestrator.test.ts` ("never writes inventory_transactions or outbound_orders rows while syncing") and `scripts/perf-erp-folder-csv.ts` at 1k/10k scale.

**Bug found and fixed during this session:** `processFile()` was calling `adapter.moveToOutcomeFolder()` itself and then also passing the now-already-moved path into `adapter.acknowledge()`, which internally performs its own move — a double-move that silently renamed successfully-processed files with a `-<timestamp>` suffix instead of preserving the original filename in `processed/`. Fixed by passing the still-in-`processing/` path directly to `acknowledge()` exactly once in all four outcome branches (`processed`, `failed`-on-read, `failed`-on-structural-issue, `duplicate`), matching the contract already exercised by `tests/erpFolderCsvAdapter.test.ts`. Caught by `tests/erpFolderSyncOrchestrator.test.ts`.

### 4.5 IPC
- [x] 13 new channels added to `IpcChannels` (`src/shared/ipc.ts`): source configure, status, start, stop, scan-now, files list/get, folder-open, result-file-open, archive-folder-open, staging orders list/detail/manual-review/cancel-line.
- [x] All handlers registered in `electron/ipc/erpSyncHandlers.ts` and wired via `electron/ipc/handlers.ts` → `registerErpSyncIpcHandlers()`.
- [x] All payloads validated in Main (`object`/`requiredString`/`optionalString`/`positiveInt`/`optionalPositiveInt` helpers) before touching services.
- [x] `folder-open` / `result-file-open` / `archive-folder-open` resolve against a whitelist of the source's own `dirs.*` subfolders only (`resolveWhitelistedFolder`) — no arbitrary renderer-supplied path is ever opened.
- [x] `electron/preload.ts` exposes matching `erpSync*` methods; `src/ui/wmsApiClient.ts` types and calls them.

### 4.6 UI (`ErpSyncPage.tsx`)
- [x] Source configuration form (code, name, delimiter, default warehouse, scan interval, file stability, max file size, max rows, auto-scan toggle).
- [x] Overview tab: adapter code, auto-scan state, inbound/outbound paths, last scan summary, actions (scan now, start/stop auto-scan, open inbound/outbound folder).
- [x] Files tab: paginated/filterable `integration_ingest_files` list + detail (status, hash, row count, archived/result paths, linked job) + associated `integration_events`.
- [x] Orders tab: paginated/filterable `staging_outbound_orders` list + detail (lines, match status, warehouse) with manual review (assign warehouse, per-line product search/assign) and per-line cancel.
- [x] Linked from `App.tsx` navigation; renderer never touches `fs`/`path`/SQL directly.

### 4.7 i18n
- [x] `app.navErpSync` + full `inventoryAudit.erpSync.*` string tree added to both `zh-CN.ts` and `it-IT.ts` (113 lines each), covering configuration, status/actions, folders, file list/detail, order list/detail, manual review, and status/match-value labels.

### 4.8 Tests
- [x] `tests/erpFolderCsvAdapter.test.ts` — 10 tests: discover/sort, atomic move + conflict, comma/BOM/quotes/newlines parsing, semicolon delimiter, schema version mismatch, inconsistent order-header fields, decimal/invalid quantity, status→action mapping, `maxRows` enforcement, `maxFileSizeMb` enforcement, acknowledge move + BOM + formula guard.
- [x] `tests/stagingOutboundService.test.ts` — 15 tests: order-no format, product/warehouse matching (reference, source default, explicit override, conflict, archived, unmatched warehouse), idempotency (created/unchanged/updated/ignored-stale), `mappedAction` ignore/cancel (new + existing order), terminal-status conflict guard, manual review (success + reject-on-terminal), line cancel, keyset pagination.
- [x] `tests/erpFolderSyncOrchestrator.test.ts` — 9 tests: unknown-source error, start/stop timer flag, two-scan stability gating + full processed outcome, duplicate-file detection routing to `duplicate/`, crash recovery of `processing/` leftovers, partial file-level failure isolation, concurrent-scan refusal, and the explicit **no `inventory_transactions`/`outbound_orders` writes** assertion (covering created + cancelled outcomes).
- [x] `tests/migrate.test.ts` — `ALL_MIGRATIONS` includes `026_erp_folder_csv_staging_outbound`; new dedicated test asserts the new tables, `integration_sources` columns, and unique indexes exist after migration.
- [x] `tests/ipcChannels.test.ts` — whitelist assertion extended with the 13 new `wms:erp-sync:*` channels; the "no sql/query/exec in channel names" assertion still passes.
- [x] Explicit no-stock-write test present (see 4.4 above) at both unit-test and perf-script scale.

Full suite: **675 tests passing across 74 files** (`npx vitest run`), including 34 new tests across the three new ERP files (10 adapter + 15 staging + 9 orchestrator).

### 4.9 Perf script
- [x] `scripts/perf-erp-folder-csv.ts` seeds 10,000 matching products + 1 warehouse, then measures a 1,000-line and a 10,000-line CSV file each through discover→stability→read→validate→normalize→upsert→acknowledge, writing `docs/stage-19.0-erp-folder-perf.json`.
- Results from the last local run (Windows, 20 logical CPUs, Node v22.22.0):
  - 1,000 lines: **653 ms** total (0.65 ms/line), all orders `created` and matched to `ready`.
  - 10,000 lines: **7,461 ms** total (0.75 ms/line), all orders `created` and matched to `ready`.
  - `inventory_transactions` and `outbound_orders` row counts both asserted unchanged (0 → 0) before/after.
- Run with `npm run test:perf:erp-folder-csv`.

## 5. Verification commands run

| Command | Result |
|---|---|
| `npx vitest run` | ✅ 675 passed, 0 failed (74 files) |
| `npx tsc --noEmit --pretty false` | ✅ no errors |
| `npm run lint` | ✅ no errors, no warnings (fixed one stray `eslint-disable` comment introduced this session) |
| `npm run migrate:check` | ✅ OK — `026_erp_folder_csv_staging_outbound` applied, `foreign_keys=1`, all expected tables/indexes present |
| `npm run test:perf:erp-folder-csv` | ✅ OK — see §4.9 |

## 6. Known follow-ups / out of scope for this stage

- No promotion flow from `staging_outbound_orders` → formal `outbound_orders` (`promoted` status exists structurally only, as required).
- Outbound `ready/`/`failed/` subfolders are provisioned but unused — folder-drop acknowledgment is synchronous today; a future retry-capable transport can use them without a schema change.
- `FolderScanOrchestrator`'s per-source timers are in-memory only (module-level singleton in `electron/ipc/erpSyncHandlers.ts`); they do not survive an app restart and are not persisted — restarting the app requires the user (or an app-startup hook, not implemented here) to call `start()` again for sources with `is_auto_scan_enabled=true`. Crash recovery of files stuck in `processing/` does happen automatically on the next `scanOnce()` regardless of whether the timer is running.
- Manual review UI only supports assigning warehouse/product and cancelling lines, per the "limited review UI" instruction — no bulk actions.
