"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { readPrice } = require("./lib/read-price.cjs");
const { createStore } = require("./lib/store.cjs");
const { collectSite, siteModes } = require("./lib/site-import.cjs");
const { demoSites } = require("./lib/demo-sites.cjs");
require("./dist/suppliers.js");

const dbPath = path.resolve(process.env.DB_PATH || path.join(__dirname, "data", "catalog.sqlite"));
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const store = createStore(dbPath, globalThis.suppliers);
const assets = path.join(__dirname, "dist");
const types = { html: "text/html", css: "text/css", js: "text/javascript", csv: "text/csv" };
let siteImportsInProgress = 0;

function fail(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function json(res, status, result) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(result));
}

async function body(req, limit) {
  if (Number(req.headers["content-length"]) > limit) throw fail(413, "Файл или таблица превышает допустимый размер.");
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw fail(413, "Файл или таблица превышает допустимый размер.");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function serve(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const host = req.headers.host || "";
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)) throw fail(403, "Используйте локальный адрес сервиса.");
  const url = new URL(req.url, "http://" + host);
  if (url.pathname === "/api/site-modes" && req.method === "GET") return json(res, 200, siteModes());
  if (url.pathname === "/api/site-history" && req.method === "GET") return json(res, 200, { items: store.siteHistory() });
  if (url.pathname === "/api/site-demo" && req.method === "GET") {
    const markup = demoSites.get(url.searchParams.get("url"));
    if (!markup) throw fail(404, "Учебная страница не найдена.");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'" });
    return res.end(markup);
  }
  if (url.pathname === "/api/catalog" && req.method === "GET") {
    return json(res, 200, { suppliers: store.catalog() });
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/")) {
    if (req.headers.origin && req.headers.origin !== url.origin) throw fail(403, "Откройте импорт в локальном каталоге.");
    const mime = (req.headers["content-type"] || "").split(";")[0].trim();
    if (url.pathname === "/api/site-import") {
      if (mime !== "application/json") throw fail(415, "Ожидалась ссылка в JSON.");
      const bytes = await body(req, 8192);
      let input;
      try { input = JSON.parse(bytes.toString("utf8")); } catch { throw fail(400, "Некорректный запрос."); }
      if (!input || typeof input.url !== "string" || input.url.length > 2048 || !["rules","ollama","openai"].includes(input.mode)) throw fail(400, "Проверьте ссылку и режим.");
      if (siteImportsInProgress >= 2) throw fail(429, "Уже обрабатываются два сайта. Повторите позже.");
      siteImportsInProgress++;
      let result;
      try {
        const { extracted, warnings } = await collectSite(input);
        result = store.saveSite(extracted, input.mode);
        if (warnings.length) result.reason += " " + warnings.join(" ");
      } catch (error) {
        result = { status: "skipped", count: 0, reason: error.code?.startsWith("ERR_SQLITE") ? "Не удалось сохранить данные сайта." : error.message };
      } finally { siteImportsInProgress--; }
      store.recordSiteResult(input.url, input.mode, result);
      return json(res, 200, { ...result, url: input.url });
    }
    if (url.pathname === "/api/read") {
      if (mime !== "application/octet-stream") throw fail(415, "Ожидался файл прайса.");
      const bytes = await body(req, 4 * 1024 * 1024);
      let sheets;
      try { sheets = await readPrice(url.searchParams.get("name") || "", bytes); }
      catch (error) { throw fail(400, error.message); }
      return json(res, 200, { sheets });
    }
    if (url.pathname === "/api/preview" || url.pathname === "/api/commit") {
      if (mime !== "application/json") throw fail(415, "Ожидалась таблица в JSON.");
      const bytes = await body(req, 16 * 1024 * 1024);
      let payload;
      try { payload = JSON.parse(bytes.toString("utf8")); }
      catch { throw fail(400, "Некорректные данные таблицы."); }
      return json(res, 200, store.process(payload, url.pathname === "/api/commit"));
    }
    throw fail(404, "Команда импорта не найдена.");
  }
  if (req.method !== "GET" && req.method !== "HEAD") throw fail(405, "Метод не поддерживается.");
  const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const mime = types[path.extname(name).slice(1)];
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(name) || !mime) throw fail(404, "Страница не найдена.");
  let content;
  try { content = await fs.promises.readFile(path.join(assets, name)); }
  catch (error) { if (error.code === "ENOENT") throw fail(404, "Файл не найден."); throw error; }
  res.writeHead(200, { "Content-Type": mime + "; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : content);
}

const server = http.createServer((req, res) => {
  serve(req, res).catch(error => {
    if (!error.statusCode) console.error(error);
    if (!res.destroyed && !res.headersSent) json(res, error.statusCode || 500, { error: error.statusCode ? error.message : "Ошибка локального сервера." });
  });
});
server.listen(Number(process.env.PORT ?? 18744), "127.0.0.1", () => {
  console.log("Мукосвод: http://127.0.0.1:" + server.address().port);
});
server.on("close", () => store.close());
