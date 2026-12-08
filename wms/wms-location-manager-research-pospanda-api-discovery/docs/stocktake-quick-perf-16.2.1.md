# Stage 16.2.1 Quick Count Performance Report

Generated from `npm run test:perf:stocktake-quick`.

Companion machine-readable results: [`stocktake-quick-perf-16.2.1.json`](./stocktake-quick-perf-16.2.1.json)

## 1. Machine

| Item | Value |
|------|-------|
| OS | win32 x64 |
| Node | v22.22.0 |
| CPU | Intel Core i5-14600KF (20 logical) |
| RAM | 31.84 GB |

## 2. SQLite

- `journal_mode = WAL`
- `foreign_keys = ON`
- `busy_timeout = 5000ms`
- Production `openDatabase` + full migrations through **021**

## 3. Data generation

- Fixed seed: `20260719` (mulberry32)
- 20,000 products / 40 locations / 100,000 quick entries
- Multi-location, multi-batch, empty batch, mixed revisions
- Voided entries: 3,550 (filler only)
- Heavy barcode product index 2500: +20,000 unit entries

## 4–5. Distribution

| Bucket | Count |
|--------|------:|
| Unscanned (stock, never scanned) | 2,000 |
| Match target range | 4,000 |
| Surplus target range | 2,000 |
| Shortage target range | 2,000 |
| Filler scanned | 8,000 |
| Unexpected (no stock, scanned) | 1,000 |
| No stock / unscanned | 1,000 |
| Snapshot products | 18,000 |
| Overview products | 19,000 |

## 6–8. Scan

| Metric | Value |
|--------|------:|
| p50 | 0.13 ms |
| p95 | 0.21 ms |
| p99 | 1.41 ms |
| 1,000 continuous total | 199 ms |
| 1,000 avg | 0.20 ms |
| Same barcode ×10,000 total | 25,627 ms |
| Same barcode ×10,000 avg | 2.56 ms |
| Final accumulated (heavy) | 30,045 |
| Heavy entry count | 30,001 |

> Same-barcode 10k is slower because each `scan()` recalculates `SUM` over a growing active entry set (~20k→30k rows) for that product.

## 9–10. Entries pagination (after timed scans ≈111k rows)

| Case | Service ms | Rows | Total |
|------|----------:|-----:|------:|
| First | 15.7 | 100 | 111001 |
| Middle | 101.6 | 100 | 111001 |
| Last | 176.3 | 1 | 111001 |
| Barcode | 8.9 | 100 | 30001 |
| Reference | 5.8 | 100 | 30001 |
| Time range | 36.2 | 100 | 39284 |
| Active | 91.3 | 100 | 107451 |
| Voided | 13.7 | 100 | 3550 |
| Combo | 105.2 | 15 | 15 |

Split (first page): count **9.7 ms**, rows **1.1 ms**. Renderer page size ≤ **100**.

## 11. Summary filters (~400 ms includes full product rebuild)

| Filter | Filtered | First page ms | Mid page ms |
|--------|--------:|-------------:|------------:|
| all | 19000 | 430 | 400 |
| scanned | 17000 | 409 | 399 |
| unscanned | 2000 | 433 | 402 |
| match | 4032 | 396 | 383 |
| surplus | 9713 | 395 | 395 |
| shortage | 2255 | 390 | 437 |
| unexpected | 1000 | 394 | 402 |
| changed_during_count | 0 | 402 | 416 |
| needs_review | 14968 | 398 | 397 |

## 12. Start / token

| Phase | ms |
|-------|---:|
| Inventory read | 34 |
| Product group | 6 |
| Sort + SHA-256 | 28 |
| Full `quick.start()` txn | 254 |
| Snapshot products | 18000 |

## 13–14. Review token (0 / 100 / 2000 cumulative → 0 / 100 / 2100)

| Case | Live read | Token recompute | enterReview+overview | Changed |
|------|----------:|----------------:|---------------------:|--------:|
| 0 | 55 | 92 | 838 | 0 |
| +100 | 49 | 95 | 835 | 100 |
| +2000 | 54 | 88 | 817 | 2100 |

## 15. EXPLAIN QUERY PLAN

- Entries page: `ix_stocktake_quick_entries_scanned` (+ temp B-tree for last ORDER BY term)
- Active SUM GROUP BY: `ix_stocktake_quick_entries_order_product_active`
- Product SUM: same partial index
- Snapshot: `ix_stocktake_quick_snapshot_order`
- Inventory by location: `ix_product_locations_location_product`
- No full-table scans on hot paths

## 16. Indexes (Migration **021**)

> Spec asked for `011_stocktake_quick_performance_indexes`, but **011** is already `011_mobile_quick_count`. Append-only id used: **`021_stocktake_quick_performance_indexes`**.

- `ix_stocktake_quick_entries_order_barcode`
- `ix_stocktake_quick_entries_order_barcode_scanned`
- `ix_stocktake_quick_entries_order_product_active` (partial, `voided_at IS NULL`)
- `ix_stocktake_quick_entries_order_void_scanned`
- `ix_product_locations_location_product`

## 17. Memory (Main process harness)

| Point | heapUsed MB | rss MB |
|-------|------------:|-------:|
| before | 10.5 | 84.6 |
| after start | 84.4 | 221.5 |
| after 100k entries | 103.7 | 219.1 |
| after summary | 73.4 | 255.0 |
| after enter-review | 274.4 | 431.7 |
| after GC | 270.0 | 432.7 |

Renderer never holds 100k rows (page ≤100). Summary rebuild is Main-only.

## 18. Correctness assertions

Passed: entry count, voided exclusion, same-barcode accumulate, unscanned=2000, unexpected=1000, match/surplus/shortage/needs_review, token stability, ABA, move, batch change, changed counts 0/100/2100.

## 19. Rollback

| Case | Result |
|------|--------|
| start mid-fail | no partial snapshot; status `draft` |
| scan fail | entry count unchanged |
| enter-review fail | status stays `draft` |
| createDetailedReview fail | no orphan detailed order |

## 20. Summary cache?

**Not required for v1.** Full rebuild ~400 ms for 20k products is acceptable; revisit if first page ≫ 2s.

## 21. Regression

- Full vitest: **569** tests passed
- typecheck / lint / migrate:check / build: OK

## 22. Known limits

- Deep `OFFSET` middle/last pages slower than first (SQLite OFFSET cost)
- Same-barcode accumulate cost grows with that product’s active entry count
- `listSummaryPage` rebuilds all product rows in Main then filters (returns ≤100)
- Timed 10k/1k scans append beyond the seeded 100k (pagination totals reflect that)
