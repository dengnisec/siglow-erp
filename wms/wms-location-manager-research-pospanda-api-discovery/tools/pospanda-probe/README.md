# POSPanda read-only probe

Independent discovery tool. Does **not** write WMS databases or call POSPanda write APIs.

```bash
cd tools/pospanda-probe
npm install
npm test
npm run typecheck
npm run lint
npm run build
npm run probe -- --dry-run --limit 5 --output ./tmp/out
```

Credentials via environment only (see `.env.example`). Never commit `.env`.
