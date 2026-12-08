/** Variants a scanner may emit for the same barcode / location / EAN. */
export function scanValueCandidates(raw: string): string[] {
  const trimmed = raw.trim().replace(/\u001d/g, "");
  if (!trimmed) return [];
  const out: string[] = [];
  const add = (value: string) => {
    const t = value.trim();
    if (t && !out.includes(t)) out.push(t);
  };
  add(trimmed);
  add(trimmed.replace(/[-\s_]/g, ""));

  const gtin =
    /\(01\)(\d{13,14})/.exec(trimmed)?.[1] ??
    /^01(\d{14})$/.exec(trimmed)?.[1] ??
    null;
  if (gtin) {
    add(gtin);
    if (gtin.length === 14 && gtin.startsWith("0")) add(gtin.slice(1));
  }

  if (/^\d+$/.test(trimmed) && trimmed.startsWith("0") && trimmed.length > 8) {
    add(trimmed.replace(/^0+/, ""));
  }
  if (/^\d{12}$/.test(trimmed)) add(`0${trimmed}`);
  if (/^0\d{12}$/.test(trimmed)) add(trimmed.slice(1));
  return out;
}
