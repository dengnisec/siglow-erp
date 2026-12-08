# Stage 21.0 Reports Perf

Mode: **FULL**

Seed: `RPT-21.0-PERF-SEED-v1`

## Scale

```json
{
  "products": 100000,
  "locations": 100000,
  "relations": 1000000,
  "agingLayers": 2000000,
  "transactions": 1000000,
  "alerts": 1000000,
  "warehouses": 1
}
```

## Results

```json
{
  "balancePreview": {
    "p50": 1214.45,
    "p95": 1375.05,
    "p99": 1375.05,
    "samples": [
      1375.0486999999994,
      1262.582500000004,
      1216.2055999999866,
      1177.8779000000068,
      1198.9781999999977,
      1214.4510999999911,
      1177.8208000000013
    ]
  },
  "ledgerDeepKeyset": {
    "p50": 42.71,
    "p95": 47.7,
    "p99": 124.66,
    "pages": 40,
    "rendererMaxRowsPerPage": 50
  },
  "dailySummaryMs": 3546.79,
  "monthlySummaryMs": 3556.87,
  "csv100k": {
    "totalMs": 2005.77,
    "rowCount": 100000,
    "bytes": 3045099,
    "note": "explicit maxRows=100000"
  },
  "xlsx100k": {
    "totalMs": 5187.77,
    "rowCount": 100000,
    "bytes": 2375820,
    "ooxml": true
  },
  "pdf1k": {
    "totalMs": 510.62,
    "rowCount": 1,
    "bytes": 1024,
    "note": "HTML prepared for Chromium printToPDF; dialog skipped in script"
  },
  "memory": {
    "heapUsed": 1305994240,
    "rss": 1933705216,
    "heapUsedMb": 1245.49,
    "rssMb": 1844.13
  },
  "targetEvaluation": {
    "previewP95": "exceeded",
    "deepKeysetP95": "met",
    "dailySummary": "met",
    "monthlySummary": "met",
    "csv100k": "met",
    "xlsx100k": "met"
  }
}
```
