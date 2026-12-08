# Legacy Putaway Audit

**Baseline:** `0c52e7d3b0a8aaa08fb667f4d34f2897b7130ee5`

## Search

| Term | Finding |
|------|---------|
| putaway / slotting / recommended location | Docs/roadmap only — no runtime engine |
| assign location | Inbound/transfer UIs pick locations manually |
| transfer inventory | `TransferService` + `InventoryService.transferInventory` |
| capacity | Not modeled (map occupancy ≠ capacity) |

## Conflicts

None. Formal putaway must go through new Putaway* services → InventoryService.transfer. Block ad-hoc “set location” as `putaway_legacy_bypass_attempt` for documented legacy paths when guarding.

## Reuse

Transfer inventory, ABC current class, aging received/expiry, picking scan idempotency `(device_id, client_event_id)`.
