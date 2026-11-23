const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createServerFixture } = require("./isolated-server.cjs");

async function run() {
  const server = await createServerFixture();
  let browser;
  try {
    await server.start();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    let commits = 0;
    page.on("request", request => { if (request.url().endsWith("/api/commit")) commits++; });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.url);
    await page.locator("#import-panel > summary").click();
    const readFile = async (name, buffer) => {
      const ready = page.waitForResponse(response => response.url().includes("/api/read"));
      await page.locator("#import-file").setInputFiles({ name, mimeType: "application/octet-stream", buffer });
      assert.ok((await ready).ok());
    };
    const clickApi = async (id, route) => {
      const response = page.waitForResponse(item => item.url().endsWith(route));
      await page.locator(id).click();
      return (await response).json();
    };
    const column = index => page.locator('[data-column="' + index + '"]');
    const visibleSelects = page.locator("[data-column]:visible");
    const summary = page.locator("#mapping-summary");
    const problems = page.locator("#mapping-problems");
    const unmatched = page.locator("#mapping-unmatched");
    const toggle = page.locator("#mapping-toggle");
    const preview = page.locator("#import-preview");
    const autoPreview = async action => {
      const next = page.waitForResponse(response => response.url().endsWith("/api/preview"));
      await action();
      const result = await (await next).json();
      await preview.waitFor({ state: "visible" });
      return result.counts;
    };
    const demo = await fs.readFile(path.resolve(__dirname, "../dist/example-price.csv"));
    assert.equal((await autoPreview(() => readFile("example-price.csv", demo))).added, 2);
    assert.match(await summary.innerText(), /8\s*(?:из|\/)\s*8/i);
    assert.equal(await visibleSelects.count(), 0);
    await toggle.click();
    assert.equal(await visibleSelects.count(), 8);
    assert.equal(await column(0).inputValue(), "company");
    await toggle.click();
    assert.equal(await visibleSelects.count(), 0);
    assert.equal(commits, 0);
    const database = await (await fetch(server.url + "/api/catalog")).json();
    assert.equal(database.suppliers.some(record => record.name === "Учебная мельница"), false);
    if (process.argv[3]) await page.locator("#import-panel").screenshot({ path: process.argv[3] });
    const ambiguous = Buffer.from("Компания;Товар;Категория;Цена;Цена;Единица\nПекарня QA;Мука рисовая;Рисовая мука;55;95;кг", "utf8");
    await autoPreview(() => readFile("two-prices.csv", ambiguous));
    await page.waitForFunction(() => document.querySelectorAll("#mapping-unresolved [data-column]").length === 2);
    assert.equal(await column(3).inputValue(), "");
    assert.equal(await column(4).inputValue(), "");
    assert.equal(await visibleSelects.count(), 2);
    const csv = Buffer.from("Компания;Товар;Категория;Цена;Единица;Код клиента\nПекарня QA;Мука рисовая;Рисовая мука;55;кг;X001", "utf8");
    assert.equal((await autoPreview(() => readFile("local.csv", csv))).added, 1);
    assert.match(await summary.innerText(), /не распознано\D*1\s*(?:из|\/)\s*6/i);
    assert.match(await unmatched.innerText(), /Код клиента/);
    assert.equal(await visibleSelects.count(), 1);
    assert.ok(await column(5).isVisible());
    assert.equal(await column(5).inputValue(), "");
    assert.match(await page.locator("#commit-omissions").innerText(), /Код клиента \(колонка 6\)/);
    await autoPreview(() => column(5).selectOption("skip"));
    assert.equal(await visibleSelects.count(), 0);
    assert.match(await summary.innerText(), /Пропущено\D*1/i);
    assert.equal(commits, 0);
    assert.equal((await clickApi("#confirm-import", "/api/commit")).counts.added, 1);
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("О компании").addRow(["Контакты"]);
    workbook.addWorksheet("Опт").addRows([
      ["Вес, кг", "Название организации для проверки", "Товар", "Категория", "Город", "Цена", "Единица", "Минимум, т"],
      [25, "Учебная мельница", "Мука пшеничная", "Пшеничная мука", "Казань", 1250, "упаковка", 1],
      ["", "Учебная мельница", "Мука ржаная", "Ржаная мука", "Уфа", 30000, "т", 5],
      [25, "", "Мука пшеничная", "Пшеничная мука", "Казань", 750, "упаковка", 1]
    ]);
    await readFile("qa.xlsx", Buffer.from(await workbook.xlsx.writeBuffer()));
    await page.locator("#import-sheet").selectOption("1");
    await column(1).waitFor({ state: "visible" });
    assert.match(await problems.innerText(), /поставщик/i);
    assert.equal(await preview.isVisible(), false);
    assert.equal(await column(2).isVisible(), false);
    await column(1).selectOption("product");
    assert.match(await problems.innerText(), /товар/i);
    assert.equal(await preview.isVisible(), false);
    if (!(await column(1).isVisible())) await toggle.click();
    const fixed = await autoPreview(() => column(1).selectOption("company"));
    assert.equal(fixed.added, 2);
    assert.equal(fixed.invalid, 1);
    if (!(await column(0).isVisible())) await toggle.click();
    await autoPreview(() => column(0).selectOption("packKg"));
    if (!(await column(4).isVisible())) await toggle.click();
    await autoPreview(() => column(4).selectOption("city"));
    if (!(await column(7).isVisible())) await toggle.click();
    await autoPreview(() => column(7).selectOption("minTonnes"));
    assert.equal(commits, 1);
    await page.locator("#import-results").waitFor({ state: "visible" });
    if (process.argv[2]) await page.locator("#import-panel").screenshot({ path: process.argv[2] });
    assert.equal((await clickApi("#confirm-import", "/api/commit")).counts.added, 2);
    await page.reload();
    const supplier = page.locator("article").filter({ has: page.getByRole("heading", { name: "Учебная мельница", exact: true }) });
    await page.locator("#query").fill("Учебная мельница");
    await page.locator("#category").selectOption("Ржаная мука");
    await page.locator("#city").fill("Уфа");
    await supplier.waitFor();
    await page.locator("#city").fill("Казань");
    await supplier.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator("#import-panel > summary").click();
    await autoPreview(() => readFile("mobile.csv", csv));
    assert.equal(await visibleSelects.count(), 1);
    assert.ok(await column(5).isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const ragged = Buffer.from("Компания;Товар\nНеобычная;Мука овсяная;Овсяная мука", "utf8");
    await readFile("without-heading.csv", ragged);
    await column(2).waitFor({ state: "visible" });
    assert.match(await unmatched.innerText(), /Без названия \(колонка 3\)/i);
    assert.equal((await autoPreview(() => column(2).selectOption("category"))).added, 1);
    assert.equal(commits, 2);
    assert.deepEqual(errors, []);
    console.log("PASS 8/8 automatic mapping, partial match, duplicate headers and assignments, required fields, manual fixes, automatic preview, explicit commit, sheet selection, search and mobile layout");
  } finally {
    await browser?.close();
    await server.dispose();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
