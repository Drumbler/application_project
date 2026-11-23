"use strict";

const { DatabaseSync } = require("node:sqlite");

const fields = {
  company: "Поставщик", product: "Товар", category: "Категория",
  price: "Цена", unit: "Единица цены", packKg: "Вес упаковки",
  minTonnes: "Минимальная партия", city: "Город доставки", phone: "Телефон", url: "Сайт"
};

class InputError extends Error {
  statusCode = 400;
  constructor(message, field) {
    super(message);
    this.field = field;
  }
}

function norm(text) {
  return text.normalize("NFKC").toLocaleLowerCase("ru").replaceAll("ё", "е")
    .replace(/[«»“”„"]/g, '"').replace(/\s+/g, " ").trim();
}

function textCell(raw, label, limit = 250, field) {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "object" && typeof raw.error === "string") {
    throw new InputError(`«${label}»: ошибка значения Excel. ${raw.error.slice(0, 150)}`, field);
  }
  if (typeof raw !== "string" && !(typeof raw === "number" && Number.isFinite(raw))) {
    throw new InputError(`Некорректное значение в поле «${label}».`, field);
  }
  const value = String(raw).trim();
  if (value.length > limit) throw new InputError(`Поле «${label}» длиннее ${limit} символов.`, field);
  return value;
}

function validateInput(payload) {
  if (!payload || typeof payload !== "object") throw new InputError("Ожидался объект импорта.");
  const { rows, mapping } = payload;
  const filename = textCell(payload.filename, "Файл");
  const sheet = textCell(payload.sheet, "Лист");
  if (!filename || !sheet) throw new InputError("Укажите имя файла и листа.");
  if (!Array.isArray(rows) || !Array.isArray(rows[0]) || !rows[0].length || rows.length > 5001 || rows[0].length > 200) {
    throw new InputError("Нужны строка заголовков и не более 5000 строк данных, до 200 столбцов.");
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new InputError("Укажите столбцы для импорта.");
  const columns = new Map();
  const used = new Set();
  for (const [field, index] of Object.entries(mapping)) {
    if (index === null || index === undefined) continue;
    if (!Object.hasOwn(fields, field) || !Number.isInteger(index) || index < 0 || index >= rows[0].length) {
      throw new InputError("В сопоставлении указан неизвестный столбец или поле.");
    }
    if (used.has(index)) throw new InputError("Один столбец сопоставлен с несколькими полями.");
    columns.set(field, index);
    used.add(index);
  }
  for (const field of ["company", "product", "category"]) {
    if (!columns.has(field)) throw new InputError(`Выберите столбец «${fields[field]}».`);
  }
  // A mapping's property order must not make a repeated import look changed.
  const ordered = new Map(Object.keys(fields).filter(field => columns.has(field)).map(field => [field, columns.get(field)]));
  return { filename, sheet, columns: ordered, rows };
}

function decimal(value, field) {
  if (!value) return null;
  let quantity = value;
  if (field === "packKg") {
    const packed = /^(?:(?:мешок|упаковка|пакет)\s+)?([\d\s.,]+)\s*кг\.?$/iu.exec(value);
    if (packed) quantity = packed[1].trim();
  } else if (field === "minTonnes") {
    quantity = value.replace(/\s*т\.?$/iu, "").trim();
  }
  const number = Number(quantity.replace(/[\s\u00a0]/g, "").replace(",", "."));
  const numeric = /^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d+)?$/u;
  if (!numeric.test(quantity) || !Number.isFinite(number) || number <= 0 || number > Number.MAX_SAFE_INTEGER) {
    throw new InputError(`«${fields[field]}»: укажите положительное число.`, field);
  }
  return number;
}

function validateUrl(value) {
  if (!value) return "";
  let url;
  try { url = new URL(value); } catch { /* explicit validation message below */ }
  if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value) || !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new InputError("Для сайта укажите полный адрес HTTP или HTTPS без логина и пароля.", "url");
  }
  return url.href;
}

function phoneLink(phone) {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (!/^\+?[\d\s()-]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
    throw new InputError("Проверьте номер телефона.", "phone");
  }
  if (phone.startsWith("+")) return "tel:+" + digits;
  if (/^[78]\d{10}$/.test(digits)) return "tel:+7" + digits.slice(1);
  return "tel:" + digits;
}

function parseOffer(record) {
  for (const field of ["company", "product", "category"]) {
    if (!record[field]) throw new InputError(`Пустое обязательное поле «${fields[field]}».`, field);
  }
  const suppliedUnit = norm(record.unit);
  const unit = ["мешок", "упак.", "упак", "уп."].includes(suppliedUnit) ? "упаковка" : suppliedUnit;
  if (unit && !["кг", "т", "упаковка"].includes(unit)) {
    throw new InputError("Единица цены должна быть «кг», «т» или «упаковка».", "unit");
  }
  const price = decimal(record.price, "price");
  if (price !== null && !unit) throw new InputError("Для цены нужна единица измерения.", "unit");
  const packKg = decimal(record.packKg, "packKg");
  const divisor = { "кг": 1, "т": 1000, "упаковка": packKg }[unit];
  const pricePerKg = price !== null && divisor ? price / divisor : null;
  if (pricePerKg !== null && !Number.isFinite(pricePerKg)) throw new InputError("Проверьте величину цены и веса.", "price");
  return {
    company: record.company, product: record.product, category: record.category,
    city: record.city, price, unit, packKg, minTonnes: decimal(record.minTonnes, "minTonnes"),
    phone: record.phone, phoneHref: phoneLink(record.phone), url: validateUrl(record.url),
    pricePerKg
  };
}

function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

function offerKey(offer) {
  return JSON.stringify([norm(offer.company), norm(offer.product), norm(offer.category),
    offer.unit, offer.packKg, norm(offer.city)]);
}

// Index the original file values separately from the editable working rows.
function originalCells(edits = [], rows) {
  if (!Array.isArray(edits) || edits.length > (rows.length - 1) * rows[0].length) {
    throw new InputError("Некорректный список исправлений.");
  }
  const cells = new Map();
  for (const edit of edits) {
    const { row, column, original } = edit ?? {};
    if (!Number.isInteger(row) || row < 2 || row > rows.length ||
        !Number.isInteger(column) || column < 0 || column >= rows[0].length) {
      throw new InputError("Исправление находится за пределами таблицы.");
    }
    const key = columnName(column) + row;
    if (cells.has(key)) throw new InputError("Ячейка встречается в списке исправлений дважды.");
    const value = original?.error ?? original;
    if (value != null && !["number", "string", "boolean"].includes(typeof value)) {
      throw new InputError("Некорректное исходное значение ячейки.");
    }
    cells.set(key, value ?? null);
  }
  return cells;
}

function newSupplier(company) {
  return {
    name: company, region: "Уточнить", delivery: "Условия указаны в предложениях поставщика.",
    products: [], categories: [], deliveryCities: [], deliveryNationwide: false,
    minTonnes: null, phone: "", phoneHref: "", email: "", source: "", sourceLabel: "",
    baseSupplier: null, offers: []
  };
}

function addValue(list, value) {
  if (value && !list.some(item => norm(item) === norm(value))) list.push(value);
}

function sameLegalName(left, right) {
  const split = value => {
    const name = norm(value).replaceAll('"', "").trim();
    const form = /^(ооо|пао|оао|зао|ао)\s+/u.exec(name);
    return { name: form ? name.slice(form[0].length) : name, form: form?.[1] };
  };
  const a = split(left);
  const b = split(right);
  return a.name === b.name && (!a.form || !b.form || a.form === b.form);
}

function sourceHost(value) {
  try { return new URL(value).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, ""); }
  catch { return ""; }
}

function createStore(dbPath, seeds = []) {
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS offers (
    business_key TEXT PRIMARY KEY, payload TEXT NOT NULL,
    origin TEXT NOT NULL, imported_at TEXT NOT NULL
  )`);
  const lookup = db.prepare("SELECT payload, origin FROM offers WHERE business_key = ?");
  const write = db.prepare(`INSERT INTO offers (business_key, payload, origin, imported_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(business_key) DO UPDATE SET payload=excluded.payload, origin=excluded.origin, imported_at=excluded.imported_at`);
  const all = db.prepare("SELECT payload, origin, imported_at FROM offers ORDER BY rowid");
  db.exec(`CREATE TABLE IF NOT EXISTS site_attempts (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
    reason TEXT NOT NULL, company TEXT NOT NULL, count INTEGER NOT NULL, at TEXT NOT NULL
  )`);
  const addAttempt = db.prepare("INSERT INTO site_attempts (url,mode,status,reason,company,count,at) VALUES (?,?,?,?,?,?,?)");
  const trimAttempts = db.prepare("DELETE FROM site_attempts WHERE id NOT IN (SELECT id FROM site_attempts ORDER BY id DESC LIMIT 30)");
  const recent = db.prepare("SELECT url,mode,status,reason,company,count,at FROM site_attempts ORDER BY id DESC");
  function recordSiteResult(url, mode, result) {
    const at = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      addAttempt.run(String(url), String(mode), String(result.status), String(result.reason ?? ""),
        String(result.company ?? ""), Number.isInteger(result.count) ? result.count : 0, at);
      trimAttempts.run();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function catalog() {
    const suppliers = new Map(seeds.map(seed => [norm(seed.name), {
      ...structuredClone(seed), baseSupplier: structuredClone(seed), offers: []
    }]));
    for (const row of all.all()) {
      const offer = { ...JSON.parse(row.payload), ...JSON.parse(row.origin), importedAt: row.imported_at };
      let key = norm(offer.company);
      if (offer.originType === "site") {
        // A shared hostname alone cannot identify one entity in a group of companies.
        const host = sourceHost(offer.companySourceUrl || offer.sourceUrl);
        const candidates = seeds.filter(seed => host && sourceHost(seed.source) === host &&
          sameLegalName(seed.name, offer.company));
        if (candidates.length === 1) key = norm(candidates[0].name);
        else key = JSON.stringify(["website", host, key]);
      }
      if (!suppliers.has(key)) suppliers.set(key, newSupplier(offer.company));
      const supplier = suppliers.get(key);
      supplier.offers.push(offer);
      addValue(supplier.products, offer.product);
      addValue(supplier.categories, offer.category);
      addValue(supplier.deliveryCities, offer.city);
      if (!supplier.phone && offer.phone) {
        supplier.phone = offer.phone;
        supplier.phoneHref = offer.phoneHref;
      }
      if (!supplier.source && offer.url) {
        supplier.source = offer.url;
        supplier.sourceLabel = offer.originType === "site" ? "Страница поставщика" : "Сайт из прайса";
      }
    }
    return Array.from(suppliers.values());
  }

  function processSheet(payload, commit = false) {
    const { filename, sheet, columns, rows } = validateInput(payload);
    const originals = originalCells(payload.edits, rows);
    const counts = { added: 0, updated: 0, unchanged: 0, invalid: 0 };
    const items = [];
    const seen = new Set();
    const timestamp = new Date().toISOString();
    db.exec(commit === true ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      for (let i = 1; i < rows.length; i++) {
        const row = i + 1;
        const raw = rows[i];
        if (Array.isArray(raw) && raw.length <= 200 && raw.every(v => v == null || (typeof v === "string" && !v.trim()))) continue;
        const item = { row, company: "", product: "", price: null, unit: "", status: "invalid", reason: "" };
        try {
          if (!Array.isArray(raw) || raw.length > 200) throw new InputError("В строке допускается до 200 столбцов.");
          const record = Object.fromEntries(Object.keys(fields).map(field => [field, ""]));
          const cells = {};
          const corrections = {};
          for (const [field, index] of columns) {
            record[field] = textCell(raw[index], fields[field], field === "url" ? 2048 : 250, field);
            cells[field] = columnName(index) + row;
            if (originals.has(cells[field])) corrections[field] = originals.get(cells[field]);
          }
          Object.assign(item, { company: record.company, product: record.product, unit: record.unit, price: record.price || null });
          const offer = parseOffer(record);
          const key = offerKey(offer);
          if (seen.has(key)) throw new InputError("Повтор позиции в этом листе. Использована первая корректная строка.");
          seen.add(key);
          const content = JSON.stringify(offer);
          const source = { filename, sheet, row, cells };
          if (Object.keys(corrections).length) source.corrections = corrections;
          const origin = JSON.stringify(source);
          const prior = lookup.get(key);
          item.price = offer.price;
          item.unit = offer.unit;
          if (!prior) {
            item.status = "added";
            item.reason = "Новая позиция.";
          } else if (prior.payload === content && prior.origin === origin) {
            item.status = "unchanged";
            item.reason = "Позиция уже сохранена.";
          } else {
            item.status = "updated";
            item.reason = "Изменились данные позиции или её источник.";
          }
          if (commit === true && item.status !== "unchanged") write.run(key, content, origin, timestamp);
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          item.reason = error.message;
          if (error.field) item.field = error.field;
        }
        counts[item.status]++;
        items.push(item);
      }
      db.exec("COMMIT");
      return { items, counts };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function saveSite(result, mode) {
    if (!["rules", "openai", "ollama"].includes(mode)) throw new InputError("Неизвестный режим извлечения.");
    const company = textCell(result?.company, "Поставщик");
    const companySourceUrl = validateUrl(textCell(result?.companySourceUrl, "Источник компании", 2048));
    if (!company || !Array.isArray(result?.offers) || result.offers.length > 200) {
      throw new InputError("Для сайта нужны название компании и до 200 предложений.");
    }
    const entries = new Map();
    for (const candidate of result.offers) {
      const sourceUrl = validateUrl(textCell(candidate?.sourceUrl, "Источник", 2048));
      const evidence = textCell(candidate?.evidence, "Цитата", 2000);
      if (!sourceUrl || !evidence) continue;
      const record = Object.fromEntries(Object.keys(fields).map(field => [field, textCell(candidate[field], fields[field])]));
      record.company = company;
      record.url = sourceUrl;
      const offer = parseOffer(record);
      const address = new URL(sourceUrl);
      address.hash = "";
      const key = JSON.stringify(["site", address.href, norm(company), norm(offer.product),
        offer.unit, offer.packKg, norm(offer.city)]);
      if (entries.has(key)) continue;
      const origin = { originType: "site", sourceUrl, evidence, mode, demo: address.hostname.endsWith(".example") };
      if (companySourceUrl) origin.companySourceUrl = companySourceUrl;
      entries.set(key, { content: JSON.stringify(offer), origin: JSON.stringify(origin) });
    }
    const count = entries.size;
    if (!count) return { status: "skipped", company, count, reason: "Нет предложений с подтверждающей цитатой и адресом страницы." };
    let added = 0, updated = 0;
    const timestamp = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [key, entry] of entries) {
        const prev = lookup.get(key);
        if (prev && prev.payload === entry.content && prev.origin === entry.origin) continue;
        if (prev) updated++;
        else added++;
        write.run(key, entry.content, entry.origin, timestamp);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const status = updated ? "updated" : added ? "added" : "unchanged";
    const reason = `Предложений добавлено: ${added}, обновлено: ${updated}, без изменений: ${count - added - updated}.`;
    return { status, company, count, reason };
  }
  return { catalog, process: processSheet, saveSite, recordSiteResult, siteHistory: () => recent.all(), close: () => db.close() };
}

module.exports = { createStore };
