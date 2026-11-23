const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const ExcelJS = require("exceljs");
const { createServerFixture } = require("./isolated-server.cjs");

const header = "Поставщик;Товар;Категория;Цена;Единица";
const sample = [
  header,
  "Мельница А;Крупа №1;Крупы;66;кг",
  "Мельница Б;Крупа №2;Крупы;67;кг",
  "Мельница В;Крупа №3;Крупы;68;кг",
  ";Крупа №1;Крупы;69;кг",
  "Мельница Г;Крупа №4;Крупы;минус;кг"
].join("\n");

async function run() {
  const server = await createServerFixture();
  let browser;
  try {
    await server.start();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const errors = [];
    let commits = 0;
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (req.url().endsWith("/api/commit")) commits++; });
    const data = async () => (await (await fetch(server.url + "/api/catalog")).json()).suppliers;
    const before = await data();
    await page.goto(server.url);
    await page.locator("#import-panel > summary").click();
    const editor = page.locator("#cell-editor");
    const input = page.locator("#cell-value");
    const confirm = page.locator("#confirm-import");
    const edit = row => page.locator('[data-edit-row="' + row + '"]').click();
    async function inspect(action) {
      const next = page.waitForResponse(response => response.url().endsWith("/api/preview"));
      await action();
      const result = await (await next).json();
      await page.locator("#import-preview").waitFor({ state: "visible" });
      return result;
    }
    function upload(contents, name) {
      return inspect(() => page.locator("#import-file").setInputFiles({
        name, mimeType: "text/csv", buffer: Buffer.from(contents)
      }));
    }
    const initial = await upload(sample, "проверка.csv");
    assert.equal(initial.counts.invalid, 2);
    assert.equal(initial.counts.added, 3);
    await edit(5);
    await editor.waitFor();
    assert.ok(await confirm.isDisabled());
    const list = await input.getAttribute("list");
    assert.ok(list);
    const suggestions = await page.locator("datalist#" + list + " option").evaluateAll(options => options.map(o => o.value));
    assert.ok(suggestions.includes("Мельница Б"));
    assert.equal(new Set(suggestions).size, suggestions.length);
    await input.fill("Черновой поставщик");
    assert.equal(commits, 0);
    assert.deepEqual(await data(), before);
    await page.locator("#cell-cancel").click();
    await editor.waitFor({ state: "hidden" });
    assert.ok(await confirm.isEnabled());
    await edit(5);
    assert.equal(await input.inputValue(), "");
    await input.fill("Мельница А");
    const duplicate = await inspect(() => page.locator("#cell-apply").click());
    assert.equal(duplicate.counts.invalid, 2);
    assert.match(duplicate.items.find(item => item.row === 5).reason, /повтор|дубл/i);
    assert.deepEqual(await data(), before);
    await page.locator('[data-edit-row="5"][data-edit-field="company"]').click();
    await input.fill("Мельница Б");
    if (process.argv[2]) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.locator("#import-preview").screenshot({ path: process.argv[2] });
      await page.setViewportSize({ width: 375, height: 812 });
    }
    const corrected = await inspect(() => page.locator("#cell-apply").click());
    assert.equal(corrected.counts.added, 4);
    assert.equal(corrected.counts.invalid, 1);
    assert.equal(corrected.items.find(item => item.row === 5).company, "Мельница Б");
    assert.match(await page.locator("#import-summary").innerText(), /Добавить\D*4/);
    assert.equal(commits, 0);
    assert.deepEqual(await data(), before);
    const receipt = page.waitForResponse(response => response.url().endsWith("/api/commit"));
    await confirm.click();
    const committed = await (await receipt).json();
    assert.deepEqual(committed.counts, corrected.counts);
    await page.reload();
    const after = await data();
    const saved = after.find(record => record.name === "Мельница Б").offers.find(offer => offer.row === 5);
    assert.equal(saved.product, "Крупа №1");
    assert.equal(saved.price, 69);
    assert.equal(saved.filename, "проверка.csv");
    assert.equal(saved.corrections.company, "");
    assert.ok(!after.some(record => ["Мельница Г", "Черновой поставщик"].includes(record.name)));
    await page.locator("#import-panel > summary").click();
    await upload([header, ";Крупа;Крупы;40;кг", ";Мука;Мука;55;кг"].join("\n"), "все-пустые.csv");
    await page.locator("#verify-mapping").click();
    assert.ok(await page.locator('[data-column="0"]').isVisible());
    assert.ok(await confirm.isDisabled());
    await upload("Поставщик;Товар;Категория;Цена;Тариф\nОпт;Мука;Мука;10;кг", "единицы.csv");
    const unitHelp = page.getByRole("button", { name: /^настроить соответствие/i });
    await unitHelp.click();
    assert.ok(await page.locator('[data-column="4"]').isVisible());
    assert.equal((await inspect(() => page.locator('[data-column="4"]').selectOption("unit"))).counts.invalid, 0);
    const book = new ExcelJS.Workbook();
    const longSheet = book.addWorksheet("Большой прайс");
    longSheet.addRow(["Контрагент для покупателя", "Товар", "Категория"]);
    for (let i = 1; i <= 27; i++) longSheet.addRow([i === 27 ? "" : "Для объёма", "Мука " + i, "Сырьё"]);
    book.addWorksheet("Второй прайс").addRows([["Компания", "Товар", "Категория"], ["Другой лист", "Мука иная", "Сырьё"]]);
    await page.locator("#import-file").setInputFiles({
      name: "страницы.xlsx", mimeType: "application/octet-stream",
      buffer: Buffer.from(await book.xlsx.writeBuffer())
    });
    const companyColumn = page.locator('[data-column="0"]');
    await page.locator("#mapping-unmatched").getByText(/Контрагент для покупателя/).waitFor();
    const paged = await inspect(() => companyColumn.selectOption("company"));
    assert.equal(paged.counts.invalid, 1);
    await page.getByRole("button", { name: "Следующие" }).click();
    await edit(28);
    await input.fill("На второй странице");
    const pagedFixed = await inspect(() => page.locator("#cell-apply").click());
    assert.equal(pagedFixed.counts.added, 27);
    assert.match(await page.locator("#import-results").innerText(), /На второй странице/);
    assert.ok(await page.getByRole("button", { name: "Следующие" }).isDisabled());
    await inspect(() => page.locator("#import-sheet").selectOption("1"));
    const back = await inspect(() => page.locator("#import-sheet").selectOption("0"));
    assert.equal(back.counts.added, 27);
    assert.equal(await companyColumn.inputValue(), "company");
    assert.match(await page.locator("#import-results").innerText(), /На второй странице/);
    assert.equal(commits, 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log("PASS inline row 5 at 375px, suggestions, cancel, duplicate, whole-sheet preview, explicit commit/reload, mapping assistance");
  } finally {
    await browser?.close();
    await server.dispose();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
