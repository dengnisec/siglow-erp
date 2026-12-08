# Sync Name Catalog (`Api/Sync/V1/Request`)

**Evidence:** `captured request` / `captured response` from `POSPanda_Full_API.saz` + `EntityName` enum from `KaolaStd.Models.dll` (`static assembly`).

## Protocol role (runtime confirmed)

```text
SignIn
  → POST /Stage/Api/Sync/V1/Request   (version handshake / dirty check)
  → POST /Stage/Api/Sync/V1/GetDatas  (download entity pages when dirty)
  → Local SQLCipher SQLite (Kaola_*.db)
  → Product UI (local FreeSql queries)
```

`Sync/V1/Request` does **not** return product rows. It returns updated `DatabaseInfo`-shaped items for entities whose server version differs. Actual product JSON arrives in **`Sync/V1/GetDatas`** with `Entity = Name`.

## Capture summary

| Item | Value | Tag |
|------|-------|-----|
| Sessions `Sync/V1/Request` | 3 (`0001`, `0008`, `0016`) | captured |
| Client `Version` (envelope) | `1.8.6.1` (all 3) | captured |
| Names per request | 31 integer `Data[].Name` values | captured |
| Request item shape | `DatabaseInfo`: `Name`,`Priority`,`UpdateMode`,`RequestVersion`,`Version`,`IsChildDatabase`,`VarietyCount`,`Count` (+ Account on wire) | captured + static |
| Response gzip | **Yes** | captured |
| Response `Info` | `Level`,`IsSuccess`,`HasWarning`,`Details` | captured |
| Response `Data` | `list` — often **empty**; session `0016` returned **3** dirty entities | captured |
| Response contains URL | **No** (in these sessions) | captured |
| Response contains version | **Yes** (`Version`,`RequestVersion` on items) | captured |
| Cursor / checkpoint | **No** on Request response; paging is on **GetDatas** (`PageNumber`,`PageSize`,`UpdateDateTime`,`Version`) | captured |
| Module identifier | Integer `Name` / `Entity` = `EntityName` enum | static + captured |

### Dirty entities observed (session `0016`)

| Name | EntityName | Then GetDatas? |
|------|------------|----------------|
| 1000 | **Product** | Yes — `0018`, `Data` JSON array string ~1.1MB, ~1354 objects (`PageSize=1354`) |
| 1001 | **ProductStock** | Requested in `0017` — `Data` empty string |
| 1006 | **ProductModel** | Yes — `0017`, `Data` string ~364KB |

## Name catalog

`Likely module` only where `EntityName` enum cross-proves the integer.  
`Contains business data` refers to **GetDatas** follow-up, not Request response body.

| Name | Request payload (per item) | Response shape (Request) | Observed after UI | Likely module | Confidence | Contains business data | Incremental capable | Runtime confirmed |
|------|----------------------------|--------------------------|-------------------|---------------|------------|------------------------|---------------------|-------------------|
| 2 | DatabaseInfo stub + local Version | empty or dirty DatabaseInfo list | After SignIn / sync refresh | TicketPaymentMethod | **high** (EntityName) | via GetDatas if dirty | yes (Version/UpdateDateTime) | Request yes; GetDatas not in sample for 2 |
| 1000 | same | dirty in `0016` | After SignIn / sync | **Product** | **high** | **yes** (GetDatas JSON array with product fields) | **yes** | **yes** |
| 1001 | same | dirty in `0016` | After SignIn / sync | ProductStock | **high** | empty in sample GetDatas | yes | Request yes; GetDatas empty |
| 1002 | same | not in dirty list this capture | bundled in Request | ProductCategory | **high** | not in this capture | yes | Request yes |
| 1003 | same | not dirty | bundled | ReplenishItem | **high** | no in capture | yes | Request yes |
| 1004 | same | not dirty | bundled | ProductTaxType | **high** | no | yes | Request yes |
| 1005 | same | not dirty | bundled | ProductImage | **high** | no | yes | Request yes |
| 1006 | same | dirty in `0016` | After SignIn / sync | ProductModel | **high** | yes (GetDatas string payload) | yes | **yes** |
| 1007 | same | not dirty | bundled | ProductAttribute | **high** | no | yes | Request yes |
| 1008 | same | not dirty | bundled | ProductPrice | **high** | no | yes | Request yes |
| 1010 | same | not dirty | bundled | ProductPromotion | **high** | no | yes | Request yes |
| 1011 | same | not dirty | bundled | ProductLot | **high** | no | yes | Request yes |
| 1012 | same | not dirty | bundled | CategoryPromotion | **high** | no | yes | Request yes |
| 1100 | same | not dirty | bundled | Employee | **high** | no | yes | Request yes |
| 1300 | same | not dirty | bundled | Customer | **high** | no | yes | Request yes |
| 1301 | same | not dirty | bundled | CustomerCategory | **high** | no | yes | Request yes |
| 1302 | same | not dirty | bundled | CustomerExtesion | **high** | no | yes | Request yes |
| 1400 | same | not dirty | bundled | Position | **high** | no | yes | Request yes |
| 1401 | same | not dirty | bundled | PositionCategory | **high** | no | yes | Request yes |
| 1500 | same | not dirty | bundled | Supplier | **high** | no | yes | Request yes |
| 1510 | same | not dirty | bundled | DeviceBrand | **high** | no | yes | Request yes |
| 1520 | same | not dirty | bundled | DeviceModel | **high** | no | yes | Request yes |
| 1601 | same | not dirty | bundled | SellPriceMarginRule | **high** | no | yes | Request yes |
| 1602 | same | not dirty | bundled | SellPriceDecimalRule | **high** | no | yes | Request yes |
| 1603 | same | not dirty | bundled | CustomerPointRule | **high** | no | yes | Request yes |
| 1700 | same | not dirty | bundled | GeneralSetting | **high** | no | yes | Request yes |
| 1701 | same | not dirty | bundled | PrintLabelTemplate | **high** | no | yes | Request yes |
| 1702 | same | not dirty | bundled | SharedSetting | **high** | no | yes | Request yes |
| 1801 | same | not dirty | bundled | InvoiceCustomer | **high** | no | yes | Request yes |
| 1901 | same | not dirty | bundled | PDMedia | **high** | no | yes | Request yes |
| 2001 | same | not dirty | bundled | PosQuickMenu | **high** | no | yes | Request yes |

Each Name was requested **3 times** (once per Sync Request session).

## GetDatas (download stage)

| Field | Observation |
|-------|-------------|
| Path | `Api/Sync/V1/GetDatas` |
| Request | `Data[]`: `Entity`,`PageNumber`,`PageSize`,`Version`,`UpdateDateTime` |
| Response | gzip JSON: `Info` + `Data[]` of `{ Entity, Data }` where `Data` is often a **JSON string** (array/text), not nested object |
| Product (1000) | Runtime confirmed large JSON array string; object count matches `PageSize` |
| Incremental | Client sends prior `Version` + `UpdateDateTime`; server returns page payload |

## UI action note

Exact UI click labels were not tagged in SAZ metadata. Sessions occur at start of capture sequence with SignIn — treat as **post-SignIn / automatic sync**, not product-list button (`runtime confirmed` timing; UI label **unverified**).
