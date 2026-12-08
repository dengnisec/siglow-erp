import path from "node:path";
import { loadConfigFromEnv } from "./config.js";
import { clampLimit, runProbe, type ProbeCliOptions } from "./probe.js";

function parseArgs(argv: string[]): ProbeCliOptions {
  let dryRun = true;
  let redact = true;
  let limit = 10;
  let endpoint: string | undefined;
  let outputDir = path.join(process.cwd(), "tmp", "pospanda-probe");

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--no-dry-run") dryRun = false;
    else if (a === "--redact") redact = true;
    else if (a === "--no-redact") redact = false;
    else if (a === "--endpoint") endpoint = argv[++i];
    else if (a.startsWith("--endpoint=")) endpoint = a.slice("--endpoint=".length);
    else if (a === "--limit") limit = Number(argv[++i]);
    else if (a.startsWith("--limit=")) limit = Number(a.slice("--limit=".length));
    else if (a === "--output") outputDir = argv[++i] ?? outputDir;
    else if (a.startsWith("--output=")) outputDir = a.slice("--output=".length);
    else if (a === "--help" || a === "-h") {
      printHelp();
      process.exit(0);
    }
  }

  return {
    dryRun,
    redact,
    limit: clampLimit(limit),
    ...(endpoint !== undefined ? { endpoint } : {}),
    outputDir,
  };
}

function printHelp(): void {
  console.log(`pospanda-probe — read-only discovery probe

Options:
  --dry-run          Plan calls only (default)
  --no-dry-run       Attempt live HTTP (signed calls still BLOCKED)
  --endpoint PATH    Single Api/... path
  --limit N          Max 10 (default 10)
  --redact           Redact output (default)
  --no-redact        Disable console redact (disk still redacts secrets)
  --output DIR       Output directory

Env: POSPANDA_BASE_URL POSPANDA_ACCOUNT POSPANDA_JOB_NUMBER POSPANDA_PASSWORD
     POSPANDA_DEVICE_ID POSPANDA_CLIENT_APP_ID
`);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const cfg = loadConfigFromEnv();
  const { exitCode, summary } = await runProbe(cfg, opts);
  console.log(JSON.stringify(summary, null, 2));
  process.exit(exitCode);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(msg.replace(/password|token|secret/gi, "[REDACTED]"));
  process.exit(1);
});
