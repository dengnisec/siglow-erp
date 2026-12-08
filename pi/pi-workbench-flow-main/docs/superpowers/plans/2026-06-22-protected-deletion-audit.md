# Protected Deletion and Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Require the shared password, a second confirmation, and a reason for every deletion while creating immutable synchronized audit logs and local non-propagating tombstones.

**Architecture:** A global deletion guard modal verifies the shared password through the Electron sync service. Persisted deletion functions receive an authorization payload and write business deletion plus audit rows in one Dexie transaction. Local tombstones live in Electron userData; deletion logs live in Dexie and flow through sync snapshots as add-only records.

**Tech Stack:** React 19, TypeScript 6, Dexie 4, Electron IPC, Node crypto scrypt

**Depends on:** `2026-06-22-jianguoyun-sync-core.md` Tasks 1–8.

---

## File map

- Modify `src/types/index.ts`: deletion log and authorization types.
- Modify `src/db/index.ts`: Dexie version 6 and `deletionLogs` table.
- Create `src/lib/deletionAudit.ts`: sanitized summaries and log builders.
- Create `src/context/DeletionGuardContext.tsx`: global password/reason modal service.
- Create `src/components/DeletionLogPanel.tsx`: read-only log viewer.
- Modify `src/store/WorkbenchContext.tsx`: transactional guarded persisted deletes.
- Modify deletion callers in `ClearDataPanel`, `PILinesTable`, `SeaFreightCard`, `SkuAliasPanel`, `ExchangeRatePanel`, `SystemCurrencyPanel`, `DatabaseBackupPanel`, and Add Product/Demand/PI draft forms.
- Modify sync snapshot/merge files to carry add-only logs.
- Add focused deletion tests.

### Task 1: Add deletion log schema without losing existing data

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/db/index.ts`
- Modify: `src/lib/databaseBackup.ts`
- Create: `tests/deletion-audit.test.ts`

- [ ] Define:

```ts
export type DeletionOperation = 'single' | 'batch' | 'clear-category' | 'clear-all' | 'replace-import' | 'draft'

export interface DeletionAuthorization {
  operator: string
  deviceId: string
  reason: string
  verifiedAt: string
}

export interface DeletionLog {
  id: string
  createdAt: string
  operator: string
  deviceId: string
  entityType: string
  operation: DeletionOperation
  recordIds: string[]
  recordLabels: string[]
  reason: string
  count: number
  beforeSummary: unknown
}
```

- [ ] Add `deletionLogs!: Table<DeletionLog, string>` and Dexie version 6 store `deletionLogs: 'id, createdAt, operator, deviceId, entityType, operation'` while repeating all existing stores unchanged.
- [ ] Extend backups with optional `deletionLogs`; accept old backup version 1 and new version 2, and never clear existing deletion logs during replace import.
- [ ] Test that v1 backups validate, v2 backups preserve logs, and replace import does not delete logs.

### Task 2: Build sanitized immutable audit records

**Files:**
- Create: `src/lib/deletionAudit.ts`
- Test: `tests/deletion-audit.test.ts`

- [ ] Implement recursive sanitization that removes `productImage`, Blob URLs, data URLs, raw image fields, and binary values while retaining identifiers, names, quantities, dates, and status.
- [ ] Implement:

```ts
export function buildDeletionLog(input: {
  entityType: string
  operation: DeletionOperation
  records: Array<{ id: string; label: string; value: unknown }>
  authorization: DeletionAuthorization
}): DeletionLog
```

- [ ] Require trimmed nonempty operator, device ID, password-verified timestamp, and reason.
- [ ] Do not expose any function that deletes or clears deletion logs.
- [ ] Test image removal, required fields, stable IDs, batch counts, and summary size limits.

### Task 3: Add global shared-password deletion guard

**Files:**
- Create: `src/context/DeletionGuardContext.tsx`
- Modify: `src/App.tsx`
- Modify: `src/vite-env.d.ts`
- Test: `tests/deletion-guard-validation.test.ts`

- [ ] Expose:

```ts
requestDeletion<T>(request: {
  title: string
  entityType: string
  operation: DeletionOperation
  records: Array<{ id: string; label: string; value: unknown }>
  warning: string
  execute: (authorization: DeletionAuthorization) => Promise<T>
}): Promise<T | undefined>
```

- [ ] Modal shows type/count/labels, explicit non-propagation warning, password, mandatory reason, cancel, and final destructive confirmation.
- [ ] Verify password through `window.desktop.sync.verifyPassword`; derive operator/device from verified sync settings rather than editable modal fields.
- [ ] Disable confirmation for empty password/reason, wrong password, missing workspace, or in-flight action.
- [ ] Mount one provider/modal globally; do not create separate password implementations in individual components.

### Task 4: Make persisted deletions transactional and audited

**Files:**
- Modify: `src/store/WorkbenchContext.tsx`
- Modify: `src/sync/applyMerge.ts`
- Test: `tests/deletion-transactions.test.ts`

- [ ] Change persisted deletion APIs to require `DeletionAuthorization`:

```ts
deletePILine(id, authorization)
deleteSeaShipment(id, authorization)
deleteSkuAlias(id, authorization)
clearAllData(authorization)
clearProducts(authorization)
clearInventory(authorization)
clearDemands(authorization)
clearAllPIs(authorization)
clearPI(authorization)
clearCurrentPILines(authorization)
clearAllSeaShipments(authorization)
removeExchangeRate(currency, authorization)
removePresetCurrency(currency, authorization)
```

- [ ] For each operation, read the records first, build one audit log, and execute business deletion plus `db.deletionLogs.add(log)` inside one Dexie transaction containing every affected table.
- [ ] After transaction success, call Electron `sync:addLocalDeletedKeys` with `<table>:<id>` keys. Never add tombstones before transaction success.
- [ ] `clearAllData` must preserve `deletionLogs`, sync settings, shared password config, and local sync state.
- [ ] Failed audit insertion must roll back business deletion. Test one single delete and one multi-table clear rollback.

### Task 5: Protect every persisted delete caller

**Files:**
- Modify: `src/components/ClearDataPanel.tsx`
- Delete: `src/lib/clearPassword.ts` if no references remain
- Modify: `src/components/PILinesTable.tsx`
- Modify: `src/components/SeaFreightCard.tsx`
- Modify: `src/components/SkuAliasPanel.tsx`
- Modify: `src/components/ExchangeRatePanel.tsx`
- Modify: `src/components/SystemCurrencyPanel.tsx`
- Modify: `src/components/DatabaseBackupPanel.tsx`

- [ ] Replace the hardcoded clear password and every `window.confirm` deletion with `requestDeletion`.
- [ ] Require guarded confirmation before `replace` backup import because it removes existing records; merge import remains unguarded because it does not delete.
- [ ] Preserve each component's current success/error handling and visual layout outside the confirmation flow.
- [ ] Search for `window.confirm`, `.delete(`, `.clear(`, and deletion callbacks after changes. Classify every remaining occurrence as internal replacement during import/update or route it through the guard.

### Task 6: Protect unsaved draft-row deletion

**Files:**
- Modify: `src/components/AddProductForm.tsx`
- Modify: `src/components/AddDemandForm.tsx`
- Modify: `src/components/AddPIForm.tsx`

- [ ] Route every “删除行” action through the same global guard with operation `draft`.
- [ ] Write an audit log before removing the draft row; if log insertion fails, keep the row.
- [ ] Use a synthetic record ID from the existing draft key and a sanitized snapshot of draft fields.
- [ ] Do not require protection when the whole unsaved modal is canceled without pressing a delete action.

### Task 7: Synchronize logs without propagating deletion

**Files:**
- Modify: `src/sync/types.ts`
- Modify: `src/sync/snapshot.ts`
- Modify: `src/sync/mergePlan.ts`
- Modify: `src/sync/applyMerge.ts`
- Test: `tests/sync-deletion-log.test.ts`

- [ ] Include local deletion logs in every published snapshot.
- [ ] Plan incoming logs separately by unique log ID; add missing logs and ignore existing IDs.
- [ ] Never convert an incoming deletion log into a tombstone or business delete.
- [ ] Tombstones remain local Electron state and are used only to suppress incoming record restoration on that device.
- [ ] Test that an incoming log appears in audit history while the corresponding local business record remains present.

### Task 8: Add read-only audit log UI and password change UI

**Files:**
- Create: `src/components/DeletionLogPanel.tsx`
- Modify: `src/components/SyncSettingsPanel.tsx`
- Modify: `src/components/SystemSettingsModal.tsx`

- [ ] Log panel supports read-only search/filter by operator, entity type, date, and reason; provide no delete, clear, or edit control.
- [ ] Password change requires old password, new password twice, minimum eight characters, and current shared-config revision.
- [ ] On config revision mismatch, reload shared config and require the user to restart password change.
- [ ] Add a password-protected “clear local deleted-ID suppression list” action and create an audit log for it.

### Task 9: Verification and regression audit

- [ ] Run all focused tests; expect zero failures.
- [ ] Run targeted eslint on all new/modified deletion and sync files; expect zero errors.
- [ ] Run `npm run build`; expect TypeScript and Vite success.
- [ ] Browser-test wrong password, empty reason, cancel, single delete, batch clear, draft-row delete, replace import, immutable log viewer, and password change conflict.
- [ ] With two temporary devices, verify a deletion log syncs but the business record does not delete remotely and a local tombstone prevents restoration.
- [ ] Run a final source scan for user-visible deletion buttons and direct Dexie delete/clear calls; document every remaining internal call.
- [ ] Build a desktop installer and verify existing data migrates to Dexie version 6 without loss.

Commits are skipped because this repository has no configured Git identity and the user approved proceeding without commits.
