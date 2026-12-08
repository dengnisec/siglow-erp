# SIGLOW WMS 1.0.0-rc.1 — Installation

## Artifact naming

electron-builder `artifactName`:

```text
SIGLOW-WMS-${version}-${os}-${arch}.${ext}
```

Expected RC examples:

```text
SIGLOW-WMS-1.0.0-rc.1-win-x64.exe          (NSIS)
SIGLOW-WMS-1.0.0-rc.1-portable-x64.exe     (portable)
```

Product name / shortcut: **SIGLOW WMS**  
AppId: `com.siglow.wms`  
package.json version: **1.0.0-rc.1** (must match About screen `BUILD_INFO.appVersion`)

## Prerequisites

- Windows 10/11 x64
- No separate Node install required for end users
- Administrator rights may be required for NSIS install directory changes

## Install (NSIS)

1. Run the NSIS installer
2. Choose install directory (custom directory allowed)
3. Launch from Start Menu / Desktop shortcut **SIGLOW WMS**
4. First start creates production DB at:

```text
%APPDATA%\siglow-wms\wms.sqlite
```

(Actual folder name follows Electron `userData` for `com.siglow.wms` / product name.)

## Portable

Run the portable exe; data still uses Electron `userData` unless `WMS_DB_PATH` is set (support/debug only).

## Upgrade

1. Close SIGLOW WMS completely
2. Install newer RC/GA over existing install
3. On start, migrations apply append-only to the existing `userData` database
4. Stock quantities / revisions are not reset by migrations

## Uninstall / reinstall

- NSIS uninstall removes application files
- **userData database is typically retained** by Electron/Windows app data conventions — verify on the target machine before wiping `%APPDATA%`
- Reinstall + launch should reopen the same DB if userData was kept

## What is NOT in the installer

```text
Project data/wms-dev.sqlite
Test fixtures
Demo seed scripts output
Source maps as a support contract (not guaranteed shipped)
.env / tokens / secrets
ERP / Carrier / Packing expansion modules
```

## Build from source (maintainers)

```text
npm ci
npm run dist:rc
```

Outputs under `release/`.
