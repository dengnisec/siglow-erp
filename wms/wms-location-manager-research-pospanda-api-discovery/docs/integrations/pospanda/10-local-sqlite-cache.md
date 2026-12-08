# Local SQLite Cache (read-only)

**No database files copied into Git. No business row contents exported.**

## Paths found

| Path | Size (approx) | Plain SQLite header? | Role |
|------|---------------|----------------------|------|
| `%LocalAppData%\PandaBackstage\Database\Kaola_siglowit.db` | ~4.3 MB | **No** (encrypted) | Account cache DB |
| `%LocalAppData%\PandaBackstage\Database\Kaola_siglowsrl.db` | ~2.7 MB | **No** (encrypted) | Second account cache DB |
| `%LocalAppData%\PandaBackstage\appsettings.db` | ~28 KB | **Yes** | UI grid settings only |
| `%LocalAppData%\PandaBackstage\Logs\NLog.db` | ~120 KB | **Yes** | Logs |
| `%LocalAppData%\PandaPos\Logs\NLog.db` | present historically | Yes | POS logs |

Account-named files match pattern `Kaola_{account}.db` under `Database\`.

## Encryption / connection

| Item | Finding | Tag |
|------|---------|-----|
| `Kaola_*.db` | Not `SQLite format 3` magic → **SQLCipher (or equivalent) encrypted** | runtime file header |
| `Microsoft.Data.Sqlite` | Bundled with `sqlcipher` / `e_sqlcipher` provider names | static assembly |
| FreeSql | `KaolaStd.Sqlite` — `InitFreeSql`, `InitFreeSqlWithFactory`, `InitFreeSqlWithConnectionString`, `CreateDualFreeSql`, **`BuildConnectionString`** | static assembly |
| Connection string / key material | **Not extracted** (must not commit secrets). Key source is client `BuildConnectionString` path; treat as proprietary | static / policy |
| Row counts / live PRAGMA on Kaola_* | **Blocked** without key — schema not readable via stock `sqlite3` | runtime |

## Readable plain DBs (non-product)

### `appsettings.db`

| Table | Columns | Rows |
|-------|---------|------|
| `AppSetting` | `Id`, `Key`, `Value`, `UpdateDateTime` | 10 (earlier inspect) |
| `sqlite_sequence` | `name`, `seq` | — |

Keys are UI DataGrid layouts (Product list column order includes `Reference`,`Barcode`,`Name`,… ) — evidence Product UI binds local product fields, not that it calls Product/V2/Query.

### `NLog.db`

| Table | Columns |
|-------|---------|
| `Logs` | `Account`, `DeviceId`, `TimestampUtc`, `SystemVersion`, `Threadid`, `Application`, `Logger`, `Level`, `Message`, `Exception` |

## Product-related local model (inferred tables — not decrypted)

FreeSql maps CLR entities; `KaolaStd.Sqlite` contains SQL fragments `FROM Product`. Combined with `EntityName` sync ids, **likely** local tables/entities include:

| Likely table / entity | Sync Name | Update/version fields on DTO | Notes |
|-----------------------|-----------|------------------------------|-------|
| Product | 1000 | (FK/update via sync Version on DatabaseInfo) | Master; UI list source |
| ProductCategory | 1002 | Category DTO has `UpdateDateTime`,`Version` | Category |
| ProductStock | 1001 | `UpdateDateTime`,`Version` | Stock cache |
| ProductPrice | 1008 | — | Prices |
| ProductAttribute / values | 1007 | — | Attributes |
| ProductImage | 1005 | — | Images |
| ProductLot | 1011 | — | Batch/lot |
| ProductTaxType | 1004 | — | Tax |
| ProductModel | 1006 | — | Model (dirty+downloaded in capture) |
| ProductPromotion | 1010 | — | Promo |
| DatabaseInfo | 0 | `Version`,`RequestVersion`,`UpdateDateTime` | Sync watermark table analogue |
| Position | 1400 | `Version`,`UpdateDateTime` | Location |

**Barcode:** no separate `Barcode` entity in `EntityName`; barcodes live on **Product** (`Barcode`, `Barcodes`, `AttachBarcodes`, …).

**Sync version table:** client tracks per-entity watermarks via `DatabaseInfo` (`Name`,`Version`,`RequestVersion`,`UpdateDateTime`,`Count`) — mirrored in Sync Request payload.

## Row counts

| DB | Product row count |
|----|-------------------|
| `Kaola_*.db` | **Unknown** (encrypted). GetDatas Product page used `PageSize=1354` with ~1354 JSON objects → **lower bound ~1354 products** in that sync page (`captured`, count only) |

## Conclusion for UI data source

Product list UI is consistent with **local encrypted SQLite + FreeSql**, refreshed by **Sync Request → GetDatas**, not with `Product/V2/Query` (never observed from Backstage).
