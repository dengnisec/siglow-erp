# SIGLOW WMS Release Readiness 1.0 (1.0.0-rc.1)

## Identity

| Field | Value |
|-------|-------|
| Project path | `D:\CursorProjects\wms-location-manager` |
| Release branch | `release/wms-1.0-readiness` |
| Start Commit (Stage 21.0 final) | `2f423cec078600e0700b92910e2e2ddb879fc87e` |
| Version | **1.0.0-rc.1** (not GA 1.0.0) |
| Stage 21.1 | **Not started** |
| New business features in this release prep | **None** |

## Scope of this workstream

Full-project release readiness: git lineage, migrations, stock consistency, closed loops, idempotency, security, i18n, desktop, installer RC, backup/restore, performance notes, documentation.

**Not in scope:** ERP writeback, Carrier, Packing expansion, finance, purchase, sales, CRM, Stage 21.1, large unrelated refactors.

## Artifact index

| Doc / artifact | Path |
|----------------|------|
| Git lineage | `docs/RELEASE_1_0_GIT_LINEAGE.md` |
| Migration matrix | `docs/RELEASE_1_0_MIGRATION_MATRIX.md` |
| Migration JSON | `docs/release-1.0-migration-results.json` |
| Stock ledger | `docs/release-1.0-stock-ledger.json` |
| Idempotency | `docs/release-1.0-idempotency.json` |
| Acceptance summary | `docs/release-1.0-acceptance-summary.json` |
| Backup/restore | `docs/release-1.0-backup-restore.json` + `RELEASE_1_0_BACKUP_RESTORE.md` |
| Security | `docs/RELEASE_1_0_SECURITY_FINDINGS.md` |
| i18n scan | `docs/release-1.0-i18n-scan.json` |
| Known limitations | `docs/RELEASE_1_0_KNOWN_LIMITATIONS.md` |
| Installation | `docs/RELEASE_1_0_INSTALLATION.md` |
| Checklist | `docs/RELEASE_1_0_ACCEPTANCE_CHECKLIST.md` |

## Harness commands

```text
npm run release:acceptance
npm run release:backup -- --backup <db> --outDir <dir>
npm run release:backup -- --restore <backupDir> --target <db>
npm run release:security-scan
npm run release:i18n-scan
npm run dist:rc
```

## Deferred domains audit

| Domain | On release branch? |
|--------|-------------------|
| ERP Shipment Writeback (19.8) | ABSENT (side branch only) |
| Packing expansion (19.9) | ABSENT (side branch only) |
| Carrier (19.10) | ABSENT |

## Performance regression (recorded, not re-optimized)

| Entry | Known result |
|-------|--------------|
| Ops Dashboard FULL p95 | ~3.7s (exceeded aspirational) |
| Replen Suggestion FULL p95 | ~2.6s |
| Reports Preview FULL p95 | ~1.375s |
| Ledger keyset | Met Stage 21.0 target |

No performance claims of “fixed” unless a low-risk index change is explicitly listed in the completion report.

## Gates (final)

| Check | Result |
|-------|--------|
| Tests | 97 files / 935 cases PASS |
| typecheck | PASS |
| lint | PASS |
| migrate:check | PASS |
| Vite + Electron build | PASS |
| Installer (NSIS + portable) | PASS — see `docs/release-1.0-installer-hashes.json` |
| Desktop unpacked smoke | PASS — started; DB migrated to 043 |
| Backup → restore | PASS |
| Acceptance harness | PASS |

## Installer

```text
release/SIGLOW-WMS-1.0.0-rc.1-win-x64.exe
SHA256 76DC1B9017AFD40C198AFC757B1EAE967880874A9E5F9C703813B90D00DBBC52

release/SIGLOW-WMS-1.0.0-rc.1-portable-x64.exe
SHA256 B231CC138AB585DD6D1E42CA8ED79BCD33003914FFABB928BAF38AF32BEDAD3E
```

(`release/` is gitignored; artifacts remain on the build machine.)

## Fixes in this readiness pass

- Ops Dashboard CSV: UTF-8 BOM + `escapeCsvField` (formula-injection guard)
- App / mobile recommended version aligned to `1.0.0-rc.1`
- Release acceptance / backup / security / i18n harness scripts

## Stop condition

**Stop and wait for Release Readiness acceptance.** Do not start Stage 21.1.
