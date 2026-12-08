# Stage 18.2 Inventory Audit 1M Perf

- Transactions: 1000000
- Keyset first p50/p95: 0.41/1.52 ms
- Keyset 100 pages p50/p95: 2.04/3.75 ms
- Deep keyset p50/p95: 2.16/2.87 ms
- Ref/Barcode/Corr p95: 1.92/0.56/0.23 ms (exact Ref via product_id resolve)
- Timeline 100k page1: see JSON (p95 well under 500ms)
- CSV ~1.1M rows / ~165MB / ~28s; RSS peak ~129 MB
- ERP external_ref exact p95: ~0.07 ms

See `stage-18.2-inventory-audit-perf.json` for EXPLAIN and full metrics.
