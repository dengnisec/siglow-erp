# POSPanda Security Risks (discovery audit)

**Policy:** report locations and risk only — **do not copy plaintext secrets into git docs**.

| Finding | Location (report only) | Risk | Recommendation |
|---------|------------------------|------|----------------|
| SMTP password in NLog mail target | `C:\Program Files\PandaBackstage\PandaBackstage\NLog.config` and `C:\Program Files\PandaPos\PandaPos\NLog.config` (`smtpPassword` attribute) | Critical — credential on disk, also emails error logs that may include Account/DeviceId/message | Rotate Gmail app password; remove plaintext from config; stop shipping vendor NLog mail target in shared images |
| Trace logging to SQLite including Account + DeviceId + full Message | same NLog.config → `Logs/NLog.db`; also `%LocalAppData%\PandaBackstage\Logs\NLog.db` | High — tokens/PII may land in Message if client logs HTTP | Restrict log level; redact; exclude NLog.db from backups/shares |
| DeviceId in info logs | e.g. `PandaPos\Logs\Info\...\info.txt` | Medium — device fingerprint | Redact in any shared evidence; probe redacts device ids |
| Account name in client settings | `%LocalAppData%\PandaBackstage\settings.json`, `PandaPos\settings.json` | Low–Medium | Do not commit settings.json |
| Encrypted local business DB | `%LocalAppData%\PandaBackstage\Database\Kaola_*.db` | High if key leaked | Do not copy DBs into git; treat as customer data |
| Debug SQL API | `Api/Debug/V1/SqlExecution` | Critical if reachable with auth | Permanently deny in probe/adapter |
| TLS validation / cert pinning | Not confirmed in this pass | Unknown | Verify before production adapter; do not disable TLS |
| Fiddler MITM capability on workstation | Local Fiddler install | Expected for capture lab | Do not commit raw SAZ; redact exports |
| Raw SAZ in git | None found in workspace | N/A currently | Keep ban |
| Samples in repo | `docs/integrations/pospanda/samples-redacted/` | Must stay redacted | CI/review: no tokens/cookies/passwords |
| Probe env secrets | `POSPANDA_*` env vars | High if logged | Probe redacts; never write `.env` to git |

## Probe / docs controls

- Default `redact=true`, `dry-run=true`
- Token/password never written to output JSON
- Allowlist blocks write endpoints and SqlExecution
- This research does not connect to WMS formal DB writers
