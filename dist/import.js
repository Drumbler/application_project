"use strict";

(() => {
  if (location.protocol === "file:") return;
  const byId = id => document.getElementById(id);
  const controls = byId("import-controls");
  const fileInput = byId("import-file");
  const sheetInput = byId("import-sheet");
  const config = byId("import-config");
  const mappingBox = byId("import-mapping");
  const preview = byId("import-preview");
  const confirm = byId("confirm-import");
  const message = byId("import-status");
  const fields = [
    ["company", "Поставщик", ["поставщик", "компания", "наименование поставщика", "название компании", "производитель"]],
    ["product", "Товар", ["товар", "название товара", "наименование товара", "наименование", "продукт", "номенклатура"]],
    ["category", "Категория", ["категория", "категория товара", "группа", "вид муки"]],
    ["price", "Цена, ₽", ["цена", "цена ₽", "цена руб", "стоимость", "цена за единицу", "цена с ндс"]],
    ["unit", "Единица цены", ["ед", "ед изм", "единица измерения", "единица", "единица цены", "ед цены"]],
    ["packKg", "Масса упаковки, кг", ["масса упаковки кг", "масса упаковки", "вес упаковки кг", "фасовка кг", "фасовка", "вес мешка кг"]],
    ["minTonnes", "Минимальная партия, т", ["минимальная партия т", "минимальная партия", "минимальный заказ т", "мин партия т", "мин заказ т"]],
    ["city", "Город доставки", ["город доставки", "город поставки"]],
    ["phone", "Телефон", ["телефон", "контактный телефон", "тел"]],
    ["url", "Сайт", ["сайт", "ссылка", "источник", "сайт поставщика", "url"]]
  ];
  let workbook = null;
  let page = 0;
  let inspected = null;
  let revision = 0;
  const pageSize = 25;
  const word = value => String(value ?? "").toLowerCase().replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const labels = { added: "Добавить", updated: "Обновить", unchanged: "Без изменений", invalid: "Ошибка" };

  function announce(text, error = false) {
    message.textContent = text;
    message.classList.toggle("input-error", error);
  }
  async function api(path, options) {
    const response = await fetch(path, options);
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new Error(body?.error || "Не удалось получить ответ локального сервера.");
    return body;
  }
  async function refreshCatalogue() {
    const body = await api("/api/catalog", { cache: "no-store" });
    updateCatalogue(body.suppliers);
  }
  function invalidatePreview() {
    revision++;
    inspected = null;
    preview.hidden = true;
    page = 0;
  }
  function table(headers, rows) {
    const tableNode = element("table");
    const head = tableNode.createTHead().insertRow();
    for (const header of headers) {
      const cell = element("th", "", String(header ?? ""));
      cell.scope = "col";
      head.append(cell);
    }
    const body = tableNode.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const value of row) tr.append(element("td", "", String(value?.error ?? value ?? "")));
    }
    return tableNode;
  }
  function sheet() { return workbook.sheets[Number(sheetInput.value)]; }
  function renderSheet() {
    invalidatePreview();
    const { rows } = sheet();
    const headers = rows[0] ?? [];
    const columnNames = headers.map((header, index) => String(header || "Колонка " + (index + 1)));
    byId("import-sample").replaceChildren(table(columnNames, rows.slice(1, 4)));
    mappingBox.replaceChildren();
    for (const [key, title, aliases] of fields) {
      const required = ["company", "product", "category"].includes(key);
      const label = element("label", "", title + (required ? " *" : ""));
      const select = element("select");
      select.dataset.field = key;
      select.append(new Option("Пропустить", ""));
      columnNames.forEach((name, index) => select.add(new Option(name + " (" + (index + 1) + ")", String(index))));
      const guess = headers.findIndex(name => [word(key), ...aliases.map(word)].includes(word(name)));
      if (guess >= 0) select.value = String(guess);
      select.addEventListener("change", () => { invalidatePreview(); announce(""); });
      label.append(select);
      mappingBox.append(label);
    }
    config.hidden = false;
    announce(rows.length > 1 ? "Проверьте сопоставление колонок." : "На этом листе нет строк данных.", rows.length <= 1);
    byId("preview-import").disabled = rows.length <= 1;
  }
  async function loadFile() {
    invalidatePreview();
    const version = revision;
    config.hidden = true;
    workbook = null;
    announce("");
    const file = fileInput.files[0];
    if (!file) return;
    if (!/\.(csv|xlsx)$/i.test(file.name)) { announce("Выберите файл CSV или XLSX.", true); return; }
    announce("Читаем файл…");
    try {
      const loaded = await api("/api/read?name=" + encodeURIComponent(file.name), {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file
      });
      if (version !== revision) return;
      if (!loaded.sheets?.length) throw new Error("В файле нет листов с данными.");
      workbook = loaded;
      sheetInput.replaceChildren(...loaded.sheets.map((value, index) => new Option(value.name, String(index))));
      renderSheet();
    } catch (error) { if (version === revision) announce(error.message, true); }
  }
  function getPayload() {
    const mapping = {};
    for (const input of mappingBox.querySelectorAll("select")) {
      if (input.value !== "") mapping[input.dataset.field] = Number(input.value);
    }
    for (const [key, label] of fields.slice(0, 3)) {
      if (!(key in mapping)) throw new Error("Выберите колонку для поля «" + label + "».");
    }
    if (new Set(Object.values(mapping)).size !== Object.keys(mapping).length) throw new Error("Одну колонку можно сопоставить только одному полю.");
    return { filename: fileInput.files[0].name, sheet: sheet().name, rows: sheet().rows, mapping };
  }
  async function send(path, payload) {
    return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  }
  function showPage() {
    const { items, counts } = inspected.result;
    byId("import-summary").textContent = `Добавить: ${counts.added} · Обновить: ${counts.updated} · Без изменений: ${counts.unchanged} · Ошибок: ${counts.invalid}`;
    const slice = items.slice(page * pageSize, (page + 1) * pageSize);
    byId("import-results").replaceChildren(table(["Строка", "Действие", "Поставщик", "Товар", "Цена", "Пояснение"], slice.map(item => [
      item.row, labels[item.status], item.company, item.product,
      item.price != null && item.price !== "" ? String(item.price) + " ₽ / " + (item.unit || "?") : "—",
      item.reason
    ])));
    const nav = byId("import-pages");
    nav.replaceChildren();
    if (items.length > pageSize) {
      const previous = element("button", "reset", "Предыдущие"); previous.type = "button"; previous.disabled = page === 0;
      const next = element("button", "reset", "Следующие"); next.type = "button"; next.disabled = (page + 1) * pageSize >= items.length;
      previous.onclick = () => { page--; showPage(); };
      next.onclick = () => { page++; showPage(); };
      nav.append(previous, element("span", "", `${page * pageSize + 1}–${Math.min(items.length, (page + 1) * pageSize)} из ${items.length}`), next);
    }
    confirm.disabled = counts.added + counts.updated === 0;
    preview.hidden = false;
  }
  async function inspect() {
    invalidatePreview();
    const version = revision;
    try {
      const payload = getPayload();
      announce("Проверяем строки…");
      const result = await send("/api/preview", payload);
      if (version !== revision) return;
      inspected = { payload, result };
      showPage();
      announce(result.counts.invalid ? "Строки с ошибками будут пропущены." : "Проверка завершена.");
    } catch (error) { if (version === revision) announce(error.message, true); }
  }
  async function commit() {
    if (!inspected || controls.disabled || confirm.disabled) return;
    controls.disabled = true;
    announce("Сохраняем изменения…");
    try {
      const { counts } = await send("/api/commit", inspected.payload);
      invalidatePreview();
      const saved = `Добавлено: ${counts.added}. Обновлено: ${counts.updated}. Без изменений: ${counts.unchanged}. Пропущено с ошибками: ${counts.invalid}.`;
      try { await refreshCatalogue(); announce(saved); }
      catch { announce(saved + " Обновите страницу, чтобы перечитать каталог.", true); }
    } catch (error) { announce(error.message, true); }
    finally { controls.disabled = false; }
  }
  byId("import-local").hidden = true;
  controls.hidden = false;
  fileInput.addEventListener("change", loadFile);
  sheetInput.addEventListener("change", renderSheet);
  byId("preview-import").addEventListener("click", inspect);
  confirm.addEventListener("click", commit);
  refreshCatalogue().catch(error => {
    byId("import-panel").open = true;
    announce("Сохранённый каталог недоступен. " + error.message, true);
  });
})();
