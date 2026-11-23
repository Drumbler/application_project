const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { findSuppliers } = require("../dist/catalog-search.js");

const data = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../dist/suppliers.js"), "utf8"), data);
const records = Array.from(data.suppliers);
const bavly = records.find(record => record.name.includes("Бавлинский")).name;
const samara = records.find(record => record.name.includes("Шихобалова")).name;
const vladimir = records.find(record => record.name.includes("Мукомол")).name;

function names(criteria, input = records) {
  return findSuppliers(input, criteria).map(result => result.supplier.name);
}

test("Поиск учитывает название, продукт и категорию и сохраняет пустую выдачу", () => {
  assert.deepEqual(names({ query: "  ШИХОБАЛОВА  " }), [samara]);
  assert.deepEqual(names({ query: "обдирная" }), [vladimir]);
  assert.deepEqual(names({ category: "Ржаная мука" }), [vladimir]);
  assert.deepEqual(names({ query: "Шихобалова", category: "Ржаная мука" }), []);
  assert.deepEqual(names({ query: "абракадабра" }), []);
});

test("Казань находит Самару по направлению поставки и Бавлы по поставкам по России", () => {
  const ranked = findSuppliers(records, { city: "Казань" });
  assert.deepEqual(ranked.map(item => item.supplier.name), [samara, bavly]);
  for (const item of ranked) assert.ok(item.reasons.every(reason => typeof reason === "string") && item.reasons.length > 0);
  assert.deepEqual(names({ category: "Ржаная мука", city: "Казань" }), []);
  assert.deepEqual(names({ category: "Ржаная мука", city: "Казань", includeUnknown: true }), [vladimir]);
});

test("Совпадение с адресом производства не подтверждает доставку", () => {
  assert.deepEqual(names({ city: "Владимир", category: "Ржаная мука" }), []);
});

test("Сортировка по минимальной партии оставляет неизвестную партию последней", () => {
  assert.deepEqual(names({ sort: "minimum" }), [bavly, samara, vladimir]);
});

test("Дробный объём и порог минимальной партии влияют на порядок при совпадении города", () => {
  const forKazan = { city: "Казань", includeUnknown: true };
  assert.deepEqual(names({ ...forKazan, volume: 19.99 }), [bavly, vladimir, samara]);
  assert.deepEqual(names({ ...forKazan, volume: 20 }), [samara, bavly, vladimir]);
  assert.deepEqual(names({ ...forKazan, volume: 0.75 }), [vladimir, samara, bavly]);
});

test("Алфавитный порядок воспроизводим и не меняет входные данные", () => {
  const original = records.map(supplier => supplier.name);
  const expected = [...original].sort((a, b) => a.localeCompare(b, "ru"));
  assert.deepEqual(names({ sort: "name" }), expected);
  assert.deepEqual(records.map(supplier => supplier.name), original);
});
