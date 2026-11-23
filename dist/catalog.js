"use strict";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function createLink(href, text, className) {
  const link = element("a", className, text);
  link.href = href;
  return link;
}

function addDetail(list, title, content) {
  const group = element("div", "detail");
  group.append(element("dt", "", title));
  const description = element("dd");
  description.append(content);
  group.append(description);
  list.append(group);
}

const formatMoney = new Intl.NumberFormat("ru", { maximumFractionDigits: 6 });
const formatDate = new Intl.DateTimeFormat("ru", { dateStyle: "short" });
const correctionFields = {
  company: "Поставщик", product: "Товар", category: "Категория", price: "Цена",
  unit: "Единица цены", packKg: "Масса упаковки", minTonnes: "Минимальная партия",
  city: "Город доставки", phone: "Телефон", url: "Сайт"
};

function webLink(url, label) {
  try {
    const target = new URL(url);
    if (!["https:", "http:"].includes(target.protocol)) return null;
    const link = createLink(target.href, label, "source");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  } catch { return null; }
}

function createOffer(supplier, offer) {
  const block = element("div", "offer");
  block.append(element("h5", "", offer.product));
  const price = Number.isFinite(offer.price) ? formatMoney.format(offer.price) + " ₽ / " + offer.unit : "Цена по запросу";
  block.append(element("p", "offer-price", price));
  const facts = [];
  if (Number.isFinite(offer.packKg)) facts.push("Фасовка — " + formatMoney.format(offer.packKg) + " кг");
  if (Number.isFinite(offer.pricePerKg) && offer.unit !== "кг") facts.push(formatMoney.format(offer.pricePerKg) + " ₽/кг");
  if (Number.isFinite(offer.minTonnes)) facts.push("Заказ от " + formatMoney.format(offer.minTonnes) + " т");
  if (offer.city) facts.push("Доставка — " + offer.city);
  if (facts.length) block.append(element("p", "offer-facts", facts.join(" · ")));
  const date = new Date(offer.importedAt);
  const isSite = offer.originType === "site";
  const method = { rules: "По правилам", openai: "OpenAI", ollama: "Ollama" };
  const source = isSite ? [method[offer.mode] || "Импорт с сайта"] : [offer.filename, offer.sheet, "строка " + offer.row];
  if (Number.isFinite(date.getTime())) source.push("импорт " + formatDate.format(date));
  block.append(element("p", "offer-source", source.join(" · ")));
  const corrected = Object.entries(offer.corrections ?? {}).map(([key, original]) => {
    const originalText = String(original?.error ?? original ?? "").trim();
    return (correctionFields[key] ?? key) + (originalText ? " (было «" + originalText + "»)" : " (было пусто)");
  });
  if (corrected.length) block.append(element("p", "offer-source", "Исправлено вручную: " + corrected.join(", ") + "."));
  if (isSite && offer.demo) block.append(element("span", "demo-label", "Учебный пример"));
  if (isSite) block.append(element("blockquote", "offer-quote", offer.evidence));
  let link;
  if (isSite && offer.demo) {
    link = createLink("/api/site-demo?url=" + encodeURIComponent(offer.sourceUrl), "Учебная страница · " + offer.sourceUrl, "source");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  } else {
    link = webLink(isSite ? offer.sourceUrl : offer.url, isSite ? offer.sourceUrl : "Сайт из прайс-листа");
  }
  if (link) block.append(link);
  if (isSite && !offer.demo && offer.companySourceUrl && offer.companySourceUrl !== offer.sourceUrl) {
    const companySource = webLink(offer.companySourceUrl, "Источник названия поставщика");
    if (companySource) block.append(companySource);
  }
  if (offer.phone && /^tel:\+?[\d -]+$/i.test(offer.phoneHref ?? "")) {
    block.append(createLink(offer.phoneHref, offer.phone, "contact-link"));
  } else if (offer.phone) block.append(element("span", "", offer.phone));
  block.append(comparison.button(comparison.imported(supplier, offer)));
  return block;
}

function createCard({ supplier, reasons, offers, showBase }) {
  const card = element("article", "card");
  card.append(element("h3", "supplier-name", supplier.name));
  const base = supplier.baseSupplier ?? supplier;
  if (showBase) {
    const details = element("dl", "details");
    addDetail(details, "Регион производителя", base.region);
    const products = element("ul", "products");
    for (const product of base.products) {
      const item = element("li", "", product);
      item.append(comparison.button(comparison.seed(supplier, product)));
      products.append(item);
    }
    addDetail(details, "Ассортимент", products);
    addDetail(details, "География поставок", base.delivery);
    card.append(details);
  }
  if (offers.length) {
    const list = element("section", "offers");
    const hasSite = offers.some(offer => offer.originType === "site");
    const hasFile = offers.some(offer => offer.originType !== "site");
    list.append(element("h4", "", hasSite ? (hasFile ? "Предложения из файлов и сайтов" : "С сайта поставщика") : "Из прайс-листов"));
    for (const offer of offers) list.append(createOffer(supplier, offer));
    card.append(list);
  }
  const explanation = element("ul", "reasons");
  explanation.setAttribute("aria-label", "Условия для вашего запроса");
  for (const reason of reasons) explanation.append(element("li", "", reason));
  card.append(explanation);

  const contacts = element("div", "contacts");
  contacts.append(element("h4", "contact-title", "Связаться"));
  const knownSupplier = showBase || Boolean(supplier.baseSupplier);
  if (knownSupplier && base.phone && base.phoneHref) {
    const href = base.phoneHref.startsWith("tel:") ? base.phoneHref : "tel:" + base.phoneHref;
    contacts.append(createLink(href, base.phone, "contact-link"));
  }
  if (knownSupplier && base.email) contacts.append(createLink("mailto:" + base.email, base.email, "contact-link"));
  if (contacts.children.length > 1) card.append(contacts);

  const source = knownSupplier && webLink(base.source, base.sourceLabel || "Сайт поставщика");
  if (source) {
    source.setAttribute("aria-label", "Источник сведений о поставщике " + supplier.name + ". " + source.textContent);
    const sourceRow = element("div", "source-row");
    sourceRow.append(element("span", "source-prefix", "Источник"), source);
    card.append(sourceRow);
  }
  return card;
}

const directory = document.getElementById("cards");
const count = document.getElementById("count");
let suppliersList = globalThis.suppliers;
const form = document.getElementById("filters");
const queryInput = document.getElementById("query");
const categoryInput = document.getElementById("category");
const cityInput = document.getElementById("city");
const volumeInput = document.getElementById("volume");
const volumeError = document.getElementById("volume-error");
const unknownInput = document.getElementById("include-unknown");
const orderInput = document.getElementById("sort");
const status = document.getElementById("results-status");

function setCount(total) {
  count.textContent = String(total);
  count.setAttribute("aria-label", "Количество поставщиков: " + total);
  count.hidden = false;
}

function renderResults() {
  const city = cityInput.value.trim();
  unknownInput.disabled = !city;
  const rawVolume = volumeInput.value.trim();
  const volume = rawVolume ? Number(rawVolume.replace(",", ".")) : null;
  const invalid = Boolean(rawVolume) && (!/^\d*(?:[.,]\d+)?$/.test(rawVolume) || !Number.isFinite(volume) || volume <= 0);
  comparison.updateRequest(city, volume, invalid);
  volumeError.hidden = !invalid;
  volumeInput.setAttribute("aria-invalid", String(invalid));
  if (invalid) volumeInput.setAttribute("aria-describedby", volumeError.id);
  else volumeInput.removeAttribute("aria-describedby");
  directory.replaceChildren();
  if (invalid) {
    count.hidden = true;
    status.textContent = volumeError.textContent;
    return;
  }
  const results = catalogSearch.findSuppliers(suppliersList, {
    query: queryInput.value, category: categoryInput.value, city, volume,
    includeUnknown: unknownInput.checked, sort: orderInput.value
  });
  setCount(results.length);
  status.textContent = "Найдено поставщиков: " + results.length;
  for (const result of results) directory.append(createCard(result));
  if (!results.length) {
    const empty = element("div", "empty");
    empty.append(element("h3", "", "Поставщики не найдены"));
    empty.append(element("p", "", city && !unknownInput.checked
      ? "Измените запрос или включите поставщиков, у которых нужно уточнить доставку."
      : "Измените условия поиска или сбросьте фильтры."));
    directory.append(empty);
  }
}

function updateCatalogue(records) {
  suppliersList = records;
  comparison.refreshSelection(records);
  const selectedCategory = categoryInput.value;
  categoryInput.replaceChildren(new Option("Все категории", ""));
  for (const category of [...new Set(suppliersList.flatMap(s => s.categories ?? []))].sort()) {
    categoryInput.add(new Option(category, category));
  }
  const cities = document.getElementById("cities");
  cities.replaceChildren();
  for (const city of [...new Set(suppliersList.flatMap(s => s.deliveryCities ?? []))].sort()) {
    cities.append(new Option(city, city));
  }
  categoryInput.value = selectedCategory;
  if (categoryInput.selectedIndex < 0) categoryInput.selectedIndex = 0;
  renderResults();
}

comparison.init();
if (!Array.isArray(suppliersList)) {
  directory.append(element("p", "empty", "Не удалось загрузить каталог. Проверьте, что файл suppliers.js находится рядом с index.html."));
} else {
  form.hidden = false;
  form.addEventListener("input", renderResults);
  form.addEventListener("submit", event => event.preventDefault());
  // Нативный сброс применяет исходные значения после события reset.
  form.addEventListener("reset", () => setTimeout(renderResults, 0));
  updateCatalogue(suppliersList);
}
