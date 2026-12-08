# Release 1.0.0-rc.1 — Acceptance Checklist

## Git / scope

- [ ] Branch `release/wms-1.0-readiness` from `2f423ce…`
- [ ] No Stage 21.1 work
- [ ] No ERP writeback / Carrier / Packing expansion merge
- [ ] Workspace clean

## Gates

- [ ] `npm test` PASS
- [ ] `npm run typecheck` PASS
- [ ] `npm run lint` PASS
- [ ] `npm run migrate:check` PASS
- [ ] `npm run build` PASS
- [ ] Electron rebuild / installer build PASS

## Migrations

- [ ] Empty DB → latest
- [ ] Stage 19.7 (through 033) → latest
- [ ] Demo/data DB → latest
- [ ] foreign_keys=ON, migrations once, stock unchanged on upgrade-only path

## Stock ledger (read-only)

- [ ] Consistency report generated
- [ ] No auto-fix applied

## Business loops

- [ ] Inbound / putaway path smoke
- [ ] Transfer / replenishment conservation smoke
- [ ] Outbound allocate → pick/ship confirm smoke
- [ ] Cycle count / adjustment smoke
- [ ] Aging / ABC / heatmap / ops / reports export smoke

## Idempotency / concurrency

- [ ] Replay suites recorded (100× where scripted)
- [ ] Concurrency assertions: no negative stock / duplicate deductions (via tests + harness)

## Security / i18n

- [ ] Security findings reviewed
- [ ] i18n scan reviewed; clear nav omissions fixed

## Desktop

- [ ] `npm run rebuild:electron`
- [ ] `npm run dev:desktop` start / navigate / restart keeps data

## Installer

- [ ] RC artifact `SIGLOW-WMS-1.0.0-rc.1-win-x64.exe` (or equivalent)
- [ ] Hash recorded
- [ ] Install / launch / uninstall notes recorded

## Backup / restore

- [ ] Backup → restore-to-new-path → migrate → reconcile

## Docs present

- [ ] `RELEASE_1_0_READINESS.md`
- [ ] `RELEASE_1_0_KNOWN_LIMITATIONS.md`
- [ ] `RELEASE_1_0_INSTALLATION.md`
- [ ] `RELEASE_1_0_BACKUP_RESTORE.md`
- [ ] `RELEASE_1_0_ACCEPTANCE_CHECKLIST.md`
- [ ] `RELEASE_1_0_MIGRATION_MATRIX.md`
- [ ] `RELEASE_1_0_GIT_LINEAGE.md`
