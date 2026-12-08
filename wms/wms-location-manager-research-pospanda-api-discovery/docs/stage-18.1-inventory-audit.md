# Stage 18.1 — Inventory Audit Core completion notes

## Baseline
- Start commit: `630dc23b5f493eaca2a9f669b9a6ac76d7133030`
- Branch: `feature/inventory-audit-18.1`

## Write-path matrix (summary)

| Action | InventoryService | Ledger | Notes |
|--------|------------------|--------|-------|
| Inbound complete | Yes | inbound + inbound_order | correlation per order |
| Outbound complete | Yes | outbound + outbound_order | correlation per order |
| Transfer complete | Yes | transfer_out/in + transfer_order | shared correlation |
| Stocktake detailed complete | Yes | stocktake_adjustment | quick count does **not** write |
| Inventory import commit | Yes (fixed) | initial_import | was raw SQL gap |
| Layout clear associations | Yes | manual_adjustment / layout_clear | |
| Quick count / mobile sync | No | No | by design until detailed ST |
| Product delete | No | No | known limitation |
| Return / correction UI | N/A | model ready | no full reverse UI |

## Migration
`023_inventory_audit_traceability` — append-only columns + sequences + indexes.

## Perf (100k)
See `docs/stage-18.1-inventory-audit-perf.json`.
