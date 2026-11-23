const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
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
    const csv = Buffer.from("Компания;Товар;Категория;Цена;Единица\nПекарня QA;Мука рисовая;Рисовая мука;55;кг", "utf8");
    await readFile("local.csv", csv);
    assert.equal((await clickApi("#preview-import", "/api/preview")).counts.added, 1);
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
    const mapping = { company: 1, product: 2, category: 3, city: 4, price: 5, unit: 6, packKg: 0, minTonnes: 7 };
    for (const [field, index] of Object.entries(mapping)) {
      await page.locator('[data-field="' + field + '"]').selectOption(String(index));
    }
    const preview = await clickApi("#preview-import", "/api/preview");
    assert.equal(preview.counts.added, 2);
    assert.equal(preview.counts.invalid, 1);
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
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log("PASS CSV, Excel second sheet, column mapping, mixed preview, commit, reload, search, mobile layout");
  } finally {
    await browser?.close();
    await server.dispose();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
