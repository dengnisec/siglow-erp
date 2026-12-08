# WMS 1.0 Pilot Issue Tracker

## Baseline (frozen)

| Field | Value |
|-------|-------|
| Product | SIGLOW WMS |
| Version | **1.0.0-rc.1** |
| Release branch (frozen) | `release/wms-1.0-readiness` |
| Release readiness tip | `f29909a68933a3b5a980192228d37eb2b6d1480d` |
| Stage 21.1 | **Not started** |
| New business modules | **Forbidden** unless approved Pilot Issue → `feature/2.0-roadmap` |

## Operating rules

1. `release/wms-1.0-readiness` stays frozen; **real bugs only**.
2. Bug fixes → `release/1.0.x` (from frozen RC tip).
3. New features → `feature/2.0-roadmap` (does not affect 1.0 mainline).
4. No ERP / Carrier / Packing / Purchase / Sales / Finance modules in Pilot.
5. Every change starts as a **Pilot Issue** below; develop only after explicit confirmation.
6. Migrations append-only; never rewrite history.
7. Stock writes only via **InventoryService**.
8. Release Readiness docs are the 1.0 baseline; do not rewrite historical Stage docs.

## Issue template

Copy into a new row / section:

```text
ID: PILOT-YYYYMMDD-NNN
Date:
Warehouse / site:
Reporter:
Category: Bug | Performance | UX | Data | Install | Security | Enhancement | Other
Severity: Blocker | High | Medium | Low
1.0 impact: Affects RC | Workaround exists | Enhancement only
Repro steps:
Expected:
Actual:
Evidence (screenshot / log / DB counts):
Workaround:
Proposed branch: release/1.0.x | feature/2.0-roadmap | none
Status: Open | Confirmed | In progress | Fixed | Deferred | Won't fix
Resolution / Commit:
```

## Open issues

| ID | Date | Site | Category | Severity | Summary | Status | Branch |
|----|------|------|----------|----------|---------|--------|--------|
| — | — | — | — | — | *(none yet — record real warehouse feedback here)* | — | — |

## Confirmed for development

*(Move issues here only after user confirmation.)*

| ID | Summary | Target branch | Confirmed by | Date |
|----|---------|---------------|--------------|------|
| — | — | — | — | — |

## Fixed in 1.0.x

| ID | Summary | Fix commit | Verified on site |
|----|---------|------------|------------------|
| — | — | — | — |

## Deferred to 2.0 roadmap

| ID | Summary | Notes |
|----|---------|-------|
| — | — | — |

## Performance observations (from readiness baseline)

| Area | Known result | Action in Pilot |
|------|--------------|-----------------|
| Operations Dashboard p95 | ~3.7s @ FULL seed | Record site scale; no silent “optimization” claims |
| Replenishment Suggestion p95 | ~2.6s @ FULL seed | Same |
| Reports Preview p95 | ~1.375s @ FULL seed | Same |

## Installer reference (1.0.0-rc.1)

See `docs/release-1.0-installer-hashes.json` and `docs/WMS_1_0_PILOT_DELIVERY.md` after package verification.
