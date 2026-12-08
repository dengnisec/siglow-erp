# Stage 20.3 Smart Picking Readiness Report

**Baseline HEAD:** `0d2495c059bba73eee3b152be04677f3c85aaf2b` (Stage 20.2 PASS)  
**Branch:** `feature/smart-picking-20.3`

## Verdict

Stage 20.3 **not started** at audit time. Allocation / Reservation / Routing / Wave / PDA are production-ready at **relation grain**. Aging layers exist and are consumed at ship time, but **candidates and reservations do not bind `aging_layer_id`**. Packaging `units_per_carton` exists (036) but is unused in picking.

## Checklist

| # | Topic | Finding |
|---|-------|---------|
| 1–2 | Allocation / Reservation | Ready — relation grain; no layer id |
| 3–4 | Reservation consume / Shipment | Ready — ship then FIFO/FEFO consume layers |
| 5–8 | Relation / Batch / Aging / Consumption | Ready — layers + audit |
| 9–10 | FIFO / FEFO | Relation sort at allocate; layer sort at ship (gap) |
| 11–16 | Orders / partial / reallocation / short pick | Ready |
| 17–20 | Picking / Wave / Batch / Cluster | Ready |
| 21–28 | Routing / Dijkstra / NN / map | Ready |
| 29–32 | Operator / priority | Partial (wave priority; no smart load model) |
| 33–36 | Carton / case data | `units_per_carton` nullable — wire for full-case |
| 37–39 | Congestion / metrics / strategy config | Missing smart-picking module |
| 40 | IPC security | Pattern ready (putaway/abc) |

## Critical gap

```text
Allocation selects product_locations → Reservation without aging_layer_id
→ Shipment decreases relation → consumeLayers picks layers independently
```

Stage 20.3 must bind reservation → aging layer and consume that layer on shipment.

## Out of scope

ERP · Carrier · Packing · Purchase · Sales · Finance · Stage 20.4 · auto replenishment
