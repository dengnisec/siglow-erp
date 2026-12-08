import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProbeConfig } from "./config.js";
import { publicConfigView } from "./config.js";
import { probeRequest } from "./client.js";
import { fieldSummary, redactJson } from "./redact.js";

export const MAX_LIMIT = 10;

export interface ProbeCliOptions {
  dryRun: boolean;
  endpoint?: string;
  limit: number;
  redact: boolean;
  outputDir: string;
}

export function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.min(MAX_LIMIT, Math.floor(limit));
}

export async function runProbe(
  cfg: ProbeConfig,
  opts: ProbeCliOptions,
): Promise<{ exitCode: number; summary: Record<string, unknown> }> {
  const limit = clampLimit(opts.limit);
  const outDir = opts.outputDir;
  await mkdir(outDir, { recursive: true });

  const endpoints =
    opts.endpoint != null && opts.endpoint !== ""
      ? [opts.endpoint]
      : [
          "Api/User/V2/SignIn",
          "Api/Version/V1/Get",
          "Api/Product/V2/Query",
          "Api/SalesOrder/V1/Query",
          "Api/DeliveryNote/V2/Query",
          "Api/ProductStockReport/V1/Get",
        ];

  const results: Record<string, unknown>[] = [];
  let exitCode = 0;

  for (const endpoint of endpoints) {
    const body = buildBody(endpoint, cfg, limit);
    // SignIn requires Data-Signature; live signing stays BLOCKED until capture confirms timestamp/secret.
    const needsSign = endpoint.toLowerCase().includes("signin");
    const res = await probeRequest(cfg, {
      endpoint,
      body,
      dryRun: opts.dryRun,
      sign: needsSign && !opts.dryRun,
    });

    const payload = res.ok ? res.json : { error: res.error, status: res.status };
    const safe = opts.redact ? redactJson(payload) : payload;
    // Never persist secrets even if redact=false for structure debugging
    const diskSafe = redactJson(payload);

    const fileBase = endpoint.replace(/\//g, "_");
    await writeFile(
      path.join(outDir, `${fileBase}.json`),
      JSON.stringify(diskSafe, null, 2),
      "utf8",
    );
    await writeFile(
      path.join(outDir, `${fileBase}.summary.json`),
      JSON.stringify(fieldSummary(diskSafe), null, 2),
      "utf8",
    );

    results.push({
      endpoint,
      ok: res.ok,
      dryRun: res.dryRun,
      status: res.ok || res.status != null ? (res as { status?: number }).status : undefined,
      error: res.ok ? undefined : res.error,
      preview: safe,
    });

    if (!res.ok && !opts.dryRun) exitCode = 1;
  }

  const summary = {
    config: publicConfigView(cfg),
    dryRun: opts.dryRun,
    redact: opts.redact,
    limit,
    outputDir: outDir,
    wmsDatabaseTouched: false,
    results,
  };

  await writeFile(path.join(outDir, "probe-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  return { exitCode, summary };
}

function buildBody(endpoint: string, cfg: ProbeConfig, limit: number): Record<string, unknown> {
  const ep = endpoint.toLowerCase();
  if (ep.endsWith("signin")) {
    // Shape not capture-verified — dry-run only documents planned keys; live blocked by client.
    return {
      item: {
        account: cfg.account ? "[SET]" : "",
        jobNumber: cfg.jobNumber ? "[SET]" : "",
        passwordSet: Boolean(cfg.password),
      },
      note: "SignIn JSON field nesting is static/inferred — live signed calls BLOCKED",
    };
  }
  if (ep.includes("product/v2/query")) {
    return { limit, pageIndex: 1, pageSize: limit };
  }
  if (ep.includes("productstockreport")) {
    return { pageNumber: 1, pageSize: limit };
  }
  if (ep.includes("salesorder") || ep.includes("deliverynote")) {
    return { pageIndex: 1, pageSize: limit };
  }
  if (ep.includes("version")) {
    return {};
  }
  return { limit };
}
