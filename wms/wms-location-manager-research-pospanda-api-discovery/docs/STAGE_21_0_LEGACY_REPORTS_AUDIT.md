# Stage 21.0 Legacy Reports Audit

## Search coverage

Terms audited: `report`, `export`, `csv`, `xlsx`, `pdf`, `print report`, `inventory report`, `stock report`, `aging report`, `picking report`, `count report`, `replenishment report`, `warehouse analytics`.

## Findings

| Legacy surface | Path | Disposition |
|----------------|------|-------------|
| Audit CSV | `src/services/audit/auditCsv.ts` | **REUSE** `escapeCsvField` + BOM |
| Cycle Count XLSX/CSV | `CycleCountExportService.ts` | **REUSE** ExcelJS + `escapeExcelText` |
| Ops Dashboard export | `OperationsExportService.ts` | **REUSE** as data feed; harden via new reports path |
| ABC export CSV | `AbcAnalysisService.exportCsv` | **REUSE** rows for ABC reports |
| Inventory Audit CSV | `InventoryAuditService` streaming | **REUSE** ledger/keyset patterns |
| Heatmap CSV | `WarehouseMapOpsService` | **REUSE** for heatmap report |
| Label printToPDF | `electron/printing/labelPrintIo.ts` | **REUSE** HTML→PDF IO |
| Floor map pdf-lib | Warehouse map export | Keep for maps; tabular PDF uses printToPDF |
| PDA `pickingReportShort` | Execution short report | Not analytics hub — leave alone |
| Folder CSV ERP adapter | Integration | **OUT OF SCOPE** (ERP) |
| Unified Reports Center | — | **NEW** Stage 21.0 |
| Saved report filters | — | **NEW** |
| Report Run / Snapshot / Export history | — | **NEW** |

## Duplicate engine risk

Avoided by:

- CSV cell escaping → `escapeCsvField`
- XLSX → ExcelJS + `escapeExcelText`
- PDF → `exportHtmlToPdfFile` / `writeHtmlToPdfPath`
- KPI / alert metrics → `OperationsMetricsService` / formal tables
- Aging / ABC / Cycle / Replen → existing services/tables only

## Verdict

Prefer thin Report Dataset Builders over new calculation engines. No parallel stock/aging/ABC/pick engines.
