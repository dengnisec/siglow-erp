# Stage 20.7 Operations Dashboard — Performance Report

Mode: **FULL**
Generated: 2026-08-01T17:45:52.106Z
Fixed seed: `OPS-20.7-PERF-SEED-v1`
Measured: **true** (real execution; not estimated)

## Machine

| Field | Value |
|-------|-------|
| OS | Windows 11 (win32 10.0.26200 x64) |
| CPU | Intel(R) Core(TM) i5-14600KF × 20 |
| Memory | 31.84 GB total / 18.27 GB free at start |
| Node | v22.22.0 |
| SQLite | journal=wal, sync=1, cache_size=-400000, busy_timeout=15000 |

## Actual data scale

```json
{
  "warehouses": 10,
  "products": 100000,
  "locations": 100000,
  "inventoryRelations": 1000000,
  "agingLayers": 2000000,
  "reservations": 500000,
  "replenishmentProfiles": 100000,
  "replenishmentSuggestions": 100000,
  "pickingEvents": 1000000,
  "putawayEvents": 500000,
  "cycleCountItems": 100000,
  "historicalAlerts": 1000000,
  "overCapacityLocations": 100000
}
```

Seed timings (ms):
```json
{
  "migrate": 103.57,
  "products": 350.33,
  "locations": 666.82,
  "relations": 6259.37,
  "agingLayers": 32618.83,
  "profiles": 2098.99,
  "reservations": 5266.54,
  "eventStubs": 15323.88,
  "historicalAlerts": 22829.24,
  "seedTotal": 85416.55
}
```

## Latency results

| Metric | Value |
|--------|-------|
| Dashboard p50/p95/p99 | 3616.41 / 3707.31 / 3707.31 ms |
| KPI aggregate | 3182.17 ms |
| Alert Page p50/p95/p99 | 0.23 / 0.52 / 0.52 ms |
| Alert deep keyset p50/p95/p99 | 0.4 / 0.51 / 0.58 ms (40 pages) |
| Alert Detail p50/p95/p99 | 0.15 / 0.49 / 0.49 ms |
| Preview (~100k entities) | 6790.23 ms (candidates=100003) |
| Commit (~100k alerts) | 17034.84 ms (created=100003) |
| Auto Resolve | {"totalMs":17788.41,"resolvedCount":1,"alertId":1000003} |
| Reopen | {"totalMs":17583.22,"updatedCount":100015,"alertId":1000003,"status":"reopened"} |
| Map Alerts | 394.79 ms (rows=100016) |
| Trend | 0.21 ms (hasData=true) |
| CSV | 580.52 ms / 150000 rows / 13601067 bytes |
| XLSX | 8412.71 ms / 150000 rows / 5310414 bytes |
| Input hash replay | {"rounds":100,"totalMs":1482054.49,"distinctInputHashes":1,"createdCounts":[0,0,0,0,0],"openBefore":100003,"openAfter":100003,"note":"Same inventory+policy → same inputHash; creates should stay near 0 after first commit"} |

## Memory / locks

| Field | Value |
|-------|-------|
| heapUsed / rss | 886511144 / 3327299584 |
| peak heap / rss | 886511144 / 3327299584 |
| after GC | {"heapUsed":886515432,"rss":3327299584,"heapUsedMb":845.45,"rssMb":3173.16} |
| SQLITE_BUSY | 0 |
| lock waits | 0 |

## Correctness

- Pass: **true**
- Failures: []
- Duplicate open alerts: 0
- Duplicate open recommendations: 0

## EXPLAIN / indexes

```json
{
  "alertPage": {
    "sql": "SELECT * FROM operations_alerts WHERE warehouse_id = ? ORDER BY last_seen_at DESC, id DESC LIMIT 50",
    "details": [
      "SEARCH operations_alerts USING INDEX ix_ops_alerts_last_seen (warehouse_id=?)"
    ],
    "usesIndex": true,
    "scan": false
  },
  "alertDeep": {
    "sql": "SELECT * FROM operations_alerts\n         WHERE warehouse_id = ? AND (last_seen_at < ? OR (last_seen_at = ? AND id < ?))\n         ORDER BY last_seen_at DESC, id DESC LIMIT 50",
    "details": [
      "SEARCH operations_alerts USING INDEX ix_ops_alerts_last_seen (warehouse_id=?)"
    ],
    "usesIndex": true,
    "scan": false
  },
  "mapAlerts": {
    "sql": "SELECT id FROM operations_alerts WHERE warehouse_id = ?\n           AND status IN ('open','acknowledged','in_progress','snoozed','reopened')\n         ORDER BY last_seen_at DESC LIMIT 100",
    "details": [
      "SEARCH operations_alerts USING INDEX ix_ops_alerts_wh_open_last_seen (warehouse_id=?)"
    ],
    "usesIndex": true,
    "scan": false
  },
  "capacityEval": {
    "sql": "SELECT l.id FROM locations l\n         LEFT JOIN product_locations pl ON pl.location_id = l.id\n         WHERE l.warehouse_id = ? AND l.max_units IS NOT NULL\n         GROUP BY l.id HAVING COALESCE(SUM(pl.quantity),0) > l.max_units LIMIT 100",
    "details": [
      "SEARCH l USING INDEX ix_locations_warehouse_id (warehouse_id=?)",
      "SEARCH pl USING INDEX ix_product_locations_location_product (location_id=?) LEFT-JOIN"
    ],
    "usesIndex": true,
    "scan": false
  }
}
```

Indexes: ix_ops_policies_wh, ix_ops_policies_rule, ix_ops_runs_wh, ux_ops_runs_client, ux_ops_alerts_dedupe_open, ix_ops_alerts_wh_status, ix_ops_alerts_rule, ix_ops_alerts_last_seen, ix_ops_alert_events_alert, ux_ops_alert_events_client, ix_ops_assign_alert, ix_ops_snooze_alert, ix_ops_snap_wh_period, ux_ops_snap_hash, ix_ops_dash_wh, ix_ops_widgets_config, ix_ops_rec_wh, ix_ops_rec_alert, ix_ops_checkpoints_wh, ix_ops_alerts_wh_dedupe, ix_ops_alerts_wh_open_last_seen

## Target evaluation (informational — not hard PASS gate)

```json
{
  "dashboardP95": "exceeded",
  "alertPageP95": "met",
  "alertDetailP95": "met",
  "preview100k": "met",
  "commit100k": "exceeded",
  "map100k": "met",
  "xlsx100k": "met"
}
```

## Incomplete / stopped

- (none)

## Known limits (unchanged)

- 缺少可靠人工工时、DOS 或成本时，部分 KPI 为 null / estimated
- Picking congestion 为 estimated
- 缺少可靠 unit cost 时金额指标为 Unknown
- Recommendation 仅提供导航建议，不自动执行
- Location role 仍沿用 Stage 20.6 的近似映射

## Command

```powershell
$env:OPS_PERF_FULL="1"
npx tsx scripts/perf-operations-20.7.ts
```
