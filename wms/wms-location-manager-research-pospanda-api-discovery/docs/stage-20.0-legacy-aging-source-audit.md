# Stage 20.0 Historical Inventory Source Audit

**Baseline:** `cb4f206a95aa5064d8f699958007092df2a34e24`

## Question

Can historical on_hand be rebuilt into true receipt aging layers without fabricating dates?

## Findings

| Source | Reconstructable? | Notes |
|--------|------------------|-------|
| `inbound` ledger rows | Yes | Use `created_at` as `received_at`; link `source_id` / `source_ref` |
| `initial_import` / `import` | Partial | Ledger `created_at` only — mark `INITIAL_INVENTORY`; if no tx, use `AGING_SOURCE_UNKNOWN` |
| `transfer_in` | Partial | Prefer parent `transfer_out` layer ages when rebuild can pair by `correlation_id`; else use tx `created_at` |
| `stocktake_adjustment` / `manual_adjustment` positive | Partial | `INVENTORY_ADJUSTMENT`; date = tx time, not physical receipt |
| `correction` / reversal positive | Partial | `REVERSAL` when linked; else adjustment |
| `return_in` | Rare / unused in writers | Map to `RETURN` if present |
| Positive qty with **no** ledger | No | `AGING_SOURCE_UNKNOWN` — do not invent receipt date |
| Negative txs (`outbound`, `outbound_shipment`, `transfer_out`, …) | Consume layers | FIFO/FEFO by remaining layer order |

## Rules for rebuild

1. Never invent a receipt date when ledger evidence is missing → `AGING_SOURCE_UNKNOWN` with `received_at = NULL`.
2. Never modify `on_hand`, `revision`, reservations, `shipped_quantity`, or write stock-adjustment transactions during rebuild.
3. After rebuild, remaining layer sum must equal on_hand or raise `aging_layer_quantity_mismatch`.
4. Idempotent: re-commit replaces derived layers for the scoped relations; checkpoints allow resume.

## Allocation bridge (Stage 20.0)

Updating `product_locations.received_at` / `expiry_date` from remaining aging layers lets Stage 19.2 FIFO/FEFO **read** age signals. Selection remains **relation/batch grain**, not true per-layer picks — flagged as Stage 20.3+ follow-up if needed.
