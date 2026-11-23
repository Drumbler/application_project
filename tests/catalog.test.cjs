const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const dist = path.join(__dirname, "..", "dist");
const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
const dataset = {};
vm.runInNewContext(fs.readFileSync(path.join(dist, "suppliers.js"), "utf8"), dataset);
const { suppliers } = dataset;

test("The entry point loads local assets and supplier data before rendering", () => {
  assert.match(html, /<html\s+lang="ru"/);
  const scripts = Array.from(html.matchAll(/<script\s+[^>]*src="([^"]+)"/g), match => match[1]);
  assert.ok(scripts.includes("suppliers.js"));
  assert.ok(scripts.indexOf("catalog.js") > scripts.indexOf("suppliers.js"));
  const styles = Array.from(html.matchAll(/<link\s+[^>]*href="([^"]+)"/g), match => match[1]);
  for (const asset of [...scripts, ...styles]) {
    assert.ok(fs.statSync(path.join(dist, asset)).isFile(), asset);
  }
});

test("The catalogue contains distinct suppliers, flour types and delivery terms", () => {
  assert.ok(suppliers.length >= 3);
  assert.equal(new Set(suppliers.map(supplier => supplier.name)).size, suppliers.length);
  for (const supplier of suppliers) {
    assert.ok(supplier.name.trim() && supplier.region.trim() && supplier.delivery.trim());
    assert.ok(supplier.products.some(product => /мука/i.test(product)));
    assert.notEqual(supplier.region, supplier.delivery);
  }
});

test("Displayed sales contacts match their dial targets and public sources", () => {
  for (const supplier of suppliers) {
    assert.match(supplier.phoneHref, /^tel:\+7\d{10}$/);
    assert.equal(supplier.phoneHref.slice(5), supplier.phone.replace(/\D/g, ""));
    if (supplier.email) assert.match(supplier.email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/u);
    const source = new URL(supplier.source);
    assert.equal(source.protocol, "https:");
    assert.ok(supplier.sourceLabel.trim());
  }
});
