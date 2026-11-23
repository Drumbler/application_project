"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const { createServerFixture } = require("./isolated-server.cjs");

const flour = "Мука пшеничная высшего сорта";
const mill = "Учебная мельница";
const bavly = "Бавлинский мукомольный комбинат";
const samara = "Торговый дом Шихобалова";
const phone = "+7 (999) 000-00-01";
const note = "Выбрана фасовка 50 кг. Уточнить доставку к пятнице.";
const columns = ["company", "product", "category", "city", "packKg", "price", "unit", "minTonnes", "phone"];

async function loadPriceList(url) {
  const rows = [[...columns]];
  for (const [pack, price] of [[25, 750], [50, 1400]]) {
    rows.push([mill, flour, "Пшеничная мука", "Казань", pack, price, "упаковка", 1, phone]);
  }
  rows.push([mill, "Мука пшеничная первого сорта", "Пшеничная мука", "Казань", "", 880, "упаковка", 1, phone]);
  const response = await fetch(url + "/api/commit", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: "Фасовки.csv", sheet: "CSV", rows,
      mapping: Object.fromEntries(columns.map((field, i) => [field, i])) }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.counts, { added: 3, updated: 0, unchanged: 0, invalid: 0 });
}

function baseButton(page, supplier) {
  return page.locator(`#cards .compare-toggle[data-supplier="${supplier}"][data-product="${flour}"]`);
}

function packButton(page, kg) {
  return page.locator("#cards .offer").filter({ hasText: new RegExp("Фасовка\\s*—\\s*" + kg + "\\s*кг") })
    .locator(`.compare-toggle[data-supplier="${mill}"][data-product="${flour}"]`);
}

async function assertNoPageOverflow(page) {
  const bounds = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
  }));
  assert.ok(bounds.content <= bounds.viewport + 1, JSON.stringify(bounds));
}

function rowCells(table, title) {
  return table.getByRole("row").filter({ has: table.page().getByRole("rowheader", { name: title, exact: true }) })
    .locator("td").allInnerTexts();
}

async function main() {
  const fixture = await createServerFixture();
  let browser;
  try {
    await fixture.start();
    await loadPriceList(fixture.url);
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const catalogLoaded = page.waitForResponse(response => response.url().endsWith("/api/catalog"));
    await page.goto(fixture.url);
    await catalogLoaded;
    await page.locator("#city").fill("Казань");
    await page.locator("#volume").fill("2");
    const base = baseButton(page, bavly);
    const highMinimum = baseButton(page, samara);
    const small = packButton(page, 25);
    const large = packButton(page, 50);
    const table = page.locator("#comparison-table");
    const select = page.locator("#comparison-select");

    await base.click();
    assert.equal(await base.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#choice-save").isVisible(), false);
    await highMinimum.click();
    await page.locator("#comparison-jump").click();
    const baseComparison = await table.innerText();
    for (const expected of [bavly, samara, flour]) assert.ok(baseComparison.includes(expected), expected);
    assert.match(baseComparison, /20\s*т/);
    assert.match(baseComparison, /1\s*т/);
    assert.match(baseComparison, /Казань/);
    assert.deepEqual(await rowCells(table, "Цена за кг"), ["Уточнить", "Уточнить"]);
    assert.deepEqual(await rowCells(table, "Ваш объём · 2 т"), ["Подходит по объёму", "Объём меньше минимальной партии"]);
    const deliveryFit = await rowCells(table, "Доставка · Казань");
    assert.match(deliveryFit[0], /по России/);
    assert.match(deliveryFit[1], /Город указан/);
    await highMinimum.click();
    assert.equal(await highMinimum.getAttribute("aria-pressed"), "false");

    await small.click();
    await large.click();
    assert.equal(await highMinimum.isDisabled(), true);
    assert.equal(await small.isEnabled(), true);
    assert.equal(await large.isEnabled(), true);
    assert.equal(await table.locator("[data-remove-offer]").count(), 3);
    const priceComparison = await table.innerText();
    for (const value of [/25\s*кг/, /50\s*кг/, /30\s*₽/, /28\s*₽/, /Фасовки\.csv/]) {
      assert.match(priceComparison, value);
    }
    assert.deepEqual(await rowCells(table, "Фасовка"), ["Уточнить", "25 кг", "50 кг"]);
    assert.deepEqual(await rowCells(table, "Цена за кг"), ["Уточнить", "30 ₽/кг", "28 ₽/кг"]);
    await base.click();
    assert.equal(await highMinimum.isEnabled(), true);
    const unknownPack = page.locator(`#cards .offer .compare-toggle[data-supplier="${mill}"][data-product="Мука пшеничная первого сорта"]`);
    await unknownPack.click();
    assert.deepEqual(await rowCells(table, "Цена за кг"), ["30 ₽/кг", "28 ₽/кг", "Уточнить"]);
    assert.deepEqual(await rowCells(table, "Фасовка"), ["25 кг", "50 кг", "Уточнить"]);
    assert.match(await table.innerText(), /880\s*₽\s*\/\s*упаковк/);
    await unknownPack.click();
    await base.click();
    const options = await select.locator("option").evaluateAll(nodes =>
      nodes.map(node => ({ label: node.textContent, value: node.value })));
    const option = options.filter(item => item.label.includes(mill) && /50\s*кг/.test(item.label));
    assert.equal(option.length, 1, JSON.stringify(options));
    await select.selectOption(option[0].value);
    await page.locator("#choice-note").fill(note);
    await assertNoPageOverflow(page);
    const screenPrefix = process.argv[2];
    const comparison = page.locator("#comparison-panel");
    if (screenPrefix) await comparison.screenshot({ path: screenPrefix + "-desktop.png" });
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoPageOverflow(page);
    const scroll = comparison.getByRole("region", { name: "Сравнительная таблица" });
    const scrolled = await scroll.evaluate(element => {
      element.scrollLeft = element.scrollWidth;
      const moved = element.scrollLeft;
      element.scrollLeft = 0;
      return moved;
    });
    assert.ok(scrolled > 0, "На узком экране должны быть доступны все столбцы сравнения");
    if (screenPrefix) await comparison.screenshot({ path: screenPrefix + "-mobile.png" });
    const saving = page.waitForResponse(response => response.url().endsWith("/api/choice") &&
      response.request().method() === "POST");
    await page.locator("#choice-save").click();
    assert.equal((await saving).status(), 200);
    const saved = (await (await fetch(fixture.url + "/api/choice")).json()).choice;
    for (const [key, value] of Object.entries({ supplier: mill, product: flour,
      packKg: 50, price: 1400, unit: "упаковка", pricePerKg: 28, minTonnes: 1, city: "Казань", volume: 2, note })) {
      assert.equal(saved[key], value, key);
    }
    assert.match(saved.source, /Фасовки\.csv/);
    assert.match(saved.source, /3/);
    assert.match(saved.delivery, /Казань/);
    assert.equal(saved.phone.replace(/\D/g, ""), phone.replace(/\D/g, ""));
    assert.ok(Date.parse(saved.savedAt));

    await fixture.stop();
    await fixture.start();
    await page.goto(fixture.url);
    const summary = page.locator("#saved-choice");
    await summary.waitFor({ state: "visible" });
    const restored = await summary.innerText();
    for (const expected of [mill, flour, note]) assert.ok(restored.includes(expected), expected);
    assert.deepEqual((await (await fetch(fixture.url + "/api/choice")).json()).choice, saved);
    await assertNoPageOverflow(page);

    await page.goto(pathToFileURL(path.resolve(__dirname, "../dist/index.html")).href);
    await baseButton(page, bavly).click();
    await baseButton(page, samara).click();
    assert.equal(await table.locator("[data-remove-offer]").count(), 2);
    assert.equal(await page.locator("#choice-save").isDisabled(), true);
    assert.ok(await page.locator("#choice-local").isVisible());
    await table.locator("[data-remove-offer]").first().click();
    assert.equal(await table.locator("[data-remove-offer]").count(), 1);
    assert.deepEqual(errors, []);
    console.log("Chrome: Казань, 2 т; варианты 25/50 кг, лимит 3, заметка после перезапуска, 1440/375 px и режим file://.");
  } finally {
    if (browser) await browser.close();
    await fixture.dispose();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
