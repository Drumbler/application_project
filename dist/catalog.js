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

function createCard(supplier, reasons) {
  const card = element("article", "card");
  card.append(element("h3", "supplier-name", supplier.name));
  const details = element("dl", "details");
  addDetail(details, "Регион производителя", supplier.region);
  const products = element("ul", "products");
  for (const product of supplier.products) products.append(element("li", "", product));
  addDetail(details, "Ассортимент", products);
  addDetail(details, "География поставок", supplier.delivery);
  card.append(details);
  const explanation = element("ul", "reasons");
  explanation.setAttribute("aria-label", "Условия для вашего запроса");
  for (const reason of reasons) explanation.append(element("li", "", reason));
  card.append(explanation);

  const contacts = element("div", "contacts");
  contacts.append(element("h4", "contact-title", "Связаться"));
  if (supplier.phone && supplier.phoneHref) {
    const href = supplier.phoneHref.startsWith("tel:") ? supplier.phoneHref : "tel:" + supplier.phoneHref;
    contacts.append(createLink(href, supplier.phone, "contact-link"));
  }
  if (supplier.email) contacts.append(createLink("mailto:" + supplier.email, supplier.email, "contact-link"));
  card.append(contacts);

  const source = createLink(supplier.source, supplier.sourceLabel || "Сайт поставщика", "source");
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  source.setAttribute("aria-label", "Источник сведений о поставщике " + supplier.name + ". " + source.textContent);
  const sourceRow = element("div", "source-row");
  sourceRow.append(element("span", "source-prefix", "Источник"), source);
  card.append(sourceRow);
  return card;
}

const directory = document.getElementById("cards");
const count = document.getElementById("count");
const suppliersList = globalThis.suppliers;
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
  for (const { supplier, reasons } of results) directory.append(createCard(supplier, reasons));
  if (!results.length) {
    const empty = element("div", "empty");
    empty.append(element("h3", "", "Поставщики не найдены"));
    empty.append(element("p", "", city && !unknownInput.checked
      ? "Измените запрос или включите поставщиков, у которых нужно уточнить доставку."
      : "Измените условия поиска или сбросьте фильтры."));
    directory.append(empty);
  }
}

if (!Array.isArray(suppliersList)) {
  directory.append(element("p", "empty", "Не удалось загрузить каталог. Проверьте, что файл suppliers.js находится рядом с index.html."));
} else {
  for (const category of [...new Set(suppliersList.flatMap(s => s.categories ?? []))].sort()) {
    categoryInput.add(new Option(category, category));
  }
  const cities = document.getElementById("cities");
  for (const city of [...new Set(suppliersList.flatMap(s => s.deliveryCities ?? []))].sort()) {
    cities.append(new Option(city, city));
  }
  form.hidden = false;
  form.addEventListener("input", renderResults);
  form.addEventListener("submit", event => event.preventDefault());
  // Нативный сброс применяет исходные значения после события reset.
  form.addEventListener("reset", () => setTimeout(renderResults, 0));
  renderResults();
}
