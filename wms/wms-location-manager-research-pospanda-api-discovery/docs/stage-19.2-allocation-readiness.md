# Stage 19.2 Allocation Readiness Report

**Branch:** `feature/allocation-engine-19.2`  
**Base HEAD:** `5c2c741ef041dc71460c789d6911a53fda9fa452`  
**Date:** 2026-07-28

## Verdict

Build allocation/reservation on top of existing `product_locations` (inventory relation) and Stage 19.1 formal outbound. **Do not** create a second inventory stack. Add optional `received_at` / `expiry_date` / zone pickability / location priority because they are missing today.

| # | Check | Finding | Action |
|---|--------|---------|--------|
| 1 | Inventory model | `product_locations` = on_hand qty + batch + revision | Use as inventory_relation |
| 2 | WH / zone / location | warehouses; locations aisle/zone/level/position; status active/inactive/blocked | Add `location_role` or map blocked→non_pickable |
| 3 | Batch | `batch_no` with ifnull('') uniqueness | Reuse Stage 18 normalizeBatchNo |
| 4 | Expiry | **Not present** | Add nullable `expiry_date` on product_locations |
| 5 | received_at | **Not present** | Add nullable `received_at`; FIFO fallback `created_at` |
| 6 | Revision | `product_locations.revision` | Record at reserve; recheck on commit |
| 7 | Outbound fields | Stage 19.1 core columns + planned/allocated qty | Aggregate from reservations |
| 8 | planned/allocated | Exist, default 0 | Service-owned updates only |
| 9 | Reservation table | None | Create `inventory_reservations` |
| 10 | Allocation tables | None | Create runs/allocations/candidates/events |
| 11 | Old alloc/pick logic | Legacy complete only | Guard + keep labeled tests |
| 12 | Volume/weight/class | Not on products for picking | Skip; no fake scoring |
| 13 | Location capacity | Not modeled | Skip capacity constraint |
| 14 | Zone types | Numeric zone only | Add `location_role` TEXT (storage/picking/receiving/qc/…) |
| 15 | Path/distance | None reliable | score distance_hint optional/absent |
| 16 | InventoryService | Sole on_hand writer | Allocation must NOT call decrease/increase |
| 17 | Transactions | `db.transaction()` | Use IMMEDIATE for reserve races |
| 18 | Concurrency | revision + txn | Condition update + retry |
| 19 | Events | outbound_order_events | Extend + allocation_events |
| 20 | Legacy complete | See legacy audit doc | Guard new formal orders |
| 21 | Negative stock | Rejected by InventoryService | Keep |
| 22 | Decimal stock | Integers only | Keep |
| 23 | Batch normalize | normalizeBatchNo | Reuse |
| 24–25 | Archive product/location | is_active / location status | Exclude from eligibility |

## Hard constraints

```text
available = on_hand - SUM(active reservations)
Allocation creates reservations only — never decreases on_hand
No Inventory Transaction on allocate/release
No Picking Task / path planning (Stage 19.3+)
```
