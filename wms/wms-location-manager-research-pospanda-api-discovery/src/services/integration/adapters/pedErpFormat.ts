/**
 * PED / ERP outbound export layout (1-based columns):
 *  1  EAN (codigobarras)
 *  6  quantity (cant.)
 *  8  customer (client)
 * 10  ship date (data)
 *
 * One file = one sales order; order id/no come from the file name (e.g. PED2608160111.xls).
 */

export type PedCell = string | number | boolean | Date | null | undefined;

const HEADER_ALIASES = {
  barcode: new Set(["codigobarras", "ean", "barcode", "ean_code"]),
  quantity: new Set(["cant.", "cant", "cantidad", "quantity", "qty", "qta"]),
  customer: new Set(["client", "cliente", "customer", "customer_name"]),
  shipDate: new Set(["data", "date", "ship_date", "required_ship_date", "data_spedizione"]),
  position: new Set(["posizione.", "posizione", "position", "pos"]),
  address: new Set(["indirizzo", "address", "ship_address"]),
  description: new Set(["nombre", "name", "description", "desc"]),
} as const;

function cellToString(value: PedCell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    // Keep integer barcodes/qty as whole numbers (avoid 5.0 → "5.0" issues later).
    return Number.isInteger(value) ? String(value) : String(value);
  }
  return String(value).trim();
}

function normalizeHeader(value: PedCell): string {
  return cellToString(value).toLowerCase();
}

function isHeaderRow(cells: PedCell[]): boolean {
  const first = normalizeHeader(cells[0]);
  return HEADER_ALIASES.barcode.has(first);
}

function findCol(headers: string[], aliases: Set<string>, fallbackIndex: number): number {
  const idx = headers.findIndex((h) => aliases.has(h));
  return idx >= 0 ? idx : fallbackIndex;
}

/** True when the sheet looks like a PED ERP export (by header names or fixed column layout). */
export function isPedErpSheet(matrix: PedCell[][]): boolean {
  const header = matrix.find((row) => row.some((c) => cellToString(c) !== ""));
  if (!header) return false;
  const names = header.map(normalizeHeader);
  const hasBarcode = names.some((h) => HEADER_ALIASES.barcode.has(h));
  const hasQty = names.some((h) => HEADER_ALIASES.quantity.has(h));
  const hasClient = names.some((h) => HEADER_ALIASES.customer.has(h));
  if (hasBarcode && hasQty && hasClient) return true;
  // Positional fallback: col1 EAN-like, col6 numeric qty — used when headers are blank/localized oddly.
  return hasBarcode && names.length >= 8;
}

export function orderIdFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/i, "").trim();
  return base || fileName;
}

/** Normalize ERP dates like `2026/08/16`, `16/08/2026`, Excel serials already stringified. */
export function normalizePedDate(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const iso = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/.exec(value);
  if (iso) {
    return `${iso[1]}-${iso[2]!.padStart(2, "0")}-${iso[3]!.padStart(2, "0")}`;
  }
  const dmy = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(value);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
  }
  return value;
}

/**
 * Converts a PED worksheet matrix into siglow-sales-order-v1 row records
 * (so the existing FolderCsv validator/normalizer can reuse them).
 */
export function mapPedMatrixToSiglowRows(
  matrix: PedCell[][],
  fileName: string,
): Array<Record<string, string>> {
  const orderId = orderIdFromFileName(fileName);
  let headers: string[] | null = null;
  const col = {
    barcode: 0,
    quantity: 5,
    customer: 7,
    shipDate: 9,
    position: 6,
    address: 8,
    description: 1,
  };

  const out: Array<Record<string, string>> = [];
  let lineNo = 0;

  for (const rawRow of matrix) {
    if (!rawRow || !rawRow.some((c) => cellToString(c) !== "")) continue;

    if (isHeaderRow(rawRow)) {
      headers = rawRow.map(normalizeHeader);
      col.barcode = findCol(headers, HEADER_ALIASES.barcode, 0);
      col.quantity = findCol(headers, HEADER_ALIASES.quantity, 5);
      col.customer = findCol(headers, HEADER_ALIASES.customer, 7);
      col.shipDate = findCol(headers, HEADER_ALIASES.shipDate, 9);
      col.position = findCol(headers, HEADER_ALIASES.position, 6);
      col.address = findCol(headers, HEADER_ALIASES.address, 8);
      col.description = findCol(headers, HEADER_ALIASES.description, 1);
      continue;
    }

    // Skip junk before the first header.
    if (!headers) continue;

    const barcode = cellToString(rawRow[col.barcode]);
    const quantity = cellToString(rawRow[col.quantity]);
    if (!barcode && !quantity) continue;

    lineNo += 1;
    const customer = cellToString(rawRow[col.customer]);
    const shipDate = normalizePedDate(cellToString(rawRow[col.shipDate])) ?? "";
    const position = cellToString(rawRow[col.position]);
    const address = cellToString(rawRow[col.address]);
    const description = cellToString(rawRow[col.description]);

    out.push({
      order_id: orderId,
      order_no: orderId,
      revision: "1",
      status: "open",
      order_date: shipDate,
      required_ship_date: shipDate,
      warehouse_code: "",
      customer_code: "",
      customer_name: customer,
      ship_name: customer,
      ship_address1: address,
      ship_address2: "",
      ship_city: "",
      ship_postcode: "",
      ship_province: "",
      ship_country: "",
      ship_phone: "",
      ship_email: "",
      notes: "",
      line_id: barcode || `L${lineNo}`,
      line_no: String(lineNo),
      product_reference: position,
      barcode,
      description,
      quantity,
      uom: "PCS",
      schema_version: "siglow-sales-order-v1",
    });
  }

  return out;
}
