const path = require("node:path");
const { pathToFileURL } = require("node:url");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createServerFixture } = require("./isolated-server.cjs");

const bavly = "Бавлинский мукомольный комбинат";
const samara = "Торговый дом Шихобалова";
const vladimir = "ВКХП «Мукомол»";
async function main() {
  const server = await createServerFixture();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await server.start();
    const localFile = pathToFileURL(path.resolve(__dirname, "../dist/index.html")).href;
    for (const [url, width] of [[server.url, 1440], [server.url, 375], [localFile, 375]]) {
      const offline = url === localFile;
      const page = await browser.newPage({ viewport: { width, height: 1000 }, offline });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const catalogue = offline ? null : page.waitForResponse(r => r.url().endsWith("/api/catalog") && r.ok());
      await page.goto(url);
      if (catalogue) await catalogue;
      const names = page.locator("article h3");
      const expected = async (...list) => assert.deepEqual(await names.allTextContents(), list);
      async function reset() {
        await page.locator('button[type="reset"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#volume-error").hidden &&
          document.querySelectorAll("article").length === 3 &&
          document.querySelector("#count").textContent === "3"
        );
      }
      await page.locator("#city").fill("Казань");
      await expected(samara, bavly);
      await page.locator("#volume").fill("19,99");
      await expected(bavly, samara);
      await page.locator("#include-unknown").check();
      await expected(bavly, vladimir, samara);
      await page.locator("#volume").fill("20");
      await expected(samara, bavly, vladimir);
      await page.locator("#sort").selectOption("minimum");
      await expected(bavly, samara, vladimir);
      await page.locator("#sort").selectOption("name");
      await expected(bavly, vladimir, samara);
      await page.locator("#volume").fill("-2");
      assert.ok(await page.locator("#volume-error").isVisible());
      await reset();
      assert.equal(await page.locator("#city").inputValue(), "");
      assert.equal(await page.locator("#volume").inputValue(), "");
      assert.equal(await page.locator("#include-unknown").isChecked(), false);
      assert.equal(await page.locator("#sort").inputValue(), "recommended");
      assert.equal(await page.locator("#volume-error").isVisible(), false);
      await page.locator("#category").selectOption("Ржаная мука");
      await expected(vladimir);
      await page.locator("#city").fill("Пермь");
      await expected();
      assert.ok((await page.locator("#cards").innerText()).trim().length > 5);
      await reset();
      await page.locator("#query").fill("  ОБДИРНАЯ ");
      await expected(vladimir);
      await reset();
      await page.locator("#city").fill("Казань");
      await page.locator("#volume").fill("2,5");
      await page.locator("#category").selectOption("Пшеничная мука");
      await expected(bavly, samara);
      const visibleReasons = await page.locator("article .reasons").allTextContents();
      assert.match(visibleReasons[0], /России/);
      assert.match(visibleReasons[1], /Казань/);
      assert.match(visibleReasons[1], /20/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
      if (width === 1440 && process.argv[2]) await page.screenshot({ path: process.argv[2], fullPage: true });
      console.log("PASS", width, offline ? "file://" : "Python API", "search, free destination, uncertain routes, decimal size, reasons, ranking, sort, reset, no results and validation");
      await page.close();
    }
  } finally {
    await browser.close();
    await server.dispose();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
