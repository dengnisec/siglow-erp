# Read-only Probe Results — Phase 1.1

**SAZ:** `C:\Users\Administrator\Desktop\POSPanda_Full_API.saz`  
**Evidence tags:** `captured request`, `captured response`  
**Live Stage calls:** still **BLOCKED** (signature material conflict)  
**WMS DB / inventory:** not touched  
**Write endpoints:** not called (even though present in SAZ)

## Capture inventory

| Metric | Value |
|--------|-------|
| Total Fiddler sessions in SAZ | 1348 |
| `/Stage/Api/` sessions | 22 |
| Unique Stage endpoints | 13 |
| HTTP method (all) | **POST** (`captured request`) |
| Host | `2bqf4t7z02.execute-api.eu-west-3.amazonaws.com` |
| Data-Signature present | 22/22 |
| Data-Signature length | **32 hex** (not 64) |

## Endpoints observed in SAZ

| Endpoint | Count | Notes |
|----------|------:|-------|
| `Api/Sync/V1/Request` | 3 | read/sync protocol |
| `Api/User/V2/SignIn` | 2 | 200 OK |
| `Api/Version/V1/Get` | 2 | 400 in this capture |
| `Api/DeliveryNote/V2/Query` | 2 | 200; one empty Data, one with rows |
| `Api/Promotion/V1/Query` | 2 | |
| `Api/PromotionCampaign/V1/Query` | 2 | |
| `Api/Sync/V1/GetDatas` | 2 | 202 then 200 |
| `Api/Ticket/V4/Query` | 2 | Pagination present |
| `Api/AwsCredential/V1/Query` | 1 | do not log secrets |
| `Api/ProductHistory/V1/Query` | 1 | |
| `Api/Report/V1/Query` | 1 | |
| `Api/Product/V2/InsertOrUpdate` | 1 | **WRITE — do not call** |
| `Api/Customer/V1/InsertOrUpdate` | 1 | **WRITE — do not call** |

## Not present in this SAZ (still needed)

- `Api/Product/V2/Query`
- `Api/SalesOrder/V1/Query`
- `Api/ProductStockReport/V1/Get`

## Auth / signature (runtime)

See `02-authentication.md` and `samples-redacted/00-capture-index.json`.

| Check | Result |
|-------|--------|
| Envelope | `Data` + `Account` + `JobNumber` + `UseClientAppKey` + `AppType` + `Version` (+ optional `ClientAppId`) |
| Password in SignIn JSON body | **No** (`captured request`) |
| Timestamp header | **None** |
| Authorization / Bearer | **None** |
| IL `Sign()` HMAC-SHA256 → 64 hex | Conflicts with capture 32 hex |
| MD5(raw body) == Data-Signature | **False** |
| Live signed probe login | **BLOCKED** |
| Live unsigned probe | **Not run** (all Stage calls carry signature in capture) |

## Probe dry-run

Tool still defaults to dry-run; live signed flag remains `false`.

## Redacted samples written

Under `docs/integrations/pospanda/samples-redacted/`:

- `signin.redacted.json`
- `version-get.redacted.json`
- `deliverynote-query.redacted.json`
- `ticket-query.redacted.json`
- `sync-request.redacted.json`
- `sync-getdatas.redacted.json`
- `producthistory-query.redacted.json`
- `report-query.redacted.json`
- `promotion-query.redacted.json`
- `00-capture-index.json`

Raw `.saz` **not** in Git.
