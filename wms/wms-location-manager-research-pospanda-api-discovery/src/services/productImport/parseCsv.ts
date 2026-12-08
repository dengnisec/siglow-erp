import { ValidationError } from "../../db/validation.js";
import { MAX_PRODUCT_IMPORT_ROWS } from "./importConstants.js";
import type { ParsedProductRow } from "./importTypes.js";

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function detectDelimiter(headerLine: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i]!;
    if (ch === '"') {
      if (inQuotes && headerLine[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) {
      if (ch === ",") commas += 1;
      if (ch === ";") semis += 1;
    }
  }
  return semis > commas ? ";" : ",";
}

/** RFC4180-ish CSV line parser with quote escaping. */
export function parseCsvLine(line: string, delimiter: "," | ";"): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      cells.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells;
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return normalized.split("\n").filter((line, idx, arr) => {
    // Keep empty mid-file lines as potential empty rows; drop trailing blank.
    if (idx === arr.length - 1 && line.trim() === "") return false;
    return true;
  });
}

export function parseProductCsv(content: string): {
  headers: string[];
  rows: ParsedProductRow[];
} {
  const text = stripBom(content);
  const lines = splitLines(text);
  if (lines.length === 0 || lines.every((l) => l.trim() === "")) {
    throw new ValidationError("EMPTY_FILE");
  }

  const delimiter = detectDelimiter(lines[0]!);
  const headers = parseCsvLine(lines[0]!, delimiter).map((h) => h.trim());
  if (headers.length === 0 || headers.every((h) => h === "")) {
    throw new ValidationError("EMPTY_FILE");
  }

  // Deduplicate empty header names
  const used = new Map<string, number>();
  const uniqueHeaders = headers.map((h, i) => {
    const base = h === "" ? `Column_${i + 1}` : h;
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_PRODUCT_IMPORT_ROWS) {
    throw new ValidationError("TOO_MANY_ROWS");
  }

  const rows: ParsedProductRow[] = [];
  for (let i = 0; i < dataLines.length; i += 1) {
    const line = dataLines[i]!;
    if (line.trim() === "") continue;
    const cells = parseCsvLine(line, delimiter);
    const record: Record<string, string> = {};
    for (let c = 0; c < uniqueHeaders.length; c += 1) {
      record[uniqueHeaders[c]!] = (cells[c] ?? "").trim();
    }
    // Excel-style: header row 1, first data row 2
    rows.push({ rowNumber: i + 2, cells: record });
  }

  if (rows.length === 0) {
    throw new ValidationError("EMPTY_FILE");
  }

  return { headers: uniqueHeaders, rows };
}
