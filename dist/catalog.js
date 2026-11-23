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

function createCard(supplier) {
  const card = element("article", "card");
  card.append(element("h3", "supplier-name", supplier.name));
  const details = element("dl", "details");
  addDetail(details, "Регион производителя", supplier.region);
  const products = element("ul", "products");
  for (const product of supplier.products) products.append(element("li", "", product));
  addDetail(details, "Ассортимент", products);
  addDetail(details, "География поставок", supplier.delivery);
  card.append(details);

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
if (!Array.isArray(suppliersList)) {
  directory.append(element("p", "empty", "Не удалось загрузить каталог. Проверьте, что файл suppliers.js находится рядом с index.html."));
} else {
  count.textContent = String(suppliersList.length);
  count.setAttribute("aria-label", "Количество поставщиков: " + suppliersList.length);
  count.hidden = false;
  if (suppliersList.length === 0) directory.append(element("p", "empty", "В каталоге пока нет поставщиков."));
  for (const supplier of suppliersList) directory.append(createCard(supplier));
}
