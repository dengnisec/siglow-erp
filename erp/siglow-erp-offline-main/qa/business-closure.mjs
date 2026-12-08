const baseUrl = process.env.SIGLOW_QA_BASE_URL || "http://127.0.0.1:8765";
const username = process.env.SIGLOW_QA_USERNAME || "packaged_admin";
const password = process.env.SIGLOW_QA_PASSWORD;
const ddtNumber = process.env.SIGLOW_QA_DDT_NUMBER;

if (!password) throw new Error("SIGLOW_QA_PASSWORD is required");
if (!ddtNumber) throw new Error("SIGLOW_QA_DDT_NUMBER is required");

async function raw(path, options = {}) {
  const response = await fetch(`${baseUrl}/api/v1${path}`, options);
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("json") ? await response.json() : new Uint8Array(await response.arrayBuffer());
  if (!response.ok) throw new Error(`${options.method || "GET"} ${path} -> ${response.status}: ${JSON.stringify(body)}`);
  return { response, body };
}

const login = await raw("/auth/token/", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username, password }),
});
const token = login.body.token;
const headers = { Authorization: `Token ${token}`, "Content-Type": "application/json" };

async function api(path, options = {}) {
  return (await raw(path, { ...options, headers: { ...headers, ...(options.headers || {}) } })).body;
}
function rows(value) { return Array.isArray(value) ? value : value.results || []; }
function today() { return new Date().toISOString().slice(0, 10); }

const notes = rows(await api("/delivery-notes/"));
let note = notes.find((item) => item.number === ddtNumber);
if (!note) throw new Error(`DDT not found: ${ddtNumber}`);

let carriers = rows(await api("/carriers/"));
let carrier = carriers.find((item) => item.code === "QA-CARRIER-001");
if (!carrier) {
  carrier = await api("/carriers/", {
    method: "POST",
    body: JSON.stringify({
      code: "QA-CARRIER-001",
      name: "Offline QA Carrier",
      default_currency: "EUR",
      payment_terms_days: 30,
      active: true,
    }),
  });
}

if (note.status === "draft") {
  note = await api(`/delivery-notes/${note.id}/`, {
    method: "PATCH",
    body: JSON.stringify({
      carrier_account: carrier.id,
      tracking_number: `QA-TRACK-${note.id}`,
      shipping_address: "Via Offline QA 1, Milano, Italia",
    }),
  });
}
console.log(JSON.stringify({ stage: "ddt-transport-ready", ddtNumber, carrier: carrier.code }));

let packing = rows(await api("/packing-lists/")).find((item) => item.delivery_note === note.id);
if (!packing) {
  packing = await api(`/delivery-notes/${note.id}/create-packing-list/`, {
    method: "POST",
    body: JSON.stringify({ number: `PL-${ddtNumber}`, issue_date: today() }),
  });
}
if (packing.status === "draft") {
  const packingLine = packing.lines[0];
  packing = await api(`/packing-lists/${packing.id}/`, {
    method: "PATCH",
    body: JSON.stringify({
      lines: [{
        id: packingLine.id,
        carton_count: 1,
        net_weight_kg: "1.000",
        gross_weight_kg: "1.200",
        dimensions_cm: "50x40x30",
      }],
      cartons: [{
        carton_number: `QA-CARTON-${packing.id}-1`,
        sscc: "",
        pallet_number: "",
        net_weight_kg: "1.000",
        gross_weight_kg: "1.200",
        length_cm: "50",
        width_cm: "40",
        height_cm: "30",
        label_printed: false,
        items: [{ packing_line: packingLine.id, quantity: packingLine.quantity }],
      }],
    }),
  });
  packing = await api(`/packing-lists/${packing.id}/finalize/`, { method: "POST", body: "{}" });
}
const packingPdf = await raw(`/packing-lists/${packing.id}/download-pdf/`, { headers: { Authorization: `Token ${token}` } });
if (String.fromCharCode(...packingPdf.body.slice(0, 4)) !== "%PDF") throw new Error("Packing PDF signature invalid");
console.log(JSON.stringify({ stage: "packing-finalized", number: packing.number, totalVolume: packing.total_volume }));

if (note.status === "draft") {
  note = await api(`/delivery-notes/${note.id}/ship/`, { method: "POST", body: "{}" });
}
if (note.tracking_status !== "delivered") {
  await api(`/delivery-notes/${note.id}/tracking-events/`, {
    method: "POST",
    body: JSON.stringify({
      status: "delivered",
      event_at: new Date().toISOString(),
      location: "Milano",
      description: "Offline acceptance delivery",
    }),
  });
}
note = await api(`/delivery-notes/${note.id}/`);
if (note.status !== "shipped" || note.tracking_status !== "delivered") throw new Error("Shipment closure status mismatch");
console.log(JSON.stringify({ stage: "delivery-closed", status: note.status, tracking: note.tracking_status }));

const order = await api(`/sales-orders/${note.order}/`);
const orderLine = order.lines.find((item) => item.id === note.lines[0].order_line);
let customer = await api(`/customers/${order.customer}/`);
if (!customer.billing_address) {
  customer = await api(`/customers/${customer.id}/`, {
    method: "PATCH",
    body: JSON.stringify({ billing_address: "Via Offline QA 1, Milano, Italia" }),
  });
}
const invoiceNumber = `QA-INV-${note.id}`;
let invoice = rows(await api("/sales-invoices/")).find((item) => item.number === invoiceNumber);
if (!invoice) {
  invoice = await api("/sales-invoices/", {
    method: "POST",
    body: JSON.stringify({
      number: invoiceNumber,
      customer: order.customer,
      order: order.id,
      delivery_note: note.id,
      invoice_date: today(),
      due_date: today(),
      currency: order.currency || "EUR",
      exchange_rate_to_eur: order.currency === "EUR" ? "1" : order.exchange_rate_to_eur,
      notes: "Offline full acceptance",
      lines: [{
        order_line: orderLine.id,
        delivery_note_line: note.lines[0].id,
        product: orderLine.product,
        description: orderLine.description || orderLine.product_name,
        quantity: note.lines[0].remaining_to_invoice,
        unit_price: orderLine.unit_price,
        discount_percent: orderLine.discount_percent || "0",
        vat_rate: orderLine.vat_rate,
      }],
    }),
  });
}
if (invoice.status === "draft" && !invoice.reviewed_by) {
  invoice = await api(`/sales-invoices/${invoice.id}/review/`, { method: "POST", body: JSON.stringify({ review_note: "Offline acceptance review" }) });
}
if (invoice.status === "draft") {
  invoice = await api(`/sales-invoices/${invoice.id}/issue/`, { method: "POST", body: "{}" });
}
for (const [kind, magic] of [["pdf", "%PDF"], ["xlsx", "PK"]]) {
  const artifact = await raw(`/sales-invoices/${invoice.id}/download-${kind}/`, { headers: { Authorization: `Token ${token}` } });
  const prefix = new TextDecoder().decode(artifact.body.slice(0, magic.length));
  if (prefix !== magic) throw new Error(`${kind} signature invalid: ${JSON.stringify(prefix)}`);
}
const sdiResponse = await fetch(`${baseUrl}/api/v1/sales-invoices/${invoice.id}/download-fatturapa-xml/`, {
  headers: { Authorization: `Token ${token}` },
});
const sdiBody = await sdiResponse.json();
if (sdiResponse.status !== 409 || !JSON.stringify(sdiBody).includes("SDI")) {
  throw new Error(`Unconfigured SDI was not safely blocked: ${sdiResponse.status} ${JSON.stringify(sdiBody)}`);
}
console.log(JSON.stringify({ stage: "sdi-offline-guard", status: sdiResponse.status }));
console.log(JSON.stringify({ stage: "invoice-issued", number: invoice.number, total: invoice.total }));

let receipt = rows(await api("/payment-receipts/")).find((item) => item.number === `QA-RCPT-${note.id}`);
if (!receipt) {
  const paymentAmount = Number(invoice.total).toFixed(2);
  receipt = await api("/payment-receipts/", {
    method: "POST",
    body: JSON.stringify({
      number: `QA-RCPT-${note.id}`,
      customer: order.customer,
      order: order.id,
      payment_date: today(),
      amount: paymentAmount,
      currency: invoice.currency,
      method: "bank",
      reference: `QA-BANK-${note.id}`,
      notes: "Offline acceptance payment",
      allocations: [{ invoice: invoice.id, amount: paymentAmount }],
    }),
  });
}
invoice = await api(`/sales-invoices/${invoice.id}/`);
if (invoice.status !== "paid" || Number(invoice.outstanding_amount) !== 0) throw new Error("Invoice payment closure failed");
console.log(JSON.stringify({
  stage: "business-closure-complete",
  ddt: note.number,
  packing: packing.number,
  invoice: invoice.number,
  receipt: receipt.number,
  invoiceStatus: invoice.status,
  outstanding: invoice.outstanding_amount,
}));
