# Inventory Write Guard Report (Stage 18.2)

**Commit base:** `a1f3848`  
**Branch:** `feature/inventory-audit-18.2`

## Verdict

Production quantity mutations for inbound / outbound / transfer / stocktake / import / layout-clear go through `InventoryService` (**ok**).

**Fixed in Stage 18.2:** hard product delete that silently removed `product_locations` without ledger → replaced by **archive** (no physical delete when stock or history exists).

## Production paths (ok)

| Path | Via InventoryService |
|------|----------------------|
| Inbound complete | yes |
| Outbound complete | yes |
| Transfer complete | yes |
| Stocktake detailed complete | yes |
| Inventory import commit | yes |
| Layout clear associations | yes |
| Correction / Reverse (18.2) | yes |

## Intentional non-writers

| Path | Note |
|------|------|
| Quick count complete | Does not mutate stock |
| Mobile sync | Does not mutate stock until detailed stocktake |

## Allowed exceptions

- Migrations (schema only)
- Test fixtures / concurrency race setup
- Seed / perf scripts

## Schema notes

- `products.is_active`, `archived_at` (013); `archived_by`, `archive_reason` (024)
- `product_locations` CASCADE to products/locations remains as schema safety net; Service layer blocks unsafe deletes
