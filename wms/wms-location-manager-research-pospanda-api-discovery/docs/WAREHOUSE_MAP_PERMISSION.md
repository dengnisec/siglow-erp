# Warehouse Map Edit Permission (Stage 17.2)

Browsing the warehouse floor overview never requires authentication.
Editing it (entering edit mode, saving a draft, publishing, restoring a
version, importing/deleting a background) requires a single shared admin
PIN — there is still no per-user account model in this app, so this is a
lightweight "editing is intentional, not accidental" gate rather than a
real authorization system.

## Where the PIN lives

`WarehouseMapPinService` (`src/services/warehouseFloorMap/
WarehouseMapPinService.ts`) stores a single PIN hash under the
`app_settings` key `warehouse_map_admin_pin_hash`:

- The PIN itself is **never** persisted, logged, or returned to the
  renderer in plaintext. Only a salted `scrypt` hash
  (`<saltHex>:<hashHex>`) is stored.
- `setPin(pin)` validates the format (4–8 digits, `PIN_PATTERN`), generates
  a random 16-byte salt, and hashes with `scryptSync`.
- `verifyPin(pin)` re-derives the hash with the stored salt and compares it
  with `timingSafeEqual` (constant-time, avoids timing side-channels).

If no PIN has ever been set, `isPinConfigured()` returns `false` and the UI
shows a **setup** dialog instead of a **verify** dialog the first time
someone clicks "Edit".

## Rate limiting

Failed PIN attempts are tracked in `app_settings`
(`warehouse_map_admin_pin_fail_count`, `..._fail_window_started_at`):

- Up to 5 failures within a rolling 15-minute window.
- On the 6th failure inside the window, `verifyPin`/`startSession` throw a
  validation error and the UI surfaces it as a normal error message — there
  is no separate "account locked" state to manage.
- A successful verification resets the failure counter immediately.

## Edit sessions

A successful PIN check returns a short-lived **edit session token**
(`randomUUID()`), not the PIN itself:

- Sessions live in an in-memory `Map` inside the main process
  (`WarehouseMapPinService`'s module-scoped `editSessions`), never in the
  database — a main-process restart always requires re-entering the PIN.
- Sessions expire 30 minutes after creation (`SESSION_TIMEOUT_MS`).
  `verifySession(token)` lazily evicts expired entries.
- Every mutating Stage 17.2 IPC handler (`import-background`,
  `delete-background`, `update-background-transform`, `save-draft`,
  `publish-draft`, `delete-draft`, `restore-version`) calls
  `requireSession(token)` before doing anything — a missing or expired
  token fails the call with a validation error, regardless of what the
  renderer sends.
- The renderer ends a session explicitly when the user cancels edit mode
  (`floorMapEndEditSession`), but sessions also self-expire, so a crashed
  or closed renderer can't leave editing "unlocked" indefinitely.

## What is and isn't gated

| Action | Requires PIN / session? |
| --- | --- |
| Browse published layout, search, rack/location detail | No |
| Export PNG (published or draft) | No |
| Enter edit mode / view the draft | Yes (PIN verify → session) |
| Move/rotate/lock a block, edit metadata (local UI state only) | No (session already established to enter edit mode) |
| Save draft, publish, restore a version, background import/delete/transform | Yes (session token sent with every call) |

## Known limitations

- One PIN for the whole app — there is no concept of "who" edited a draft
  beyond the optional free-text `createdBy` passed to `publishDraft`.
- Losing the PIN currently requires a direct database fix (delete the
  `warehouse_map_admin_pin_hash` row from `app_settings`); there is no
  in-app "forgot PIN" recovery flow.
