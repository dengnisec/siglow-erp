# POSPanda Integration Boundaries & Target Architecture

## In scope (this research)

- API discovery, static analysis, redacted docs
- Read-only probe tool with allowlist + dry-run default
- Adapter **design** only
- Field mapping proposals using existing integration/staging tables

## Out of scope / hard stops

- Merge Stage 19.8 ERP Writeback branch
- Carrier / Packing / Finance / Purchase / Sales management modules
- Mutate `on_hand`, inventory revision, Inventory Transaction
- Mutate Reservation / Allocation / Picking / Shipment
- Automatic bidirectional stock sync
- Production write APIs
- `Api/Debug/V1/SqlExecution`
- Impacting `release/wms-1.0-readiness` delivery

## Target architecture (design — not implemented here)

```text
POSPanda (Stage API)
  → PosPandaAdapter          (translate + auth + allowlist)
  → Integration Ingest Job   (integration_jobs / events)
  → Staging Outbound Orders  (staging_outbound_orders / lines)
  → Validation / Manual Review
  → StagingPromotionService  (existing)
  → Formal Outbound Order
```

Reuse only:

- `integration_sources`
- `integration_jobs`
- `integration_events`
- `external_entity_links` (integration link model)
- `staging_outbound_orders` / `staging_outbound_order_lines`
- `StagingPromotionService`

**Do not** invent a second staging stack.

## v1 formal sync suggestion (future, after acceptance)

**POSPanda → WMS**

- Product master: reference, barcode, name, category, package quantity
- Sales order **or** delivery document + status/change/cancel

**WMS → POSPanda**

- Not in this research
- Future shipment result writeback fields only (see mapping doc)

## Adapter sketch (non-code)

`PosPandaAdapter`:

1. Load source config from `integration_sources.config_json` (no secrets in git)
2. Allowlist gate every path
3. Sign requests only after capture-confirmed timestamp/secret mapping
4. Normalize to staging DTOs; emit `integration_events`
5. Never call InventoryService
