const { test } = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { createServerFixture } = require("../checks/isolated-server.cjs");
const { findSuppliers } = require("../dist/catalog-search.js");

test("CSV и XLSX загружаются по HTTP, импорт повторяем и сохраняется после рестарта", async t => {
  const server = await createServerFixture();
  t.after(() => server.dispose());
  await server.start();
  async function post(route, body, binary = false) {
    const response = await fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": binary ? "application/octet-stream" : "application/json" },
      body: binary ? body : JSON.stringify(body)
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  const catalog = async () => (await (await fetch(server.url + "/api/catalog")).json()).suppliers;
  const company = "Учебная мельница";
  const header = ["Фасовка, кг", "Компания", "Товар", "Категория", "Город", "Цена", "Единица", "Минимум, т"];
  const mapping = { company: 1, product: 2, category: 3, city: 4, price: 5, unit: 6, packKg: 0, minTonnes: 7 };
  const first = [25, company, "Пшеничная мука", "Пшеничная мука", "Казань", 1250, "упаковка", 1];
  const second = ["", company, "Ржаная мука", "Ржаная мука", "Уфа", 30000, "т", 5];
  const csv = Buffer.from('\uFEFFПоставщик;Товар\r\n"Мельница; Опт";"Мука ""Белая"""\r\n', "utf8");
  const parsed = await post("/api/read?name=price.csv", csv, true);
  assert.equal(parsed.sheets.length, 1);
  assert.deepEqual(parsed.sheets[0].rows.slice(0, 2), [["Поставщик", "Товар"], ["Мельница; Опт", 'Мука "Белая"']]);
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Пояснения").addRow(["Читайте следующий лист"]);
  const sheet = book.addWorksheet("Цены ноября");
  sheet.addRows([header, first, second, [25, "", ...first.slice(2)], first]);
  const read = await post("/api/read?name=november.xlsx", Buffer.from(await book.xlsx.writeBuffer()), true);
  assert.deepEqual(read.sheets.map(item => item.name), ["Пояснения", "Цены ноября"]);
  const body = { filename: "november.xlsx", sheet: sheet.name, rows: read.sheets[1].rows, mapping };
  const added = await post("/api/preview", body);
  assert.deepEqual(added.counts, { added: 2, updated: 0, invalid: 2, unchanged: 0 });
  const invalid = added.items.filter(item => item.status === "invalid");
  assert.deepEqual(invalid.map(item => item.row), [4, 5]);
  assert.ok(invalid.every(item => item.reason.trim()));
  assert.equal((await catalog()).some(item => item.name === company), false);
  assert.deepEqual((await post("/api/commit", body)).counts, added.counts);
  const repeated = await post("/api/commit", body);
  assert.deepEqual(repeated.counts, { added: 0, updated: 0, invalid: 2, unchanged: 2 });
  body.rows[1][5] = 1500;
  const update = await post("/api/commit", body);
  assert.deepEqual(update.counts, { added: 0, updated: 1, invalid: 2, unchanged: 1 });
  await server.stop();
  await server.start();
  const record = (await catalog()).find(item => item.name === company);
  assert.ok(record);
  assert.equal(record.offers.length, 2);
  assert.deepEqual(record.offers.map(item => item.pricePerKg).sort((a, b) => a - b), [30, 60]);
  const bag = record.offers.find(item => item.pricePerKg === 60);
  assert.equal(bag.filename, "november.xlsx");
  assert.equal(bag.sheet, "Цены ноября");
  assert.equal(bag.row, 2);
  assert.equal(bag.cells.price, "F2");
  assert.ok(Number.isFinite(Date.parse(bag.importedAt)));
  assert.equal(findSuppliers([record], { query: "Ржаная", city: "Казань" }).length, 0);
  assert.equal(findSuppliers([record], { query: "Ржаная", city: "Уфа" }).length, 1);
  const noPack = { ...body, rows: [header, ["", "Без фасовки", "Крупа", "Бакалея", "Пермь", "999,99", "упаковка", ""]] };
  assert.equal((await post("/api/commit", noPack)).counts.added, 1);
  const unpacked = (await catalog()).find(item => item.name === "Без фасовки").offers[0];
  assert.equal(unpacked.pricePerKg, null);
  const textual = { ...body, rows: [
    header, ["мешок 50 кг", "Текстовые единицы", "Мука", "Пшеничная мука", "", "1 250,50", "мешок", "1 т"],
    ["50 т", "Ошибка единиц", "Мука", "Пшеничная мука", "", "900", "упаковка", "1 т"]
  ] };
  assert.deepEqual((await post("/api/commit", textual)).counts, { added: 1, updated: 0, invalid: 1, unchanged: 0 });
  const normalized = (await catalog()).find(item => item.name === "Текстовые единицы").offers[0];
  assert.equal(normalized.packKg, 50);
  assert.equal(normalized.minTonnes, 1);
  assert.equal(normalized.pricePerKg, 25.01);
});
