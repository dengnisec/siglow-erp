# Jianguoyun Sync Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add serverless bidirectional publish, update detection, backup, merge, and manual conflict resolution through a shared Jianguoyun desktop folder.

**Architecture:** Electron owns filesystem access, local device settings, shared workspace configuration, atomic device-file writes, and directory watching. Pure TypeScript modules build snapshots and compute merge plans; the renderer applies approved plans to Dexie in one transaction. A dedicated React context exposes sync state to settings, banner, and conflict UI without expanding `WorkbenchContext.tsx` further.

**Tech Stack:** Electron IPC, Node `fs`/`crypto`, React 19, TypeScript 6, Dexie 4, Node 22 test runner

---

## File map

- Create `electron/syncPassword.cjs`: scrypt hashing and timing-safe verification.
- Create `electron/syncFileService.cjs`: local settings/state, shared config, atomic publish, scan, watcher, automatic backup.
- Modify `electron/main.cjs`: register sync IPC and watcher lifecycle.
- Modify `electron/preload.cjs`: expose a narrow sync API and update event subscription.
- Modify `src/vite-env.d.ts`: type the exposed IPC API.
- Create `src/sync/types.ts`: shared JSON and merge-plan types.
- Create `src/sync/stableHash.ts`: deterministic JSON normalization and SHA-256 hashing.
- Create `src/sync/mergePlan.ts`: pure per-record change/conflict classification.
- Create `src/sync/snapshot.ts`: convert database backup data to/from device snapshots.
- Create `src/sync/applyMerge.ts`: automatic backup and transactional Dexie merge.
- Create `src/context/SyncContext.tsx`: renderer sync state and commands.
- Create `src/components/SyncSettingsPanel.tsx`: folder/device/workspace/publish controls.
- Create `src/components/SyncUpdateBanner.tsx`: pending-update banner.
- Create `src/components/SyncConflictModal.tsx`: summary and per-conflict decisions.
- Modify `src/components/SystemSettingsModal.tsx`: add sync settings section.
- Modify `src/App.tsx`: mount `SyncProvider` and update UI.
- Modify `package.json`: add focused Node test command.
- Create tests under `tests/sync-*.test.ts` and `tests/sync-*.test.cjs`.

### Task 1: Establish focused test infrastructure

**Files:**
- Modify: `package.json`
- Create: `tests/sync-password.test.cjs`
- Create: `tests/sync-merge-plan.test.ts`

- [ ] Add this script without changing existing scripts:

```json
"test:sync": "node --experimental-strip-types --test tests/sync-*.test.ts tests/sync-*.test.cjs"
```

- [ ] Write failing password tests requiring `hashPassword`, `verifyPassword`, and rejection of an incorrect password.
- [ ] Write failing merge tests for first-contact add, identical record, remote-only update, local-only update, true conflict, and local tombstone ignore.
- [ ] Run `npm run test:sync` and confirm failure because the modules do not exist.

### Task 2: Implement shared password primitives

**Files:**
- Create: `electron/syncPassword.cjs`
- Test: `tests/sync-password.test.cjs`

- [ ] Implement and export:

```js
async function hashPassword(password, options = {})
async function verifyPassword(password, stored)
```

`hashPassword` must generate a 16-byte random salt and use `crypto.scrypt` with explicit `N`, `r`, `p`, and `keyLength` parameters. Return only base64 salt/hash and numeric parameters. `verifyPassword` must derive the candidate and use `crypto.timingSafeEqual`.

- [ ] Reject empty passwords and malformed stored hashes with typed errors.
- [ ] Run `node --test tests/sync-password.test.cjs`; expect all tests to pass.

### Task 3: Define sync formats and stable hashing

**Files:**
- Create: `src/sync/types.ts`
- Create: `src/sync/stableHash.ts`
- Create: `tests/sync-stable-hash.test.ts`

- [ ] Define exact public types:

```ts
export type SyncTableName =
  | 'products' | 'inventory' | 'demands' | 'piHeaders' | 'piLines'
  | 'seaShipments' | 'seaShipmentLines' | 'mappings' | 'skuAliases'
  | 'templates' | 'exchangeSettings' | 'currencySettings'

export interface SyncRecord { id: string; value: unknown; hash: string }
export interface SyncSnapshot {
  format: 'pi-workbench-flow-sync'
  version: 1
  workspaceId: string
  deviceId: string
  author: string
  revision: number
  createdAt: string
  tables: Record<SyncTableName, SyncRecord[]>
  deletionLogs: unknown[]
}

export interface SyncConflict {
  table: SyncTableName
  id: string
  localValue: unknown
  remoteValue: unknown
  localHash: string
  remoteHash: string
}
```

- [ ] Implement deterministic recursive key sorting and SHA-256 hashing with Web Crypto so objects with different property order hash identically.
- [ ] Exclude transient Blob URLs from hash input; keep persisted data URLs because they are business data.
- [ ] Run the hash tests and the full `npm run test:sync` suite.

### Task 4: Implement the pure merge planner

**Files:**
- Create: `src/sync/mergePlan.ts`
- Test: `tests/sync-merge-plan.test.ts`

- [ ] Implement:

```ts
export interface SourceBaseline { revision: number; hashes: Record<string, string> }
export interface MergePlan {
  additions: SyncRecordRef[]
  remoteUpdates: SyncRecordRef[]
  conflicts: SyncConflict[]
  ignored: SyncRecordRef[]
  nextBaseline: SourceBaseline
}

export function buildMergePlan(input: {
  remote: SyncSnapshot
  localTables: Record<SyncTableName, SyncRecord[]>
  previousBaseline?: SourceBaseline
  localDeletedKeys: ReadonlySet<string>
}): MergePlan
```

- [ ] Use keys formatted as `<table>:<record-id>`.
- [ ] Never infer deletion from a missing remote record.
- [ ] Implement the six-case decision matrix from the approved spec exactly.
- [ ] Always advance `nextBaseline` to the received remote hashes so a user choice does not prompt repeatedly.
- [ ] Run the focused merge tests; expect all cases to pass.

### Task 5: Add Electron file service and local state

**Files:**
- Create: `electron/syncFileService.cjs`
- Create: `tests/sync-file-service.test.cjs`

- [ ] Define local settings stored at `<userData>/sync/settings.json`:

```js
{ folderPath, deviceId, author, scanIntervalSeconds }
```

- [ ] Define local state stored at `<userData>/sync/state.json`:

```js
{ ownRevision, processedRevisions, baselines, localDeletedKeys, lastMergedAt }
```

- [ ] Define shared config `pi-sync-config.json` with format/version, workspace ID, password hash record, config revision, and updated time.
- [ ] Implement atomic JSON write as `target.tmp-<pid>-<random>` followed by rename in the same directory.
- [ ] Implement device publish to `devices/<deviceId>.pi-sync.json`; reject snapshots with the wrong workspace/device ID or non-increasing own revision.
- [ ] Implement scan that validates JSON, ignores own device ID, rejects wrong workspace/version, and returns only revisions newer than `processedRevisions`.
- [ ] Implement `fs.watch` plus interval polling; debounce duplicate events and emit only after a complete successful parse.
- [ ] Implement automatic backup write under `<userData>/sync/backups/`.
- [ ] Test atomic replacement, malformed JSON rejection, own-file ignore, new-revision detection, revision rollback rejection, and wrong-workspace rejection using temporary directories.

### Task 6: Register the Electron bridge

**Files:**
- Modify: `electron/main.cjs`
- Modify: `electron/preload.cjs`
- Modify: `src/vite-env.d.ts`

- [ ] Register IPC methods:

```text
sync:getSettings
sync:chooseFolder
sync:saveSettings
sync:createWorkspace
sync:joinWorkspace
sync:verifyPassword
sync:changePassword
sync:publish
sync:scan
sync:readSnapshot
sync:writeBackup
sync:getState
sync:updateState
```

- [ ] Emit `sync:updateAvailable` from the watcher and expose an unsubscribe callback in preload.
- [ ] Validate every renderer argument in the main process; never accept an arbitrary output path outside the configured sync folder or userData backup folder.
- [ ] Stop watcher/timer on app shutdown and restart it after folder/settings changes.
- [ ] Run Electron module tests and `npm run build`.

### Task 7: Build snapshots and apply approved merge plans

**Files:**
- Create: `src/sync/snapshot.ts`
- Create: `src/sync/applyMerge.ts`
- Modify: `src/lib/databaseBackup.ts`
- Test: `tests/sync-snapshot.test.ts`
- Test: `tests/sync-apply-merge.test.ts`

- [ ] Convert existing backup tables into normalized `SyncRecord[]`; represent singleton currency/exchange settings with ID `default`.
- [ ] Validate every incoming record before it reaches Dexie by reusing existing backup validation and table-specific required IDs.
- [ ] Before merge, call `collectDatabaseBackup`, serialize it, and require `sync:writeBackup` success.
- [ ] Apply additions, remote updates, and user-approved conflicts inside one Dexie transaction covering all affected business tables.
- [ ] Do not delete any local business record when a remote record is absent.
- [ ] Persist the new source baseline only after the transaction succeeds.
- [ ] Test rollback by forcing one invalid table write and asserting no earlier table update remains.

### Task 8: Add renderer sync state and settings UI

**Files:**
- Create: `src/context/SyncContext.tsx`
- Create: `src/components/SyncSettingsPanel.tsx`
- Modify: `src/components/SystemSettingsModal.tsx`
- Modify: `src/App.tsx`

- [ ] `SyncProvider` loads settings/state, subscribes to `sync:updateAvailable`, exposes connection status, pending snapshots, publish, scan, create/join workspace, and merge commands.
- [ ] Settings UI must support folder selection, author name, interval selection, create workspace, join workspace, immediate check, and publish.
- [ ] Do not allow publish until folder, author, workspace, and password verification are complete.
- [ ] Display offline/folder-missing/malformed-file errors without blocking normal app use.
- [ ] Mount the provider inside `WorkbenchProvider` so snapshot/merge commands can access current database operations.

### Task 9: Add update banner and conflict decisions

**Files:**
- Create: `src/components/SyncUpdateBanner.tsx`
- Create: `src/components/SyncConflictModal.tsx`
- Modify: `src/pages/PIWorkbench.tsx`

- [ ] Banner shows author, device, publish time, and pending version, with “查看并合并” and dismiss-for-session actions.
- [ ] Conflict modal shows additions, remote updates, conflicts, ignored records, and deletion-log counts.
- [ ] Require a decision for every conflict before enabling merge.
- [ ] Preserve current UI styling and do not alter PI process navigation.
- [ ] After merge, refresh Workbench state and clear the pending banner only after baseline persistence succeeds.

### Task 10: End-to-end verification

- [ ] Run `npm run test:sync`; expect zero failures.
- [ ] Run `npx eslint` only on new/modified sync files; expect zero errors.
- [ ] Run `npm run build`; expect TypeScript and Vite success.
- [ ] Use two temporary device folders against one temporary shared folder to verify publish A → detect B, publish B → detect A, automatic add/update, manual conflict, malformed-file rejection, and offline recovery.
- [ ] In the desktop app, verify existing PI, demand, shipping, backup, and export screens still open and operate.
- [ ] Review the final source diff; every changed line must trace to sync core.

Commits are skipped because this repository has no configured Git identity and the user approved proceeding without commits.

