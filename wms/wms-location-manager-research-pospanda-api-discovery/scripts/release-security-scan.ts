/**
 * Release 1.0 security audit — Electron hardening, renderer surface, IPC, secrets grep, CSV export guards.
 * Run: npx tsx scripts/release-security-scan.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

type Status = "PASS" | "FAIL" | "WARN";

interface Finding {
  id: string;
  status: Status;
  title: string;
  detail: string;
}

const findings: Finding[] = [];

function add(id: string, status: Status, title: string, detail: string): void {
  findings.push({ id, status, title, detail });
}

function readText(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

function walkFiles(
  dir: string,
  extensions: Set<string>,
  excludeDirs: Set<string>,
): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (excludeDirs.has(entry.name)) continue;
      out.push(...walkFiles(full, extensions, excludeDirs));
    } else if (extensions.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function rel(p: string): string {
  return path.relative(ROOT, p).replace(/\\/g, "/");
}

// ── 1. Electron webPreferences ──────────────────────────────────────────────

function checkElectronWebPreferences(): void {
  const mainPath = path.join(ROOT, "electron/main.ts");
  const text = readText(mainPath);
  const contextOk =
    /contextIsolation\s*:\s*true/.test(text) ||
    /contextIsolation\s*=\s*true/.test(text);
  const nodeOff =
    /nodeIntegration\s*:\s*false/.test(text) ||
    /nodeIntegration\s*=\s*false/.test(text);

  if (contextOk && nodeOff) {
    add(
      "electron-webprefs",
      "PASS",
      "Electron webPreferences hardened",
      "electron/main.ts: contextIsolation=true, nodeIntegration=false",
    );
  } else {
    const parts: string[] = [];
    if (!contextOk) parts.push("contextIsolation is not true");
    if (!nodeOff) parts.push("nodeIntegration is not false");
    add(
      "electron-webprefs",
      "FAIL",
      "Electron webPreferences not hardened",
      parts.join("; "),
    );
  }
}

// ── 2. Renderer-facing dangerous patterns ───────────────────────────────────

const RENDERER_DIRS = [
  path.join(ROOT, "src/ui"),
];
const RENDERER_FILES = [
  path.join(ROOT, "src/App.tsx"),
  path.join(ROOT, "src/main.tsx"),
];

const DANGEROUS_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "fs import", re: /from\s+['"]node:fs['"]|from\s+['"]fs['"]|require\s*\(\s*['"]fs['"]/ },
  { name: "better-sqlite3", re: /better-sqlite3/ },
  { name: "eval(", re: /\beval\s*\(/ },
  { name: "dangerouslySetInnerHTML", re: /dangerouslySetInnerHTML/ },
  { name: "innerHTML assignment", re: /\.innerHTML\s*=/ },
];

function scanRendererSurface(): void {
  const excludeDirs = new Set(["node_modules", "dist", "release"]);
  const extensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
  const files: string[] = [];

  for (const dir of RENDERER_DIRS) {
    files.push(...walkFiles(dir, extensions, excludeDirs));
  }
  for (const f of RENDERER_FILES) {
    if (fs.existsSync(f)) files.push(f);
  }

  const hits: Array<{ file: string; line: number; pattern: string; snippet: string }> = [];

  for (const file of files) {
    const lines = readText(file).split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const { name, re } of DANGEROUS_PATTERNS) {
        if (re.test(line)) {
          hits.push({
            file: rel(file),
            line: idx + 1,
            pattern: name,
            snippet: line.trim().slice(0, 120),
          });
        }
      }
    });
  }

  if (hits.length === 0) {
    add(
      "renderer-surface",
      "PASS",
      "No dangerous patterns in renderer UI",
      `Scanned ${files.length} files under src/ui and App/main entrypoints.`,
    );
    return;
  }

  const dangerouslySetInnerHtmlOnly = hits.every((h) => h.pattern === "dangerouslySetInnerHTML");
  const detail = hits
    .slice(0, 20)
    .map((h) => `${h.file}:${h.line} [${h.pattern}] ${h.snippet}`)
    .join("\n");

  if (dangerouslySetInnerHtmlOnly) {
    add(
      "renderer-surface",
      "WARN",
      "dangerouslySetInnerHTML in label preview (SVG barcodes)",
      `${hits.length} hit(s):\n${detail}\n\nSVG is generated internally for barcode/QR preview — review for untrusted HTML.`,
    );
  } else {
    add(
      "renderer-surface",
      "FAIL",
      "Dangerous patterns in renderer-facing code",
      `${hits.length} hit(s):\n${detail}`,
    );
  }
}

// ── 3. Preload IPC export surface ───────────────────────────────────────────

function scanPreloadIpc(): void {
  const preloadPath = path.join(ROOT, "electron/preload.ts");
  const text = readText(preloadPath);
  const apiMatch = text.match(/const api = \{([\s\S]*?)\n\};/);
  if (!apiMatch) {
    add("preload-ipc", "FAIL", "Could not parse preload api object", preloadPath);
    return;
  }

  const methodRe = /^\s{2}(\w+)\s*[:(]/gm;
  const methods: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = methodRe.exec(apiMatch[1]!)) !== null) {
    methods.push(m[1]!);
  }

  const wmsLocaleMethods = ["getSystemLocale"];
  const summary = [
    `wmsApi methods (${methods.length}):`,
    methods.join(", "),
    "",
    `wmsLocale methods (${wmsLocaleMethods.length}): ${wmsLocaleMethods.join(", ")}`,
  ].join("\n");

  add(
    "preload-ipc",
    "PASS",
    "Preload IPC surface enumerated",
    summary,
  );
}

// ── 4. Codebase grep: TODO/FIXME/secrets ────────────────────────────────────

const GREP_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "TODO", re: /\bTODO\b/gi },
  { label: "FIXME", re: /\bFIXME\b/gi },
  { label: "password", re: /\bpassword\b/gi },
  { label: "secret", re: /\bsecret\b/gi },
  { label: "apiKey", re: /\bapiKey\b/gi },
  { label: "token", re: /\btoken\b/gi },
];

const GREP_SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "release",
  "dist-electron",
  ".git",
]);
const GREP_SKIP_FILE_RE =
  /(?:^|[\\/])(?:tests?[\\/]|__tests__[\\/]|fixtures?[\\/]|\.test\.|\.spec\.|zh-CN\.ts|it-IT\.ts|RELEASE_1_0_SECURITY_FINDINGS\.md|release-security-scan\.ts|release-i18n-scan\.ts)/i;

function shouldGrepFile(filePath: string): boolean {
  const relPath = rel(filePath);
  if (GREP_SKIP_FILE_RE.test(relPath)) return false;
  const parts = relPath.split("/");
  return !parts.some((p) => GREP_SKIP_DIRS.has(p));
}

function grepCodebase(): void {
  const extensions = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".json",
    ".md",
    ".sql",
  ]);
  const allFiles = walkFiles(ROOT, extensions, GREP_SKIP_DIRS).filter(shouldGrepFile);

  const counts: Record<string, number> = {};
  const topHits: Record<string, Array<{ file: string; line: number; snippet: string }>> = {};

  for (const { label } of GREP_PATTERNS) {
    counts[label] = 0;
    topHits[label] = [];
  }

  for (const file of allFiles) {
    const lines = readText(file).split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const { label, re } of GREP_PATTERNS) {
        const copy = new RegExp(re.source, re.flags);
        if (!copy.test(line)) continue;

        // i18n / locale false positives for token/password/secret
        if (
          (label === "token" || label === "password" || label === "secret") &&
          (/\bt\(|useTranslation|i18n|locale|\.ts['"]\s*$/.test(line) ||
            /sessionToken|accessToken|csrfToken|cancelToken|draftLayoutId/.test(line) ||
            /Bearer|IPC|ipc|authToken/.test(line))
        ) {
          continue;
        }

        counts[label] = (counts[label] ?? 0) + 1;
        const hits = topHits[label]!;
        if (hits.length < 8) {
          hits.push({ file: rel(file), line: idx + 1, snippet: line.trim().slice(0, 100) });
        }
      }
    });
  }

  const lines: string[] = ["Pattern counts (excluding tests/fixtures/locale files):"];
  for (const { label } of GREP_PATTERNS) {
    lines.push(`  ${label}: ${counts[label] ?? 0}`);
    const hits = topHits[label] ?? [];
    if (hits.length > 0) {
      lines.push("  Top hits:");
      for (const h of hits) {
        lines.push(`    ${h.file}:${h.line} — ${h.snippet}`);
      }
    }
  }

  const todoCount = counts["TODO"] ?? 0;
  const fixmeCount = counts["FIXME"] ?? 0;
  const secretish =
    (counts["password"] ?? 0) + (counts["secret"] ?? 0) + (counts["apiKey"] ?? 0);

  let status: Status = "PASS";
  if (secretish > 5) status = "WARN";
  if (todoCount + fixmeCount > 200) status = "WARN";

  add("codebase-grep", status, "TODO/FIXME/secrets grep summary", lines.join("\n"));
}

// ── 5. escapeCsvField / formula injection ───────────────────────────────────

function checkCsvExportGuards(): void {
  const auditCsv = path.join(ROOT, "src/services/audit/auditCsv.ts");
  if (!fs.existsSync(auditCsv) || !readText(auditCsv).includes("export function escapeCsvField")) {
    add("csv-escape", "FAIL", "escapeCsvField not found", auditCsv);
    return;
  }

  const exportServices = walkFiles(path.join(ROOT, "src/services"), new Set([".ts"]), new Set()).filter(
    (f) => /export|csv|Csv/i.test(path.basename(f)) || readText(f).includes(".csv"),
  );

  const usingEscape: string[] = [];
  const missingEscape: string[] = [];

  for (const file of exportServices) {
    const text = readText(file);
    const writesCsv =
      /\.csv/.test(text) ||
      /text\/csv/.test(text) ||
      /escapeCsvField/.test(text) ||
      /buildAuditCsv/.test(text);
    if (!writesCsv) continue;
    if (/escapeCsvField|buildAuditCsv/.test(text)) {
      usingEscape.push(rel(file));
    } else if (/\.join\s*\(\s*["'],["']\s*\)/.test(text) || /writeFile.*csv/i.test(text)) {
      missingEscape.push(rel(file));
    }
  }

  const detail = [
    "escapeCsvField defined in src/services/audit/auditCsv.ts",
    `Services using escapeCsvField/buildAuditCsv (${usingEscape.length}):`,
    usingEscape.slice(0, 15).join(", ") + (usingEscape.length > 15 ? "…" : ""),
  ];
  if (missingEscape.length > 0) {
    detail.push("", `WARN — CSV writers without escapeCsvField (${missingEscape.length}):`);
    detail.push(missingEscape.join(", "));
  }

  add(
    "csv-escape",
    missingEscape.length > 0 ? "WARN" : "PASS",
    "CSV formula-injection guard (escapeCsvField)",
    detail.join("\n"),
  );
}

// ── Run & write report ──────────────────────────────────────────────────────

function writeReport(): void {
  const outPath = path.join(ROOT, "docs/RELEASE_1_0_SECURITY_FINDINGS.md");
  const pass = findings.filter((f) => f.status === "PASS").length;
  const fail = findings.filter((f) => f.status === "FAIL").length;
  const warn = findings.filter((f) => f.status === "WARN").length;
  const overall: Status = fail > 0 ? "FAIL" : warn > 0 ? "WARN" : "PASS";

  const md = [
    "# Release 1.0 Security Findings",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    `**Overall: ${overall}** (${pass} PASS, ${warn} WARN, ${fail} FAIL)`,
    "",
    "| ID | Status | Title |",
    "| --- | --- | --- |",
    ...findings.map((f) => `| ${f.id} | ${f.status} | ${f.title} |`),
    "",
    "## Details",
    "",
    ...findings.flatMap((f) => [
      `### ${f.id} — ${f.status}: ${f.title}`,
      "",
      "```text",
      f.detail,
      "```",
      "",
    ]),
  ].join("\n");

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, md, "utf8");
  console.log(`\nWrote ${rel(outPath)}`);
  console.log(`Overall: ${overall} (${pass} PASS, ${warn} WARN, ${fail} FAIL)\n`);
  for (const f of findings) {
    console.log(`[${f.status}] ${f.id}: ${f.title}`);
  }
  if (fail > 0) process.exitCode = 1;
}

checkElectronWebPreferences();
scanRendererSurface();
scanPreloadIpc();
grepCodebase();
checkCsvExportGuards();
writeReport();
