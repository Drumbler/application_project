"use strict";

const comparison = (() => {
  const selected = new Map();
  const max = 3;
  const localFile = location.protocol === "file:";
  const get = id => document.getElementById(id);
  const norm = value => String(value ?? "").trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  const numberOrNull = value => Number.isFinite(value) ? value : null;
  const measured = (value, unit) => Number.isFinite(value) ? formatMoney.format(value) + " " + unit : "Уточнить";
  let request = { city: "", volume: null, invalid: false };
  let saving = false;
  let choiceVersion = 0;
  let hasSavedChoice = false;

  function seed(supplier, product) {
    const base = supplier.baseSupplier ?? supplier;
    return {
      key: JSON.stringify(["base", base.source, norm(base.name), norm(product)]),
      supplier: base.name, product, type: "Базовый каталог", source: base.source,
      packKg: null, price: null, unit: "", pricePerKg: null, minTonnes: numberOrNull(base.minTonnes),
      delivery: base.delivery || "Уточнить условия доставки", phone: base.phone || "",
      cities: base.deliveryCities ?? [], nationwide: Boolean(base.deliveryNationwide)
    };
  }

  function imported(supplier, offer) {
    const site = offer.originType === "site";
    const company = offer.company || supplier.name;
    return {
      key: JSON.stringify([site ? "site" : "file", site ? offer.sourceUrl : "", norm(company),
        norm(offer.product), norm(offer.category), offer.unit || "", offer.packKg ?? null, norm(offer.city)]),
      supplier: company, product: offer.product,
      type: site ? (offer.demo ? "Учебная страница" : "Сайт поставщика") : "Прайс-лист",
      source: site ? offer.sourceUrl : [offer.filename, offer.sheet, "строка " + offer.row].join(" · "),
      packKg: numberOrNull(offer.packKg), price: numberOrNull(offer.price), unit: offer.unit || "", pricePerKg: numberOrNull(offer.pricePerKg),
      minTonnes: numberOrNull(offer.minTonnes), delivery: offer.city ? "Доставка — " + offer.city : "Уточнить условия доставки",
      phone: offer.phone || "", cities: offer.city ? [offer.city] : [], nationwide: false
    };
  }

  function feedback(text) { get("choice-status").textContent = text; }
  function syncButton(btn) {
    const active = selected.has(btn.dataset.compareKey);
    btn.setAttribute("aria-pressed", String(active));
    btn.disabled = saving || (!active && selected.size >= max);
    btn.textContent = active ? "В сравнении" : "Сравнить";
    btn.setAttribute("aria-label", (active ? "Убрать из сравнения" : "Добавить в сравнение") +
      " — " + btn.dataset.product + ", " + btn.dataset.supplier);
  }
  function syncButtons() {
    for (const btn of document.querySelectorAll(".compare-toggle")) syncButton(btn);
  }
  function button(item) {
    const btn = element("button", "compare-toggle");
    btn.type = "button";
    btn.dataset.compareKey = item.key;
    btn.dataset.supplier = item.supplier;
    btn.dataset.product = item.product;
    syncButton(btn);
    btn.addEventListener("click", () => {
      if (saving) return;
      if (selected.has(item.key)) selected.delete(item.key);
      else if (selected.size < max) selected.set(item.key, item);
      render();
      syncButtons();
      feedback("В сравнении предложений: " + selected.size + " из " + max + ".");
    });
    return btn;
  }
  function refreshSelection(records) {
    if (!selected.size) return;
    const fresh = new Map();
    for (const supplier of records) {
      const base = Object.hasOwn(supplier, "baseSupplier") ? supplier.baseSupplier : supplier;
      for (const product of base?.products ?? []) {
        const item = seed(supplier, product);
        if (selected.has(item.key)) fresh.set(item.key, item);
      }
      for (const offer of supplier.offers ?? []) {
        const item = imported(supplier, offer);
        if (selected.has(item.key)) fresh.set(item.key, item);
      }
    }
    for (const key of selected.keys()) {
      if (fresh.has(key)) selected.set(key, fresh.get(key));
      else selected.delete(key);
    }
    render();
  }
  function updateRequest(city, volume, invalid) {
    if (request.city === city && Object.is(request.volume, volume) && request.invalid === invalid) return;
    request = { city, volume, invalid };
    render();
  }
  function volumeFit(minimum, volume) {
    if (volume === null) return "Задайте объём заказа";
    if (minimum === null) return "Уточнить минимальную партию";
    return volume >= minimum ? "Подходит по объёму" : "Объём меньше минимальной партии";
  }
  function cityFit(item) {
    if (!request.city) return "Город не задан";
    if (item.cities.some(city => norm(city) === norm(request.city))) return "Город указан поставщиком";
    if (item.nationwide) return "Заявлены поставки по России. Маршрут уточнить";
    return "Уточнить доставку в выбранный город";
  }
  function sourceNode(value) {
    if (value === "https://mill.example/opt" && !localFile) {
      const link = createLink("/api/site-demo?url=" + encodeURIComponent(value), "Учебная страница · " + value, "source");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }
    return webLink(value, value) || document.createTextNode(value || "Уточнить");
  }
  function phoneNode(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (!/^[+\d ()-]+$/.test(value) || digits.length < 7 || digits.length > 15) return document.createTextNode(value || "Уточнить");
    const target = /^[78]\d{10}$/.test(digits) ? "+7" + digits.slice(1) : (value.startsWith("+") ? "+" : "") + digits;
    return createLink("tel:" + target, value, "contact-link");
  }
  function quotedPrice(item) {
    return Number.isFinite(item.price) && item.unit ? measured(item.price, "₽/" + item.unit) : "Уточнить";
  }
  function description(item) {
    const pack = item.packKg === null ? "" : ", " + measured(item.packKg, "кг");
    const price = item.price === null ? "" : ", " + quotedPrice(item);
    return item.supplier + " — " + item.product + pack + price + " · " + item.type;
  }
  function renderTable(items) {
    const table = get("comparison-table");
    table.replaceChildren();
    const head = table.createTHead().insertRow();
    const first = element("th", "", "Условия");
    first.scope = "col";
    head.append(first);
    for (const [index, item] of items.entries()) {
      const cell = element("th");
      cell.scope = "col";
      cell.append(element("span", "compare-company", (index + 1) + ". " + item.supplier), element("span", "compare-product", item.product));
      const remove = element("button", "mapping-link", "Убрать");
      remove.type = "button";
      remove.dataset.removeOffer = item.key;
      remove.disabled = saving;
      remove.setAttribute("aria-label", "Убрать из сравнения — " + item.product + ", " + item.supplier);
      remove.onclick = () => {
        selected.delete(item.key); render(); syncButtons();
        const fallback = [...document.querySelectorAll(".compare-toggle")].find(b => b.dataset.compareKey === item.key);
        (selected.size ? get("comparison-panel") : fallback || get("directory")).focus();
        feedback("Предложение убрано. В сравнении: " + selected.size + ".");
      };
      cell.append(remove);
      head.append(cell);
    }
    const body = table.createTBody();
    const rows = [
      ["Тип предложения", item => item.type],
      ["Фасовка", item => measured(item.packKg, "кг")],
      ["Цена поставщика", quotedPrice],
      ["Цена за кг", item => measured(item.pricePerKg, "₽/кг")],
      ["Минимальная партия", item => measured(item.minTonnes, "т")],
      [Number.isFinite(request.volume) && !request.invalid ? "Ваш объём · " + measured(request.volume, "т") : "Ваш объём",
        item => request.invalid ? "Исправьте объём заказа" : volumeFit(item.minTonnes, request.volume)],
      ["Условия доставки", item => item.delivery],
      [request.city ? "Доставка · " + request.city : "Город доставки", cityFit],
      ["Телефон", item => phoneNode(item.phone)],
      ["Источник", item => sourceNode(item.source)]
    ];
    for (const [label, content] of rows) {
      const tr = body.insertRow();
      const th = element("th", "", label);
      th.scope = "row";
      tr.append(th);
      for (const item of items) tr.insertCell().append(content(item));
    }
  }
  function render() {
    const items = [...selected.values()];
    const panel = get("comparison-panel");
    panel.hidden = items.length === 0;
    get("comparison-tray").hidden = panel.hidden;
    get("comparison-count").textContent = String(items.length);
    get("comparison-jump").textContent = "Перейти к сравнению · " + items.length + " из 3";
    const select = get("comparison-select");
    const previous = select.value;
    select.replaceChildren(new Option("Выберите предложение", ""));
    for (const [index, item] of items.entries()) select.add(new Option((index + 1) + ". " + description(item), item.key));
    select.value = selected.has(previous) ? previous : "";
    get("choice-local").hidden = !localFile;
    get("choice-form").hidden = items.length < 2 || localFile;
    select.disabled = saving;
    get("choice-note").disabled = saving;
    get("choice-save").disabled = saving || !select.value || request.invalid || localFile;
    if (!items.length) return;
    get("comparison-hint").textContent = items.length === 1 ? "Добавьте ещё одно предложение из каталога."
      : items.length === 3 ? "Выбраны три предложения. Чтобы добавить другое, уберите одно из выбранных." : "Можно добавить третье предложение.";
    renderTable(items);
  }
  function showSaved(record) {
    if (!record) return;
    hasSavedChoice = true;
    const content = get("saved-choice-content");
    const name = element("p", "saved-product", record.supplier + " — " + record.product);
    const details = element("dl", "saved-facts");
    const savedAt = new Date(record.savedAt);
    if (Number.isFinite(savedAt.getTime())) addDetail(details, "Дата выбора", savedAt.toLocaleString("ru"));
    addDetail(details, "Фасовка", measured(record.packKg, "кг"));
    addDetail(details, "Цена поставщика", quotedPrice(record));
    addDetail(details, "Цена за кг", measured(record.pricePerKg, "₽/кг"));
    addDetail(details, "Минимальная партия", measured(record.minTonnes, "т"));
    addDetail(details, "Запрошенный объём", record.volume === null ? "Не задан" : measured(record.volume, "т") + " · " + volumeFit(record.minTonnes, record.volume));
    addDetail(details, "Запрошенный город", record.city || "Не задан");
    addDetail(details, "Доставка", record.delivery || "Уточнить");
    addDetail(details, "Телефон", phoneNode(record.phone));
    addDetail(details, "Источник", sourceNode(record.source));
    addDetail(details, "Заметка", record.note || "Без заметки");
    content.replaceChildren(name, details);
    get("saved-choice").hidden = false;
    get("choice-save").textContent = "Обновить сохранённый выбор";
  }
  async function save(event) {
    event.preventDefault();
    const item = selected.get(get("comparison-select").value);
    if (!item || saving || selected.size < 2 || localFile || request.invalid) return;
    const { supplier, product, source, packKg, price, unit, pricePerKg, minTonnes, delivery, phone } = item;
    const payload = { supplier, product, source, packKg, price, unit, pricePerKg, minTonnes, delivery, phone,
      note: get("choice-note").value.trim(), city: request.city, volume: request.volume };
    saving = true;
    choiceVersion++;
    render(); syncButtons();
    feedback("Сохраняем выбор…");
    try {
      const response = await fetch("/api/choice", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok || !body.choice) throw new Error(typeof body.error === "string" ? body.error : "Сервер не подтвердил сохранение.");
      showSaved(body.choice);
      feedback("Выбор сохранён.");
    } catch (error) {
      feedback("Не удалось сохранить выбор. " + error.message);
    } finally { saving = false; render(); syncButtons(); }
  }
  function init() {
    get("choice-form").addEventListener("submit", save);
    get("comparison-select").addEventListener("change", () => {
      get("choice-save").disabled = !get("comparison-select").value || request.invalid || saving || localFile;
    });
    if (localFile) return;
    const version = choiceVersion;
    fetch("/api/choice", { cache: "no-store" }).then(async res => {
      if (!res.ok) throw new Error();
      const { choice } = await res.json();
      if (version === choiceVersion && !hasSavedChoice) showSaved(choice);
    }).catch(() => { if (version === choiceVersion) feedback("Не удалось загрузить сохранённый выбор."); });
  }
  return { button, seed, imported, updateRequest, refreshSelection, init };
})();
