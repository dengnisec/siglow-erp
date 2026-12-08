import { chromium } from "playwright";

const baseUrl = process.env.SIGLOW_QA_BASE_URL || "http://127.0.0.1:8765";
const username = process.env.SIGLOW_QA_USERNAME || "packaged_admin";
const password = process.env.SIGLOW_QA_PASSWORD;
if (!password) throw new Error("SIGLOW_QA_PASSWORD is required");

const browser = await chromium.launch({
  headless: true,
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1600, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
const externalRequests = [];
page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("request", request => {
  if (!request.url().startsWith(baseUrl) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) {
    externalRequests.push(request.url());
  }
});

try {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "安全登录" }).click();
  await page.locator(".shell").waitFor();
  await page.evaluate(() => { window.location.hash = "system-control"; });
  await page.getByRole("heading", { name: "本机数据与完整备份" }).waitFor();
  await page.getByText("离线关闭", { exact: true }).waitFor();

  const createResponse = page.waitForResponse(response =>
    response.url().includes("/api/v1/offline/backups/") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "立即创建完整备份" }).click();
  const response = await createResponse;
  if (response.status() !== 201) throw new Error(`backup create failed: ${response.status()}`);
  const created = await response.json();
  await page.getByText(created.name, { exact: true }).waitFor();

  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载副本" }).first().click();
  const download = await downloadEvent;
  if (download.suggestedFilename() !== created.name) {
    throw new Error(`unexpected backup filename: ${download.suggestedFilename()}`);
  }
  if (consoleErrors.length || externalRequests.length) {
    throw new Error(JSON.stringify({ consoleErrors, externalRequests }, null, 2));
  }
  console.log(JSON.stringify({
    stage: "offline-backup-ui-complete",
    backup: created.name,
    size: created.size,
    downloaded: download.suggestedFilename(),
    externalRequests: 0,
  }));
} finally {
  await browser.close();
}
