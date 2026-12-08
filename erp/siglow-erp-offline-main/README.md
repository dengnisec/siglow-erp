# SIGLOW ERP Offline

SIGLOW ERP is a Windows x64, single-computer ERP and warehouse application. This repository contains the complete buildable source snapshot for release `2026.11.30.1`.

## Repository contents

- `backend/`: Django REST API, migrations, business logic and automated tests.
- `frontend/`: React/TypeScript desktop UI source and localization resources.
- `desktop/`: offline launcher, runtime policy, PyInstaller and Inno Setup build definitions.
- `qa/`: browser-based route, backup and business-closure acceptance scripts.
- `docs/`: installation, release and acceptance documents.

Business databases, uploaded media, credentials, tokens, mail, imported spreadsheets, logs, caches, generated executables and dependency folders are intentionally excluded. They are runtime data, not source code.

## Supported scope

- Windows 10/11 x64
- Single user on one computer
- Local SQLite data storage
- Offline operation; ECB, IMAP, SMTP and SDI network paths are blocked in the offline runtime

## Development setup

Prerequisites: Python 3.12, Node.js 20+, npm and PowerShell 5.1+.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\backend\requirements.txt
Push-Location .\frontend
npm ci
npm run build
Pop-Location
```

Run backend tests:

```powershell
$env:DJANGO_SETTINGS_MODULE = "config.settings"
.\.venv\Scripts\python.exe .\backend\manage.py test
```

Build the offline desktop bundle:

```powershell
.\desktop\build.ps1 -Python (Resolve-Path .\.venv\Scripts\python.exe)
```

Inno Setup 6 is required only for producing the installer from `desktop/siglow_erp_offline.iss`.

## Configuration and data

The offline runtime stores data under `%LOCALAPPDATA%\SIGLOW-ERP\data`. Optional local read-only integrations use `PRODUCT_HUB_DB` and `PANDA_SQLITE_PATH`; see `.env.example`. Never commit real databases or credentials.

## Acceptance evidence

See `docs/OFFLINE_ACCEPTANCE_REPORT_20261130.md`. The delivered release passed 340 backend tests, five desktop runtime tests, a 60-route sweep and end-to-end business closure in the recorded acceptance environment.

## Security

Report suspected credential exposure privately to the repository owner. Do not add production databases, customer files, access tokens or private keys to Git.

## License

Proprietary. See `LICENSE`.
