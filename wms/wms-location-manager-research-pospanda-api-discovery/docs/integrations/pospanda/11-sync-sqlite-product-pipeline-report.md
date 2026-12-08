# Phase 1.2b Evidence Report — Sync + Local Cache Product Pipeline

**Branch:** `research/pospanda-api-discovery`  
**Constraints honored:** no live writes, no WMS changes, no production sync, no Adapter implementation, no DB files in Git.

## Product Query status update (not a Phase 1 blocker)

| Endpoint | static_confirmed | runtime_not_observed | not_required_for_v1 |
|----------|------------------|----------------------|---------------------|
| `Api/Product/V2/Query` | **Yes** (Models.dll string) | **Yes** (Backstage UI traversal + SAZs) | **Yes** |
| `Api/Product/V2/QueryPagination` | **No path in assemblies** (absent) / previously mis-sought | **Yes** | **Yes** |

Do **not** treat either as a Phase 1 gate.

## Target conclusions

### 1. 商品列表是否来自本地 SQLite？

**Yes (high confidence).**  
Encrypted `Kaola_{account}.db` under `%LocalAppData%\PandaBackstage\Database\`, FreeSql (`KaolaStd.Sqlite`), UI grid settings reference Product columns, Sync downloads Product entity into client cache. **No** Backstage capture of `Product/V2/Query`.

### 2. Sync/V1/Request 是否负责商品增量同步？

**Partially — it is the dirty/version handshake, not the payload download.**  
Request sends per-entity local `Version`; response lists dirty `Name`s. **Product bytes arrive via `Sync/V1/GetDatas`** when `Entity=1000`.

### 3. 哪个 Sync Name 对应 Product？

**`Name` / `Entity` = `1000` = `EntityName.Product`** (`static assembly` enum + `captured` GetDatas).

### 4. 是否能通过官方 Sync 获取商品？

**Yes, via official Stage Sync APIs already used by the client:**  
`Sync/V1/Request` + `Sync/V1/GetDatas` (Entity 1000). Still subject to auth/signature BLOCKED for *our* live probe — but the **vendor client path is proven**.

### 5. 若不能，是否需要厂商提供正式商品 API？

**Not required for v1** if Sync GetDatas can be reused under a licensed integration agreement.  
Optional: ask vendor for documented Sync entity contract / OpenAPI if Sync payload format is unstable.  
`Product/V2/Query` is **not** required for Backstage-parity v1.

### 6. Product Query 是否仅为旧版/其他客户端接口？

**Plausible / unverified.** Path exists in Models strings but **not** invoked by current PandaDev.Backstage in extensive captures → treat as legacy or other-app surface (`inferred` for “legacy”, `runtime_not_observed` for Backstage).

### 7. 第一版 Adapter 商品来源应选择？

**Recommended: Sync API (`Request` + `GetDatas` Entity 1000)** as primary design target (after signature/auth unblocked or vendor-assisted read channel).  

| Option | Verdict |
|--------|---------|
| Sync API | **Preferred for v1 design** |
| 官方厂商独立商品 API | Optional if Sync denied/unstable |
| 本地 SQLite 只读兜底 | Lab/emergency only — encrypted, key risk, not multi-machine source of truth |
| 暂缓商品同步 | Acceptable interim if auth remains BLOCKED |

## Artifacts

| File | Purpose |
|------|---------|
| `docs/integrations/pospanda/sync-name-catalog.md` | Name catalog + protocol |
| `docs/integrations/pospanda/10-local-sqlite-cache.md` | DB paths / encryption / likely schema |
| This report | Conclusions |

## Non-goals confirmed

- No write endpoints called  
- No WMS schema/inventory changes  
- No production sync started  
- No raw SAZ / Kaola DB / secrets committed  
