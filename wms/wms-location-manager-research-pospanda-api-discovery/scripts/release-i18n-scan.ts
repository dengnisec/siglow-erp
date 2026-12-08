/**
 * Release 1.0 i18n audit — locale key parity, hardcoded strings in UI.
 * Run: npx tsx scripts/release-i18n-scan.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zhCN } from "../src/i18n/locales/zh-CN.js";
import { itIT } from "../src/i18n/locales/it-IT.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function collectLeafKeys(obj: unknown, prefix = ""): string[] {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return prefix ? [prefix] : [];
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function rel(p: string): string {
  return path.relative(ROOT, p).replace(/\\/g, "/");
}

function walkUiFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkUiFiles(full));
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Extract string literals from source (best effort, skips comments). */
function extractStringLiterals(source: string): Array<{ value: string; line: number }> {
  const withoutBlockComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const lines = withoutBlockComments.split(/\r?\n/);
  const results: Array<{ value: string; line: number }> = [];
  const strRe = /(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g;

  lines.forEach((line, idx) => {
    const noLineComment = line.replace(/\/\/.*$/, "");
    let m: RegExpExecArray | null;
    while ((m = strRe.exec(noLineComment)) !== null) {
      const raw = m[2] ?? "";
      const unescaped = raw.replace(/\\(.)/g, "$1");
      if (unescaped.length >= 2) {
        results.push({ value: unescaped, line: idx + 1 });
      }
    }
  });
  return results;
}

const CHINESE_RE = /[\u4e00-\u9fff]/;
const ITALIAN_WORDS_RE =
  /\b(magazzino|ubicazione|ubicazioni|prelievo|inventario|inventari|spedizione|impostazioni|salva|annulla|elimina|modifica|cerca|filtro|periodo|report|magazzin)\b/i;

function scanHardcodedUiStrings(): {
  chinese: Array<{ file: string; line: number; value: string }>;
  italian: Array<{ file: string; line: number; value: string }>;
} {
  const uiDir = path.join(ROOT, "src/ui");
  const chinese: Array<{ file: string; line: number; value: string }> = [];
  const italian: Array<{ file: string; line: number; value: string }> = [];

  for (const file of walkUiFiles(uiDir)) {
    const source = fs.readFileSync(file, "utf8");
    // Skip files that are mostly i18n plumbing
    if (file.includes("i18n")) continue;

    for (const { value, line } of extractStringLiterals(source)) {
      // Skip import paths, class names, CSS, test ids, translation keys
      if (/^[\w./@-]+$/.test(value)) continue;
      if (/^t\(|useTranslation|i18n/.test(value)) continue;
      if (value.startsWith("data-") || value.startsWith("aria-")) continue;

      if (CHINESE_RE.test(value)) {
        chinese.push({ file: rel(file), line, value: value.slice(0, 80) });
      }
      if (ITALIAN_WORDS_RE.test(value) && !CHINESE_RE.test(value)) {
        italian.push({ file: rel(file), line, value: value.slice(0, 80) });
      }
    }
  }

  return { chinese, italian };
}

// ── Compare locales ─────────────────────────────────────────────────────────

const zhKeys = new Set(collectLeafKeys(zhCN));
const itKeys = new Set(collectLeafKeys(itIT));

const missingInIt = [...zhKeys].filter((k) => !itKeys.has(k)).sort();
const missingInZh = [...itKeys].filter((k) => !zhKeys.has(k)).sort();

const { chinese, italian } = scanHardcodedUiStrings();

const report = {
  generatedAt: new Date().toISOString(),
  localeParity: {
    zhCNKeyCount: zhKeys.size,
    itITKeyCount: itKeys.size,
    missingInItIT: missingInIt,
    missingInZhCN: missingInZh,
    missingInItITCount: missingInIt.length,
    missingInZhCNCount: missingInZh.length,
  },
  hardcodedUiStrings: {
    chineseLiteralCount: chinese.length,
    chineseLiterals: chinese.slice(0, 50),
    italianLiteralCount: italian.length,
    italianLiterals: italian.slice(0, 50),
  },
  summary: {
    parityOk: missingInIt.length === 0 && missingInZh.length === 0,
    hardcodedChineseOk: chinese.length === 0,
  },
};

const outPath = path.join(ROOT, "docs/release-1.0-i18n-scan.json");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

console.log(`Wrote ${rel(outPath)}\n`);
console.log(`zh-CN keys: ${zhKeys.size}, it-IT keys: ${itKeys.size}`);
console.log(`Missing in it-IT: ${missingInIt.length}`);
if (missingInIt.length > 0) {
  console.log("  " + missingInIt.slice(0, 20).join("\n  "));
  if (missingInIt.length > 20) console.log(`  … and ${missingInIt.length - 20} more`);
}
console.log(`Missing in zh-CN: ${missingInZh.length}`);
if (missingInZh.length > 0) {
  console.log("  " + missingInZh.slice(0, 20).join("\n  "));
  if (missingInZh.length > 20) console.log(`  … and ${missingInZh.length - 20} more`);
}
console.log(`\nHardcoded Chinese in src/ui: ${chinese.length} literal(s)`);
for (const h of chinese.slice(0, 10)) {
  console.log(`  ${h.file}:${h.line} "${h.value}"`);
}
console.log(`Hardcoded Italian-ish in src/ui: ${italian.length} literal(s)`);
for (const h of italian.slice(0, 5)) {
  console.log(`  ${h.file}:${h.line} "${h.value}"`);
}

if (missingInIt.length > 0 || missingInZh.length > 0) {
  process.exitCode = 1;
}
