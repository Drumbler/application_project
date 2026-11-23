const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createServerFixture } = require("./isolated-server.cjs");

async function run() {
  const server = await createServerFixture();
  let browser;
  try {
    await server.start();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    const requests = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (req.url().endsWith("/api/site-import")) requests.push(req.postDataJSON()); });
    await page.goto(server.url);
    const modes = await (await fetch(server.url + "/api/site-modes")).json();
    const panel = page.locator("#site-panel");
    await panel.locator("summary").click();
    await page.locator("#site-demo").click();
    assert.deepEqual((await page.locator("#site-urls").inputValue()).trim().split(/\s+/), modes.demoUrls);
    await page.locator("#site-mode").selectOption("rules");
    const start = page.locator("#site-start");
    const reports = page.locator("#site-results li");
    const skipped = page.locator('#site-results li[data-status="skipped"]');
    await start.click();
    await skipped.waitFor();
    await page.locator('#site-results li[data-status="added"]').waitFor();
    assert.equal(await reports.count(), modes.demoUrls.length);
    assert.ok((await skipped.innerText()).trim().length > 15);
    const count = requests.length;
    const retry = page.waitForResponse(r => r.url().endsWith("/api/site-import"));
    await skipped.locator(".site-retry").click();
    const replay = await (await retry).json();
    assert.equal(replay.status, "skipped");
    assert.ok(replay.reason.trim());
    assert.equal(requests.length, count + 1);
    assert.equal(await reports.count(), modes.demoUrls.length);
    await skipped.locator(".site-retry").waitFor();
    if (process.argv[2]) await panel.screenshot({ path: process.argv[2] });
    const records = (await (await fetch(server.url + "/api/catalog")).json()).suppliers;
    const supplier = records.find(record => record.offers?.some(offer => offer.originType === "site"));
    assert.ok(supplier);
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: supplier.name, exact: true }) });
    await card.waitFor();
    const link = card.locator('a[href*="/api/site-demo"]').first();
    const relative = await link.getAttribute("href");
    const source = await fetch(new URL(relative, server.url));
    assert.ok(source.ok && source.headers.get("content-type").includes("text/html"));
    await page.setViewportSize({ width: 375, height: 812 });
    await start.click();
    await page.locator('#site-results li[data-status="unchanged"]').waitFor();
    await skipped.waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.reload();
    await card.waitFor();
    await panel.locator("summary").click();
    await page.locator("#site-report-title").filter({ hasText: /истори/i }).waitFor();
    assert.ok(await skipped.first().locator(".site-retry").isVisible());
    assert.deepEqual(errors, []);
    console.log("PASS demo URLs, one status per URL, skip reason, retry, unchanged replay, sample provenance, reload and 375px layout");
  } finally {
    await browser?.close();
    await server.dispose();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
