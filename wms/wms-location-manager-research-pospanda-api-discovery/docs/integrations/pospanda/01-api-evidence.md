# POSPanda API Evidence Log

**Research branch:** `research/pospanda-api-discovery`  
**Scope:** static assembly + local install metadata only. No production write calls. No WMS stock mutation.

## Evidence sources available on this machine

| Source | Path / artifact | Status |
|--------|-----------------|--------|
| POSPanda / PandaPos install | `C:\Program Files\PandaPos\` | Present |
| PandaBackstage install | `C:\Program Files\PandaBackstage\PandaBackstage\` | Present |
| Key assemblies | `KaolaStd.Api.dll`, `KaolaStd.Models.dll`, `KaolaStd.Services.dll` | Analyzed (read-only) |
| Fiddler SAZ | `C:\Users\Administrator\Desktop\POSPanda_Full_API.saz` (local; not in Git) | **Parsed in Phase 1.1** |
| Fiddler Captures folders | `Documents\Fiddler2\Captures\Requests\|Responses` | Empty (SAZ used instead) |
| Local SQLite (encrypted) | `%LocalAppData%\PandaBackstage\Database\Kaola_*.db` | Present; SQLCipher — schema/data not readable without key |
| UI grid column config | `%LocalAppData%\PandaBackstage\appsettings.db` | Present (column names only) |

## Evidence grading

Every claim in this discovery set is tagged:

| Tag | Meaning |
|-----|---------|
| `static assembly` | UTF-16/metadata/IL from installed DLLs |
| `captured request` | Fiddler/HTTP capture body/headers |
| `captured response` | Fiddler/HTTP capture response |
| `runtime verified` | Live probe succeeded |
| `inferred / unverified` | Reasonable guess — **not** a call basis |

## Confirmed Stage API bases

| App key (string near URL) | Base URL | Evidence |
|---------------------------|----------|----------|
| KaolaApp / admin context | `https://2bqf4t7z02.execute-api.eu-west-3.amazonaws.com/Stage` | `static assembly` (`KaolaStd.Api.dll`) |
| PandaApp context | `https://7u29sg6g77.execute-api.eu-west-3.amazonaws.com/Stage` | `static assembly` (`KaolaStd.Api.dll`) |

Related (not used as probe default):

- Docs: `https://doc.pospanda.com` — `static assembly`
- Marketing/dev hosts: `https://pospanda.dev`, `https://pospanda.me` — `static assembly`
- Media: `https://kaolaaws-images.s3.eu-west-3.amazonaws.com`, `https://pandaaws-medias.s3.eu-west-3.amazonaws.com` — `static assembly`
- WebSocket Prod: `wss://fwo5b0znnj.execute-api.eu-west-3.amazonaws.com/Prod` — `static assembly` (out of probe scope)

## Endpoint inventory

- **Total path strings:** 185 unique `Api/...` paths from assemblies — see `03-api-catalog.md`
- **HTTP verb:** most traffic appears to go through `RestApiService` `PostAsync` / `RestPostAsync` / `QueryAsync` — verb per path **`inferred / unverified`** (no SAZ). Treat as POST-to-path unless capture proves otherwise.

## Permanently forbidden

| Path | Reason |
|------|--------|
| `Api/Debug/V1/SqlExecution` | Debug SQL execution — never call |

## Gaps / blockers

1. **Signature conflict** — capture `Data-Signature` is **32 hex**; IL `Sign()` yields **64 hex** HMAC-SHA256. Live signed calls **BLOCKED**.
2. **No timestamp header** in capture; secret material for 32-hex header not identified.
3. SAZ lacks `Api/Product/V2/Query`, `Api/SalesOrder/V1/Query`, `Api/ProductStockReport/V1/Get` response evidence.
4. Encrypted local DB still not used as evidence.

## Counts (this pack)

| Metric | Value |
|--------|-------|
| API evidence notes (this file + siblings) | 8 markdown + samples dir |
| Confirmed endpoints (path strings) | 185 |
| Initial probe allowlist (read/auth) | 6 |
| Write-class endpoints (name heuristic) | ~95 (not called) |
