# WMS 1.0.0-rc.1 Pilot Delivery Package

Frozen baseline commit: `f29909a68933a3b5a980192228d37eb2b6d1480d`  
Branch: `release/wms-1.0-readiness` (frozen; bugfixes → `release/1.0.x`)

## Artifacts

| File | Path | Size | SHA256 |
|------|------|------|--------|
| NSIS Installer | `D:\CursorProjects\wms-location-manager\release\SIGLOW-WMS-1.0.0-rc.1-win-x64.exe` | 92.43 MB (96,922,702 bytes) | `940ED3DB7D2FAB8BD39F0F51FA96B443AED2F8BFA41C1A5C70D06640660505DD` |
| Portable | `D:\CursorProjects\wms-location-manager\release\SIGLOW-WMS-1.0.0-rc.1-portable-x64.exe` | 92.21 MB (96,692,776 bytes) | `39763D08BEB748BDB85289371E9A0F718091CF12B90967868588BD026AF9CDF5` |

`release/` is gitignored; keep artifacts on the build machine / distribution share.

## Runtime versions

| Component | Version |
|-----------|---------|
| App | 1.0.0-rc.1 |
| Electron | 35.7.5 |
| Node (build host) | v22.22.0 |
| better-sqlite3 | 12.11.1 |
| SQLite (via better-sqlite3) | 3.53.2 |

## Package content checks

| Check | Result |
|-------|--------|
| Electron main (`SIGLOW WMS.exe`) | Present |
| `resources/app.asar` (frontend + main build) | Present |
| `better_sqlite3.node` (asarUnpack) | Present |
| tests / docs / scripts in asar | Absent |
| `.env` / demo `*.sqlite` / perf seeds | Absent |

## Install verification (executed)

1. Silent NSIS install → `C:\Users\Administrator\AppData\Local\SIGLOW-WMS-Pilot-Install`
2. Launch → production DB at `%APPDATA%\wms-location-manager\wms.sqlite`
3. Migrations auto-applied: **43** → last `043_warehouse_reports_core`
4. Close / relaunch → marker data persisted
5. Silent uninstall → application removed; **database retained** under `%APPDATA%\wms-location-manager\`

## Deliverable for warehouse staff

**Yes** — install `SIGLOW-WMS-1.0.0-rc.1-win-x64.exe` (or portable equivalent) on Windows x64.  
Collect feedback only via `docs/WMS_1_0_PILOT_ISSUE_TRACKER.md` (Pilot Issues).
