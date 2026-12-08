# Stage 17.1 — 10,000 label stress

## Summary

| Metric | Roll 70×40 | A4 3×8 |
|--------|------------|--------|
| Labels | 10,000 | 10,000 |
| HTML pages / estimate | 10,000 | 417 |
| PDF pages | **10,000** | **417** |
| PDF size | ~22.2 MB | ~4.6 MB |
| PDF generation | ~47.8 s (chunked Electron printToPDF, 500/page) | ~26.2 s (single-shot) |
| MediaBox | 70×40 mm (~198×113 pt) | A4 (~595×842 pt) |

## Timings (latest `WMS_10K_PDF=1` run)

- Seed: ~45 ms
- Main revalidate + sort + expand: ~158 ms
- Roll HTML: ~7.3 s
- A4 HTML: ~9.8 s
- 10001 reject before expand: **pass**
- Peak heap / RSS: see `stage-17.1-labels-10k-perf.json`
- After GC: heap ~375 MB · RSS ~463 MB

## Notes

- Single-shot Chromium `printToPDF` on a 10,000-page roll HTML timed out at 30 minutes; stress script uses **chunked** printToPDF (500 labels) + pdf-lib merge. Each chunk uses the same Electron engine as production export.
- Nested per-label `@page` / `html,body` rules previously collapsed roll PDFs to 1 page; fixed surgically in `renderMultiLabelDocument` via `extractEmbeddedLabelFragment`.
- startOffset=0 and startOffset=5 both yield 417 A4 pages for 10,000 labels on a 24-up grid (math boundary).

## Samples

See JSON `samples` / `barcodeChecks` for indices 1, 2, 20, 999, 1000, 5000, 9999, 10000.
