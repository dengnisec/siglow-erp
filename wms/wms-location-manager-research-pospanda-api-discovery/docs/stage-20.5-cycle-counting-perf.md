# Stage 20.5 Cycle Counting Performance Report

Generated: 2026-08-01T07:43:03.180Z

## Machine

- platform: win32 10.0.26200 x64
- CPUs: 20 × Intel(R) Core(TM) i5-14600KF
- RAM: 31.84 GB
- Node: v22.22.0

## SQLite

- path: `C:\Users\ADMINI~1\AppData\Local\Temp\wms-cc-20.5-perf-R4coex\cycle-counting-20.5.sqlite`
- journal_mode / synchronous / foreign_keys: see JSON

## Data scale (actual)

```json
{
  "products": 100000,
  "locations": 100000,
  "relations": 1000000,
  "histItems": 100000,
  "activeTasks": 10000
}
```

## Results

```json
{
  "dashboard": {
    "p50": 6.63,
    "p95": 8.06,
    "p99": 8.06,
    "samples": [
      7.363199999999779,
      8.059699999999793,
      6.6446000000014465,
      6.518000000000029,
      6.629700000001321,
      6.395500000000538,
      6.182600000000093
    ],
    "totalMs": 47.94
  },
  "planPreview10k": {
    "totalMs": 815.65,
    "candidates": 10000,
    "locations": 10000
  },
  "planPublish10k": {
    "totalMs": 1265.15,
    "error": null,
    "planId": 2,
    "taskCount": 26,
    "itemCount": 10000
  },
  "taskDetail1k": {
    "p50": 3.56,
    "p95": 14.97,
    "p99": 14.97,
    "samples": [
      3.6860000000015134,
      3.6542000000008557,
      3.485399999999572,
      3.4091000000007625,
      3.497799999999188,
      14.96979999999894,
      3.5591000000003987
    ],
    "totalMs": 36.31,
    "itemCount": 1000
  },
  "countSubmit": {
    "p50": 3.5,
    "p95": 4.55,
    "p99": 4.74,
    "samples": [
      3.99,
      3.4,
      4.16,
      3.54,
      4.74,
      3.58,
      3.5,
      3.42,
      3.35,
      3.18,
      3.35,
      4.05,
      4.55,
      3.26,
      3.3,
      3.57,
      4.43,
      3.39,
      3.89,
      3.21
    ],
    "n": 20
  },
  "idempotentReplay100": {
    "totalMs": 335.2,
    "events": 1
  },
  "concurrent100Devices": {
    "totalMs": 446.5,
    "p50": 3.68,
    "p95": 5.91,
    "p99": 7.16,
    "conflicts": 0,
    "n": 100
  },
  "approval": {
    "p50": 0.52,
    "p95": 0.78,
    "p99": 0.78,
    "samples": [
      0.7834000000002561,
      0.524199999999837,
      0.47150000000146974,
      0.5309000000015658,
      0.4225000000005821
    ],
    "totalMs": 2.77
  },
  "adjustment": {
    "totalMs": 3.09,
    "adjusted": 1,
    "conflicts": 0
  },
  "heatmap100k": {
    "totalMs": 11788.59,
    "cells": 100000,
    "withData": 100000
  },
  "xlsxExport": {
    "totalMs": 156.19,
    "bytes": 24404,
    "sheets": [
      "meta",
      "plans",
      "tasks",
      "first_count",
      "recount",
      "variance",
      "approvals",
      "adjustments",
      "accuracy",
      "exceptions"
    ],
    "rowCounts": {
      "meta": 11,
      "plans": 1,
      "tasks": 26,
      "first_count": 101,
      "recount": 0,
      "variance": 97,
      "approvals": 5,
      "adjustments": 1,
      "accuracy": 11,
      "exceptions": 0
    }
  },
  "explain": {
    "dashboardTasks": {
      "sql": "SELECT COUNT(*) AS c FROM cycle_count_task_items ti\n       JOIN cycle_count_tasks t ON t.id = ti.task_id\n       WHERE t.warehouse_id = ? AND ti.status IN ('adjusted','approved')",
      "details": [
        "SEARCH t USING COVERING INDEX ix_cc_tasks_wh (warehouse_id=?)",
        "SEARCH ti USING COVERING INDEX ix_cc_task_items_task (task_id=? AND status=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "planItemsByRisk": {
      "sql": "SELECT * FROM cycle_count_plan_items WHERE plan_id = ? ORDER BY risk_score DESC LIMIT 100",
      "details": [
        "SEARCH cycle_count_plan_items USING INDEX ix_cc_plan_items_plan (plan_id=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "stocktakeDiffByLoc": {
      "sql": "SELECT si.location_id, SUM(COALESCE(si.difference_quantity,0)) AS net_diff\n       FROM stocktake_items si\n       JOIN stocktake_orders so ON so.id = si.stocktake_order_id\n       JOIN locations l ON l.id = si.location_id\n       WHERE l.warehouse_id = ? AND so.status = 'completed'\n         AND si.difference_quantity IS NOT NULL\n       GROUP BY si.location_id",
      "details": [
        "SEARCH l USING COVERING INDEX ix_locations_warehouse_id (warehouse_id=?)",
        "SEARCH si USING INDEX ix_stocktake_items_diff (location_id=? AND difference_quantity>?)",
        "SEARCH so USING INTEGER PRIMARY KEY (rowid=?)",
        "USE TEMP B-TREE FOR GROUP BY"
      ],
      "usesIndex": true,
      "scan": false
    },
    "productLocationsByWh": {
      "sql": "SELECT pl.product_id, pl.location_id, pl.quantity\n       FROM product_locations pl\n       JOIN locations l ON l.id = pl.location_id\n       WHERE l.warehouse_id = ? LIMIT 10000",
      "details": [
        "SEARCH l USING COVERING INDEX ix_locations_warehouse_id (warehouse_id=?)",
        "SEARCH pl USING INDEX ix_product_locations_location_product (location_id=?)"
      ],
      "usesIndex": true,
      "scan": false
    }
  },
  "indexesUsed": [
    {
      "name": "ix_cc_approvals_item"
    },
    {
      "name": "ix_cc_assign_op"
    },
    {
      "name": "ix_cc_assign_task"
    },
    {
      "name": "ix_cc_checkpoints_plan"
    },
    {
      "name": "ix_cc_events_plan"
    },
    {
      "name": "ix_cc_events_task"
    },
    {
      "name": "ix_cc_exceptions_code"
    },
    {
      "name": "ix_cc_exceptions_task"
    },
    {
      "name": "ix_cc_metrics_wh"
    },
    {
      "name": "ix_cc_plan_items_loc"
    },
    {
      "name": "ix_cc_plan_items_plan"
    },
    {
      "name": "ix_cc_plans_wh"
    },
    {
      "name": "ix_cc_policies_wh"
    },
    {
      "name": "ix_cc_reviews_task"
    },
    {
      "name": "ix_cc_task_items_stocktake"
    },
    {
      "name": "ix_cc_task_items_task"
    },
    {
      "name": "ix_cc_tasks_plan"
    },
    {
      "name": "ix_cc_tasks_stocktake"
    },
    {
      "name": "ix_cc_tasks_wh"
    },
    {
      "name": "ix_stocktake_items_diff"
    },
    {
      "name": "ix_stocktake_items_loc_completed"
    },
    {
      "name": "ix_stocktake_items_location"
    },
    {
      "name": "ix_stocktake_items_order_id"
    },
    {
      "name": "ix_stocktake_items_product"
    },
    {
      "name": "ux_cc_approvals_client"
    },
    {
      "name": "ux_cc_events_client"
    },
    {
      "name": "ux_cc_plans_client"
    },
    {
      "name": "ux_cc_tasks_client"
    }
  ]
}
```

## Memory

- start: {"heapUsed":19532544,"rss":100884480,"heapUsedMb":18.63,"rssMb":96.21}
- after seed: {"heapUsed":27913312,"rss":342388736,"heapUsedMb":26.62,"rssMb":326.53}
- end: {"heapUsed":81924712,"rss":602161152,"heapUsedMb":78.13,"rssMb":574.27}

## Known limits vs targets

- none exceeded (or skipped)

## Notes

- Real file SQLite seed + measured timings (not estimates).
- Renderer page size default: 50 rows.
- Stage 20.6 not started.
