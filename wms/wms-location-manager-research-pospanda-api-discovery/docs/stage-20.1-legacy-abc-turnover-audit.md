# Legacy ABC / Turnover Audit

**Baseline:** `4f186d1496b9e98604fb7264c8015304e04abd58`

## Search results

| Term | Hits |
|------|------|
| ABC / XYZ (domain) | None (barcode/test noise only) |
| turnover / velocity / days of supply / sell through / demand class | None |
| slow moving / dead stock | Stage 20.0 aging — **reuse**, do not duplicate aging logic |
| fast moving | Absent |

## Conflicts

None. No prior ABC classification tables or product ABC columns.

## Reuse

- `InventoryAgingMetricsService` for weighted age / last movement / slow-moving flags
- Shipment confirmation + `outbound_shipment` transactions as HIGH-quality demand
- CSV formula escape (`auditCsv` / similar)
- Soft permission + Main IPC pattern from aging

## Do not invent

- Product category/brand/supplier/sale price
- Returns / shipment reversal as demand offsets until formal writers exist
- Cost = 0 when cost is missing
