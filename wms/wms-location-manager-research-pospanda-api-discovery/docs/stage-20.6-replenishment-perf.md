# Stage 20.6 Replenishment Performance Report

Generated: 2026-08-01T12:47:00.515Z
Mode: **FULL**

## Machine

```json
{
  "platform": "win32",
  "release": "10.0.26200",
  "arch": "x64",
  "cpus": 20,
  "cpuModel": "Intel(R) Core(TM) i5-14600KF",
  "totalMemGb": 31.84,
  "freeMemGb": 18.26
}
```

- Node: v22.22.0
- SQLite file: `C:\Users\ADMINI~1\AppData\Local\Temp\wms-repl-20.6-perf-ZFd4ue\replenishment-20.6.sqlite`

## Location role mapping (known limit)

```text
pick-face = picking
reserve / bulk ≈ storage
```

This is an approximate mapping only. Ordinary `storage` is not precisely disguised as reserve/bulk. Differentiated strategies require evolving formal Location Role later.

## Seed actual

```json
{
  "products": 100000,
  "locations": 100000,
  "pickingLocations": 25000,
  "storageLocations": 75000,
  "inventoryRelations": 1000000,
  "agingLayers": 1975000,
  "reservations": 500000,
  "pickingFaceProfiles": 100000,
  "replenishmentSuggestions": 100000,
  "activeTasks": 10000,
  "taskDetailItems": 1000
}
```

## Timings

```json
{
  "seed": {
    "schemaAndWarehouse": 28314.91,
    "products": 367.96,
    "locations": 682.45,
    "relations": 3972.67,
    "agingLayers": 17907.18,
    "reservations": 3381.14,
    "profilesAndFaceStock": 2001.9
  },
  "dashboard": {
    "p50": 163.88,
    "p95": 168.66,
    "p99": 168.66,
    "samples": [
      168.23,
      166.43,
      165.87,
      159.85,
      161.21,
      162.67,
      163.13,
      168.66,
      163.88,
      163.23,
      164.03
    ],
    "totalMs": 1807.35
  },
  "suggestionPage": {
    "p50": 2518.7,
    "p95": 2599.38,
    "p99": 2599.38,
    "samples": [
      2512.36,
      2523.6,
      2491.6,
      2506.4,
      2599.38,
      2519.33,
      2518.7
    ],
    "totalMs": 17671.49
  },
  "singlePreview": {
    "p50": 771.25,
    "p95": 797.61,
    "p99": 797.61,
    "samples": [
      792.38,
      720.45,
      755.5,
      771.25,
      769.89,
      776.67,
      797.61
    ],
    "totalMs": 5383.76
  },
  "batch10kSuggestions": {
    "target": 10000,
    "actualSuggestions": 10000,
    "totalMs": 7861.59,
    "previewDidNotMoveStock": true
  },
  "commit10k": {
    "target": 10000,
    "taskIds": 10000,
    "totalMs": 9783.42,
    "commitDidNotMoveStock": true,
    "duplicate": false
  },
  "taskDetail1k": {
    "p50": 0.98,
    "p95": 1.22,
    "p99": 1.22,
    "samples": [
      1.22,
      1.17,
      1,
      0.96,
      0.95,
      0.98,
      0.98,
      0.97,
      0.96
    ],
    "totalMs": 9.2
  },
  "execute": {
    "p50": 1.51,
    "p95": 9.83,
    "p99": 9.83,
    "samples": [
      1.55,
      1.4,
      1.65,
      1.6,
      1.4,
      1.51,
      1.47,
      1.43,
      1.33,
      1.51,
      1.32,
      1.41,
      1.33,
      1.63,
      1.5,
      9.83,
      2.58,
      1.51,
      1.57
    ],
    "firstExecuteMs": 3.43,
    "transferPath": "InventoryService.transferInventory"
  },
  "heatmap100k": {
    "metricType": "replenishment_need",
    "totalMs": 7124.88,
    "cells": 100000
  },
  "pda100Devices": {
    "devices": 100,
    "executedRounds": 49,
    "totalMs": 102.98,
    "p50": 1.37,
    "p95": 2.56,
    "p99": 10
  },
  "demandCalcMsLast": 331,
  "scoreMsLast": 0.52,
  "transferMs": 3.43
}
```

## Memory

```json
{
  "start": {
    "heapUsed": 12298672,
    "rss": 85950464,
    "heapUsedMb": 11.73,
    "rssMb": 81.97
  },
  "end": {
    "heapUsed": 967467248,
    "rss": 2487635968,
    "heapUsedMb": 922.65,
    "rssMb": 2372.39
  },
  "peak": {
    "heapUsed": 420660176,
    "rss": 996159488,
    "heapUsedMb": 401.17,
    "rssMb": 950.01
  },
  "afterGc": {
    "heapUsed": 967471240,
    "rss": 2487635968,
    "heapUsedMb": 922.65,
    "rssMb": 2372.39
  }
}
```

## Correctness

```json
{
  "failures": [],
  "passed": true,
  "warehouseTotalConserved": true,
  "previewNoMove": true,
  "commitNoMove": true,
  "executeOnlyViaInventoryService": true,
  "reservationsNotConsumed": true,
  "noNegativeStock": true,
  "noDuplicateHolds": true,
  "noDuplicateCapacityLeases": true,
  "idempotentReplay100": true
}
```

## Contention / races

```json
{
  "raceOrderVsReplenish": {
    "sourceOnHand": 100,
    "orderReserved": 80,
    "replenishAvailable": 20,
    "held": 49
  },
  "twoTaskContention": {
    "firstTaskCount": 1,
    "secondTaskCount": 0,
    "sourceHeld": 40,
    "sourceOnHand": 40,
    "targetCapacityReserved": 40,
    "targetMaxUnits": 60,
    "businessConflicts": 1,
    "oversell": 0,
    "overCapacity": 0
  },
  "idempotentReplay100": {
    "replays": 100,
    "duplicateEachTime": true,
    "txDelta": 0,
    "passed": true
  }
}
```

## EXPLAIN / indexes

```json
{
  "explain": {
    "dashboardProfiles": {
      "sql": "SELECT COUNT(*) AS c FROM replenishment_location_profiles rlp\n         WHERE rlp.warehouse_id = ? AND rlp.active = 1",
      "details": [
        "SEARCH rlp USING COVERING INDEX ix_repl_profiles_wh_prod (warehouse_id=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "tasksByWhStatus": {
      "sql": "SELECT * FROM replenishment_tasks WHERE warehouse_id = ? AND status = ? LIMIT 50",
      "details": [
        "SEARCH replenishment_tasks USING INDEX ix_repl_tasks_wh_status (warehouse_id=? AND status=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "suggestionsByRun": {
      "sql": "SELECT * FROM replenishment_suggestions WHERE run_id = ? ORDER BY priority_score DESC",
      "details": [
        "SEARCH replenishment_suggestions USING INDEX ix_repl_suggestions_run (run_id=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "sourceCandidates": {
      "sql": "SELECT pl.id FROM product_locations pl\n         JOIN locations l ON l.id = pl.location_id\n         WHERE pl.product_id = ? AND l.warehouse_id = ? AND pl.quantity > 0",
      "details": [
        "SEARCH pl USING INDEX ix_product_locations_product_id (product_id=?)",
        "SEARCH l USING COVERING INDEX ix_locations_warehouse_id (warehouse_id=? AND rowid=?)"
      ],
      "usesIndex": true,
      "scan": false
    },
    "allocationsByRelation": {
      "sql": "SELECT * FROM replenishment_allocations WHERE inventory_relation_id = ? AND status = 'active'",
      "details": [
        "SEARCH replenishment_allocations USING INDEX ix_repl_alloc_relation (inventory_relation_id=? AND status=?)"
      ],
      "usesIndex": true,
      "scan": false
    }
  },
  "indexesUsed": [
    {
      "name": "ix_repl_alloc_relation"
    },
    {
      "name": "ix_repl_alloc_task"
    },
    {
      "name": "ix_repl_candidates_sug"
    },
    {
      "name": "ix_repl_cap_res_loc"
    },
    {
      "name": "ix_repl_events_task"
    },
    {
      "name": "ix_repl_exceptions_code"
    },
    {
      "name": "ix_repl_policies_wh"
    },
    {
      "name": "ix_repl_profiles_loc"
    },
    {
      "name": "ix_repl_profiles_wh_prod"
    },
    {
      "name": "ix_repl_runs_wh"
    },
    {
      "name": "ix_repl_suggestions_run"
    },
    {
      "name": "ix_repl_suggestions_wh"
    },
    {
      "name": "ix_repl_task_items_task"
    },
    {
      "name": "ix_repl_tasks_product"
    },
    {
      "name": "ix_repl_tasks_target"
    },
    {
      "name": "ix_repl_tasks_wh_status"
    },
    {
      "name": "ux_repl_events_client"
    },
    {
      "name": "ux_repl_exec_client_event"
    },
    {
      "name": "ux_repl_profiles_primary"
    },
    {
      "name": "ux_repl_runs_client"
    }
  ],
  "candidateFunnel": {
    "rawSourceRows": 11,
    "afterHardFilterAndScoreTopN": 3,
    "topN": [
      {
        "locationId": 2,
        "qty": 50,
        "score": 52.5
      },
      {
        "locationId": 2,
        "qty": 1,
        "score": 50
      },
      {
        "locationId": 3,
        "qty": 1,
        "score": 50
      }
    ]
  }
}
```

## Incomplete / not fully reached

```json
[
  "Aging layers seeded 1975000/2000000 (limited by available relations)",
  "PDA burst executed 49/100 device rounds (task remaining quantity exhausted before 100)"
]
```

## Required metrics summary

| Metric | Result |
| --- | --- |
| Dashboard p50/p95/p99 | 163.88 / 168.66 / 168.66 ms |
| Suggestion Page p50/p95/p99 | 2518.7 / 2599.38 / 2599.38 ms |
| Single Preview p50/p95/p99 | 771.25 / 797.61 / 797.61 ms |
| 10k Suggestions | 7861.59 ms (10000 suggestions) |
| 10k Commit | 9783.42 ms (10000 tasks) |
| 1k Task Detail p50/p95/p99 | 0.98 / 1.22 / 1.22 ms |
| Execute p50/p95/p99 | 1.51 / 9.83 / 9.83 ms |
| 100k Heatmap | 7124.88 ms (100000 cells) |
| 100 PDA devices | 102.98 ms total, p95=2.56 (49 rounds executed) |
| Idempotent replay 100 | passed (txDelta=0) |
| heapUsed peak / end | 401.17 / 922.65 MB |
| rss peak / end | 950.01 / 2372.39 MB |
| SQLITE_BUSY / lock waits | 0 / 0 |
| Correctness | passed (all assertions) |
| Demand / score / transfer last | 331 / 0.52 / 3.43 ms |
| Renderer max rows/page | 50 |

## Full JSON

See `docs/stage-20.6-replenishment-perf.json`.
