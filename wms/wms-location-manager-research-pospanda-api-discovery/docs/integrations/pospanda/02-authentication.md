# POSPanda Authentication

## Verdict (Phase 1.1)

| Item | Status | Evidence |
|------|--------|----------|
| Base URL | **Confirmed** `https://2bqf4t7z02.execute-api.eu-west-3.amazonaws.com/Stage` | `captured request` |
| Login path | **Confirmed** `Api/User/V2/SignIn` | `captured request` + `static assembly` |
| HTTP verb | **Confirmed POST** for all Stage `/Api/` in SAZ | `captured request` |
| Headers | `Accept`, `Accept-Encoding`, `Content-Type`, `Data-Signature`, `Host`, `User-Agent` | `captured request` |
| `Authorization` / Bearer | **Not used** in capture | `captured request` |
| Timestamp header | **Not present** | `captured request` |
| SignIn JSON password field | **Absent** in capture body | `captured request` |
| Request envelope | `Data`, `Account`, `JobNumber`, `UseClientAppKey`, `AppType`, `Version` (+ optional `ClientAppId`) | `captured request` |
| Response envelope | `Info` + `Data` (+ optional `Pagination`); bodies often **gzip** | `captured response` |
| Client `Password` / `SignatureKey` properties | Exist on client | `static assembly` |
| Data-Signature algorithm for live | **BLOCKED** | capture length **32 hex** vs IL `Sign()` **HMAC-SHA256 → 64 hex** — **conflict** |
| Secret mapping | **BLOCKED** | not proven which secret produces the 32-hex header |
| Token / refresh | No Bearer token observed; later calls repeat Account/JobNumber + signature | `captured request` |

**Live signed Stage requests remain BLOCKED.**

## Captured SignIn request shape

`POST /Stage/Api/User/V2/SignIn`

Envelope fields (`captured request`):

- `Data.Item`: `Account`, `JobNumber`, `IsSuccess`, `AppVersion`, `ClientAppId`, `AppType`, `DeviceType`, `Platform`, `DeviceManufacturer`, `DeviceModel`, `DeviceID`, `DeviceVersion`, `DeviceName`
- Top-level: `Account`, `JobNumber`, `ClientAppId?`, `UseClientAppKey`, `AppType`, `Version`
- **No `Password` property in JSON body**

Redacted sample: `samples-redacted/signin.redacted.json`

## Captured SignIn response shape

`Info` + `Data` where `Data` includes `ErrorCode`, `Employee`, `Users`, `Stores`, … (`captured response`, gzip).  
Passwords inside nested objects are redacted in samples — do not commit raw SAZ.

## Headers

| Header | Evidence | Notes |
|--------|----------|-------|
| `Data-Signature` | `captured request` | Always present on Stage `/Api/`; value length **32** hex |
| `User-Agent` | `captured request` | e.g. `PandaApp RestSharp/112.1.0.0` |
| `Content-Type` | `captured request` | `application/json; charset=utf-8` |
| Webhook `X-Panda-*` | `static assembly` | Not used on these REST Stage calls |

## Signature — conflict report

### A) Static IL (`KaolaStd.Api.Sign`)

`Sign(body, timestamp, secret)` → HMAC-SHA256 → `Convert.ToHexString` → lower → **64 hex**  
Message = `body + timestamp` (no separator).

### B) Capture (`POSPanda_Full_API.saz`)

- Header `Data-Signature` length **32**
- No timestamp header
- `MD5(raw JSON body) != Data-Signature` (tested)

### Conclusion

Do **not** enable live signing in the probe. Treat algorithm/material as **unresolved**. Keep `LIVE_SIGNED_REQUESTS_ENABLED = false`.

## Probe policy

- Default `--dry-run=true`
- Env-only credentials; never commit
- No live signed calls until this conflict is resolved with further capture or IL path that emits 32-hex
