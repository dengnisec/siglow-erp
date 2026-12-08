import { chromium } from "playwright";

const baseUrl = process.env.SIGLOW_QA_BASE_URL || "http://127.0.0.1:8765";
const username = process.env.SIGLOW_QA_USERNAME || "packaged_admin";
const password = process.env.SIGLOW_QA_PASSWORD;
if (!password) throw new Error("SIGLOW_QA_PASSWORD is required");

const routes = [
  "dashboard", "goals", "email-inbox", "email-outbound", "email-templates", "email-accounts",
  "quotations", "contracts", "commercial-invoices", "orders", "imports", "proformas", "sales-returns", "price-lists", "credit-control", "promotions",
  "picking", "delivery", "picking-waves", "packing-lists", "inventory", "inventory-counts", "inventory-transfers", "inventory-holds", "aging", "warehouse-scanner", "storage-bins", "warehouse-analytics", "label-printing", "warehouse-planning",
  "procurement-flow", "replenishment", "purchases", "inbound", "landed-costs", "factory-inventory",
  "invoices", "credit-notes", "receivables", "payables", "cashbook", "general-ledger", "bank-reconciliation", "customer-statements", "exchange-rates", "commissions", "fixed-assets",
  "products", "product-image-matching", "categories", "commercial-master-data", "customers", "suppliers",
  "reports", "approvals", "alerts", "audit", "user-roles", "integrations", "system-control",
];

const browser = await chromium.launch({
  headless: true,
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const consoleErrors = [];
const responseErrors = [];
const externalRequests = [];
let currentRoute = "login";
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push({ route: currentRoute, text: message.text() });
});
page.on("response", (response) => {
  if (response.status() >= 400) responseErrors.push({ route: currentRoute, status: response.status(), url: response.url() });
});
page.on("request", (request) => {
  if (!request.url().startsWith(baseUrl) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) {
    externalRequests.push(request.url());
  }
});

const failures = [];
try {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "安全登录" }).click();
  await page.locator(".shell").waitFor();

  for (const route of routes) {
    currentRoute = route;
    await page.evaluate((value) => { window.location.hash = value; }, route);
    await page.waitForTimeout(150);
    await page.locator(".route-page-shell").waitFor();
    await page.waitForFunction(() => !document.querySelector(".route-is-loading"), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(100);
    const state = await page.evaluate(() => ({
      text: (document.querySelector(".route-page-shell")?.textContent || "").trim(),
      width: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      fatal: document.body.textContent?.includes("Failed to fetch dynamically imported module") || false,
    }));
    if (!state.text || state.fatal || state.width > state.viewport + 2) failures.push({ route, ...state });
    console.log(JSON.stringify({ route, textLength: state.text.length, pageWidth: state.width, viewport: state.viewport }));
  }
} finally {
  await browser.close();
}

if (consoleErrors.length || responseErrors.length || externalRequests.length || failures.length) {
  throw new Error(JSON.stringify({ failures, consoleErrors, responseErrors, externalRequests }, null, 2));
}
console.log(JSON.stringify({ stage: "route-sweep-complete", routes: routes.length, consoleErrors: 0, responseErrors: 0, externalRequests: 0 }));
