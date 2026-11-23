const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createServerFixture } = require("../checks/isolated-server.cjs");
const { createStore } = require("../lib/store.cjs");

test("Изменение опубликованной цены обновляет позицию, и пропуск сохраняет прежние данные", t => {
  const store = createStore(":memory:");
  t.after(() => store.close());
  const result = { company: "Тестовая мельница", offers: [{
    product: "Мука пшеничная", category: "Пшеничная мука", sourceUrl: "https://demo.example/flour",
    evidence: "Мука пшеничная 54 ₽/кг", price: 54, unit: "кг"
  }] };
  assert.equal(store.saveSite(result, "rules").status, "added");
  result.offers[0].price = 56;
  result.offers[0].evidence = "Мука пшеничная 56 ₽/кг";
  assert.equal(store.saveSite(result, "rules").status, "updated");
  const saved = store.catalog();
  assert.equal(saved[0].offers.length, 1);
  assert.equal(saved[0].offers[0].pricePerKg, 56);
  assert.equal(store.saveSite(result, "rules").status, "unchanged");
  assert.equal(store.saveSite({ ...result, offers: [] }, "rules").status, "skipped");
  assert.deepEqual(store.catalog(), saved);
});

test("Демо-сайты проходят через API, повтор и пропуск не добавляют позиции, источники переживают рестарт", async t => {
  const server = await createServerFixture();
  t.after(() => server.dispose());
  await server.start();
  const getCatalog = async () => (await (await fetch(server.url + "/api/catalog")).json()).suppliers;
  const before = await getCatalog();
  const modes = await (await fetch(server.url + "/api/site-modes")).json();
  assert.equal(typeof modes.openai, "boolean");
  assert.equal(typeof modes.ollama, "boolean");
  assert.ok(Array.isArray(modes.demoUrls) && modes.demoUrls.length >= 2);
  const submit = async url => {
    const response = await fetch(server.url + "/api/site-import", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, mode: "rules" })
    });
    assert.ok(response.ok);
    const result = await response.json();
    assert.equal(result.url, url);
    return result;
  };
  const outcomes = [];
  for (const url of modes.demoUrls) outcomes.push(await submit(url));
  const added = outcomes.find(result => result.status === "added");
  const skipped = outcomes.find(result => result.status === "skipped");
  assert.ok(added && added.company && added.count >= 1, JSON.stringify(outcomes));
  assert.ok(skipped && skipped.reason?.trim(), JSON.stringify(outcomes));
  const accepted = await getCatalog();
  const company = accepted.find(item => item.name === added.company);
  assert.ok(company);
  assert.equal(accepted.length, before.length + 1);
  assert.ok(company.offers.every(offer =>
    offer.originType === "site" && offer.demo && offer.mode === "rules" && offer.sourceUrl &&
    offer.evidence && Number.isFinite(Date.parse(offer.importedAt))
  ));
  assert.equal((await submit(added.url)).status, "unchanged");
  assert.equal((await submit(skipped.url)).status, "skipped");
  assert.deepEqual(await getCatalog(), accepted);
  const history = async () => (await (await fetch(server.url + "/api/site-history")).json()).items;
  const stored = await history();
  assert.ok(stored.some(item => item.url === skipped.url && item.status === "skipped" && item.reason));
  assert.ok(stored.some(item => item.url === added.url && item.status === "unchanged"));
  await server.stop();
  await server.start();
  assert.deepEqual(await getCatalog(), accepted);
  assert.deepEqual(await history(), stored);
});
