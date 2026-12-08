# Release 1.0.0-rc.1 — Known Limitations

This is a **Release Candidate**, not a final 1.0.0 GA.

## Performance (honest, not claimed fixed)

| Area | Observation | Notes |
|------|-------------|-------|
| Operations Dashboard p95 | ~3.7s on FULL ops seed | Aspirational target 500ms exceeded; recorded in Stage 20.7 |
| Replenishment Suggestion Page p95 | ~2.6s on FULL seed | Recorded in Stage 20.6 |
| Reports Preview p95 | ~1.375s on FULL reports seed | Target 500ms exceeded; Stage 21.0 |
| Perf harness process memory | High RSS after large seeds | Expected for 1M–2M row fixtures; not a production user workload |

## Data / modeling

| Topic | Limitation |
|-------|------------|
| Location role `reserve` / `bulk` | Still approximately mapped to `storage` in some capacity paths |
| Picking congestion KPI | `estimated` |
| Some KPIs (labor hours, DOS, cost) | `estimated` / `unknown` when source fields absent |
| Product category / brand / supplier | Columns absent → Unknown / filter N/A in reports |
| Inbound warehouse scope on some reports | Approximate when inbound tables lack warehouse_id |

## Scope exclusions (by design)

```text
ERP Shipment Writeback (Stage 19.8) — not on mainline
Packing expansion (Stage 19.9) — not on mainline
Carrier Integration (Stage 19.10) — not started
Finance / Purchase / Sales / CRM — out of product scope
Stage 21.1 — not started
```

## Staging leftovers (allowed)

- Folder CSV staging outbound (`026`) — ingest staging, not ERP writeback
- Mock integration writebacks (audit/integration outbox) — not 19.8 shipment adapters

## Packaging

- Artifact is **1.0.0-rc.1** only; do not treat as GA
- Dev database under project `data/` must not be shipped (electron-builder `files` whitelist excludes it)
- Source maps: Vite production build defaults apply; Electron main is esbuild-bundled without shipping TS sources

## Operational

- Large CSV/XLSX exports materialize in Main memory (never full rowsets to Renderer)
- Blind count / cost fields require elevated roles; operators see redaction
- Automated email / WhatsApp / external BI not included
