# Source delivery manifest

Delivery date: 2026-12-01  
Release baseline: `2026.11.30.1`  
Target repository: private GitHub repository `siglow-erp-offline`

## Included

- Complete backend application source, migrations, templates and tests.
- Complete frontend React/TypeScript source, public assets, scripts and locked npm dependencies.
- Desktop launcher, runtime, tests and build definitions.
- QA automation source and locked npm dependencies.
- Release, installation and acceptance documentation.
- Portable example configuration and repository hygiene rules.

## Deliberately excluded

- SQLite databases and all runtime business data.
- Uploaded product images, attachments, email receipts and imported spreadsheets.
- Credentials, tokens, private keys and environment files.
- `node_modules`, virtual environments, caches and generated build output.
- Screenshots, test-install directories and temporary acceptance datasets.
- Backup copies such as `*.pre-*`; the authoritative current source is included.

These exclusions do not remove application source or build definitions. They prevent disclosure of data and machine-specific artifacts.
