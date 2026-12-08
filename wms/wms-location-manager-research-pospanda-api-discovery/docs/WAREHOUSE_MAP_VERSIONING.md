# Warehouse Map Version History (Stage 17.2)

Every time a draft is published, the layout it replaces is preserved
forever as an immutable snapshot — publishing is additive, never
destructive.

## Data model

`warehouse_map_layout_versions` (migration
`018_warehouse_map_background_and_versions.ts`):

| Column | Meaning |
| --- | --- |
| `layout_id` | The layout row this snapshot was taken *from* (the one being archived). |
| `version_number` | Monotonically increasing per warehouse (`MAX(version_number) + 1`). |
| `status` | Always `ARCHIVED` for rows written by `publishDraft` today. |
| `snapshot_json` | The full `{ layout, blocks, bindings }` at the moment of publish. |
| `note`, `created_by` | Optional free-text metadata passed to `publishDraft(warehouseId, { note, createdBy })`. |
| `source_version_id` | Reserved for future chained-restore tracking; currently always `NULL`. |

Snapshots are written once, on publish, and are **never updated or
deleted** by any code path in this stage — `listVersions` and
`restoreVersion` are strictly read/derive operations.

## Listing history

`WarehouseMapVersionService.listVersions(warehouseId)` returns every
version across every layout row that has ever belonged to this warehouse,
newest first. The version history panel in the UI (visible from edit mode)
shows the version number, timestamp, and optional note, with a **Restore**
button per row.

## Restoring a version

`restoreVersion(versionId)`:

1. Loads the snapshot's `layout`/`blocks`/`bindings` JSON.
2. If a `DRAFT` already exists for the warehouse, it is deleted first —
   restoring **replaces the current draft**, it does not merge with it.
3. Inserts a brand-new `DRAFT` layout row from the snapshot data (new
   block ids are generated; bindings are only re-created for locations
   that still exist today — a location deleted since the snapshot was
   taken is silently skipped rather than causing a restore failure).
4. Returns the new draft as a normal `FloorMapLayout` — nothing is
   published automatically. You still review it in edit mode and click
   Publish yourself.

Because restoring only ever *creates a new draft*, the original archived
snapshot row is untouched — you can restore the same version repeatedly,
or restore an older version after a newer one, without losing anything.

## Relationship to publishing

```
DRAFT  --publish-->  PUBLISHED (new)
                         |
                         v (previous PUBLISHED, if any)
                     ARCHIVED  --snapshot_json--> warehouse_map_layout_versions row
```

At any moment, a warehouse has at most one `PUBLISHED` row and at most one
`DRAFT` row; every other layout row that ever existed for it is
`ARCHIVED` and has a corresponding version-history entry.

## Known limitations

- There is no UI to browse/diff two arbitrary historical versions against
  each other — only "restore this version into a new draft" and visually
  compare it once loaded.
- `source_version_id` is not populated yet, so a chain of "restored from
  version X, then republished" isn't queryable directly; the `created_at`
  ordering is the only lineage signal today.
