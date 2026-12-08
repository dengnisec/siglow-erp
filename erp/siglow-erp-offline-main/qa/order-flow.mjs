import { chromium } from "playwright";

const baseUrl = process.env.SIGLOW_QA_URL || "http://127.0.0.1:8765/";
const username = process.env.SIGLOW_QA_USERNAME || "packaged_admin";
const password = process.env.SIGLOW_QA_PASSWORD;

if (!password) throw new Error("SIGLOW_QA_PASSWORD is required");

const browser = await chromium.launch({
  headless: true,
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.setDefaultTimeout(5000);
page.on("pageerror", (error) => console.error("PAGE_ERROR", error));
page.on("console", (message) => {
  if (message.type() === "error") console.error("BROWSER_CONSOLE", message.text(), JSON.stringify(message.location()));
});
page.on("response", async (response) => {
  if (response.request().method() === "POST" && response.url().includes("/sales-orders/")) {
    console.log("ORDER_POST", response.status(), response.url());
  }
  if (response.request().method() === "POST" && response.url().includes("/picking-lists/")) {
    let body = "";
    try { body = await response.text(); } catch {}
    console.log("PICKING_POST", response.status(), response.url(), body.slice(0, 1200));
  }
  if (response.status() >= 400) {
    let body = "";
    try { body = await response.text(); } catch {}
    console.error("HTTP_ERROR", response.request().method(), response.status(), response.url(), body.slice(0, 800));
  }
});
page.on("request", (request) => {
  if (request.method() === "POST" && request.url().includes("/picking-lists/")) {
    console.log("PICKING_REQUEST", request.url(), request.postData() || "");
  }
});

try {
  console.log(JSON.stringify({ stage: "open-login" }));
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByLabel("\u7528\u6237\u540d").fill(username);
  await page.getByLabel("\u5bc6\u7801").fill(password);
  await page.getByRole("button", { name: "\u5b89\u5168\u767b\u5f55" }).click();
  await page.waitForTimeout(500);

  console.log(JSON.stringify({ stage: "open-orders" }));
  await page.evaluate(() => { location.hash = "orders"; });
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "\u65b0\u5efa\u8ba2\u5355" }).click();
  console.log(JSON.stringify({ stage: "order-dialog-open" }));

  console.log(JSON.stringify({
    stage: "dialog-buttons",
    labels: await page.locator(".modal button").allTextContents(),
  }));
  const customerButton = page.locator(".modal .smart-select-trigger").first();
  console.log(JSON.stringify({
    stage: "customer-button-ready",
    count: await customerButton.count(),
    visible: await customerButton.isVisible(),
    box: await customerButton.boundingBox(),
  }));
  await customerButton.click();
  await page.waitForTimeout(250);

  const body = await page.locator("body").innerText();
  const result = {
    stage: "customer-picker-open",
    hasCustomer: body.includes("Offline Acceptance Customer SRL"),
    hasSearchPlaceholder: body.includes("\u5ba2\u6237\u4ee3\u7801"),
    viewportWidth: await page.evaluate(() => innerWidth),
    documentWidth: await page.evaluate(() => document.documentElement.scrollWidth),
  };
  console.log(JSON.stringify(result));
  if (!result.hasCustomer) throw new Error("Acceptance customer is not visible in customer picker");
  if (result.documentWidth > result.viewportWidth) throw new Error("Customer picker causes horizontal page shift");

  const orderNumber = await page.locator(".order-create-form input").first().inputValue();
  await page.locator(".smart-select-options button", { hasText: "Offline Acceptance Customer SRL" }).click();
  await page.locator(".order-create-form .form-actions button.primary").click();
  await page.locator(".product-multi-trigger").click();
  await page.locator(".product-multi-list button", { hasText: "QA-ITEM-001" }).click();
  await page.locator(".product-multi-panel footer button.primary").click();
  await page.locator(".order-create-form .form-actions button.primary").click();
  await page.locator(".order-review").waitFor();

  console.log(JSON.stringify({
    stage: "order-review",
    orderNumber,
    hasCustomer: (await page.locator(".order-review").innerText()).includes("Offline Acceptance Customer SRL"),
    hasProduct: (await page.locator(".order-review").innerText()).includes("QA-SKU-001"),
  }));
  await page.locator(".order-create-form .form-actions button.primary").evaluate((button) => button.click());
  await page.locator(".order-create-form").waitFor({ state: "detached" });
  await page.waitForTimeout(500);
  const pageText = await page.locator("body").innerText();
  console.log(JSON.stringify({
    stage: "order-created",
    orderNumber,
    visibleInWorkbench: pageText.includes(orderNumber),
  }));
  if (!pageText.includes(orderNumber)) throw new Error(`Created order ${orderNumber} is not visible in workbench`);
  await page.locator(".order-main-row", { hasText: orderNumber }).click();
  await page.locator(".order-detail-head h3", { hasText: orderNumber }).waitFor();

  await page.locator(".order-detail-actions button.primary").first().click();
  await page.locator(".order-action-form").waitFor();
  await page.locator(".order-action-form .form-actions button.primary").click();
  await page.locator(".order-action-form").waitFor({ state: "detached" });
  await page.waitForTimeout(500);
  const detailText = await page.locator(".order-detail-pane").innerText();
  console.log(JSON.stringify({
    stage: "order-confirmed",
    orderNumber,
    hasConfirmedStatus: detailText.includes("\u5df2\u786e\u8ba4"),
    nextActionIsAllocation: detailText.includes("\u5206\u914d\u5e93\u5b58"),
  }));
  if (!detailText.includes("\u5df2\u786e\u8ba4")) throw new Error(`Order ${orderNumber} was not confirmed`);

  async function chooseMainWarehouse() {
    const select = page.locator(".order-action-form select").first();
    const options = await select.locator("option").evaluateAll((nodes) =>
      nodes.map((node) => ({ value: node.value, text: node.textContent || "" })),
    );
    const main = options.find((option) => option.text.includes("MAIN"));
    if (!main) throw new Error("MAIN warehouse is not available in order action");
    await select.selectOption(main.value);
  }

  await page.locator(".order-detail-actions button.primary").first().click();
  await page.locator(".order-action-form").waitFor();
  await chooseMainWarehouse();
  await page.locator(".order-action-form .form-actions button.primary").click();
  await page.locator(".order-action-form").waitFor({ state: "detached" });
  await page.waitForTimeout(400);
  console.log(JSON.stringify({ stage: "inventory-allocated", orderNumber }));
  await page.locator(".order-main-row", { hasText: orderNumber }).click();
  await page.locator(".order-detail-head h3", { hasText: orderNumber }).waitFor();

  await page.locator(".order-detail-actions button.primary").first().click();
  await page.locator(".order-action-form").waitFor();
  await chooseMainWarehouse();
  const pickingInput = page.locator(".order-action-form input").first();
  await pickingInput.waitFor();
  const pickingNumber = await pickingInput.inputValue();
  await page.locator(".order-action-form .form-actions button.primary").click();
  await page.locator(".order-action-form").waitFor({ state: "detached" });
  await page.waitForTimeout(400);
  console.log(JSON.stringify({ stage: "picking-created", orderNumber, pickingNumber }));

  await page.locator(".order-detail-actions button.primary").first().click();
  await page.locator(".picking-detail-page").waitFor();
  const pickingText = await page.locator(".picking-detail-page").innerText();
  console.log(JSON.stringify({
    stage: "picking-focus-opened",
    pickingNumber,
    correctPicking: pickingText.includes(pickingNumber),
  }));
  if (!pickingText.includes(pickingNumber)) throw new Error(`Picking focus did not open ${pickingNumber}`);

  await page.locator(".picking-detail-head .actions button.primary").click();
  await page.locator(".pill.picking-in_progress").waitFor();
  await page.locator(".picking-line-table button", { hasText: "\u626b\u7801\u6b64\u5546\u54c1" }).click();
  const scanner = page.locator(".picking-scanner");
  await scanner.waitFor();
  await scanner.locator("input").nth(1).fill("QA-SKU-001");
  await scanner.locator("input").nth(2).fill("1");
  await scanner.locator("button.primary").click();
  await page.locator(".picking-order-summary", { hasText: "1 / 1" }).waitFor();
  console.log(JSON.stringify({ stage: "picking-scanned", pickingNumber }));
  await page.locator(".picking-detail-head .actions button.primary").click();
  await page.locator(".picking-complete-modal").waitFor();
  const ddtNumber = await page.locator(".picking-complete-modal input").first().inputValue();
  await page.locator(".picking-complete-modal .form-actions button.primary").click();
  await page.locator(".picking-complete-modal").waitFor({ state: "detached" });
  console.log(JSON.stringify({ stage: "picking-completed", pickingNumber, ddtNumber }));
} catch (error) {
  await page.screenshot({ path: "order-flow-failure.png", fullPage: true });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
