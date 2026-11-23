"use strict";

(() => {
  if (location.protocol === "file:") return;
  const byId = id => document.getElementById(id);
  const controls = byId("import-controls");
  const fileInput = byId("import-file");
  const sheetInput = byId("import-sheet");
  const config = byId("import-config");
  const mappingBox = byId("import-mapping");
  const unresolvedBox = byId("mapping-unresolved");
  const settings = byId("mapping-settings");
  const toggle = byId("mapping-toggle");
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
  const requiredKeys = ["company", "product", "category"];
  const titles = new Map(fields.map(([key, title]) => [key, title]));
  let columns = [];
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
  function setSettings(open) {
    settings.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }

  function assignColumns(onLoad = false) {
    invalidatePreview();
    const mapping = {};
    const conflicts = new Set();
    let skipped = 0;
    for (const column of columns) {
      const field = column.select.value;
      if (!field) continue;
      if (field === "skip") skipped++;
      else if (field in mapping) conflicts.add(field);
      else mapping[field] = column.index;
    }
    const unresolved = columns.filter(column => !column.select.value || conflicts.has(column.select.value));
    const wasFocused = document.activeElement;
    for (const column of columns) {
      const conflict = conflicts.has(column.select.value);
      column.select.setAttribute("aria-invalid", String(conflict));
      const parent = !column.select.value || conflict ? unresolvedBox : mappingBox;
      if (column.label.parentElement !== parent) {
        const after = [...parent.children].find(label => Number(label.dataset.index) > column.index);
        parent.insertBefore(column.label, after ?? null);
      }
    }
    unresolvedBox.hidden = !unresolvedBox.children.length;
    if (onLoad) setSettings(false);
    if (!onLoad && columns.some(col => col.select === wasFocused) && document.activeElement !== wasFocused) {
      if (wasFocused.closest("[hidden]")) (unresolvedBox.querySelector("select") ?? toggle).focus();
      else wasFocused.focus();
    }
    const mapped = columns.length - unresolved.length - skipped;
    const summary = byId("mapping-summary");
    summary.textContent = unresolved.length
      ? `Не распознано: ${unresolved.length} из ${columns.length}`
      : `Распознано ${mapped} из ${columns.length}`;
    if (skipped) summary.textContent += ` · Пропущено: ${skipped}`;
    const names = byId("mapping-unmatched");
    names.hidden = !unresolved.length;
    names.textContent = unresolved.map(col => col.labelText).join(", ");
    const issues = [];
    const missing = requiredKeys.filter(key => !(key in mapping)).map(key => titles.get(key));
    if (missing.length) issues.push("Укажите обязательные поля: " + missing.join(", ") + ".");
    if (conflicts.size) issues.push("Несколько колонок назначены одному полю: " + [...conflicts].map(key => titles.get(key)).join(", ") + ".");
    const problems = byId("mapping-problems");
    problems.textContent = issues.join(" ");
    problems.hidden = !issues.length;
    const noData = sheet().rows.length <= 1;
    byId("preview-import").disabled = noData || !!issues.length;
    if (noData) announce("На этом листе нет строк данных.", true);
    else if (issues.length) announce("");
    else inspect();
  }

  function renderSheet() {
    invalidatePreview();
    const { rows } = sheet();
    const headers = rows[0] ?? [];
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const columnNames = Array.from({ length: width }, (_, index) => {
      const header = headers[index];
      return String(header?.error ?? header ?? "").trim() || "Без названия";
    });
    byId("import-sample").replaceChildren(table(columnNames, rows.slice(1, 4)));
    mappingBox.replaceChildren();
    unresolvedBox.replaceChildren();
    const guesses = columnNames.map(name =>
      fields.find(([key, , aliases]) => [key, ...aliases].some(alias => word(alias) === word(name)))?.[0]
    );
    const counts = new Map();
    for (const key of guesses) if (key) counts.set(key, (counts.get(key) || 0) + 1);
    columns = columnNames.map((name, index) => {
      const labelText = name + " (колонка " + (index + 1) + ")";
      const label = element("label", "", labelText);
      label.dataset.index = String(index);
      const select = element("select");
      select.dataset.column = String(index);
      select.add(new Option("Выберите поле", ""));
      select.add(new Option("Пропустить", "skip"));
      for (const [key, title] of fields) select.add(new Option(title, key));
      const guess = guesses[index];
      if (guess && counts.get(guess) === 1) select.value = guess;
      select.addEventListener("change", () => assignColumns());
      label.append(select);
      return { labelText, index, label, select };
    });
    config.hidden = false;
    assignColumns(true);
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
    for (const { index, select } of columns) {
      const key = select.value;
      if (!key || key === "skip") continue;
      if (key in mapping) throw new Error("Каждое поле каталога можно назначить только одной колонке.");
      mapping[key] = index;
    }
    if (!requiredKeys.every(key => key in mapping)) throw new Error("Сопоставьте все обязательные поля.");
    const rows = sheet().rows.slice();
    rows[0] = Array.from({ length: columns.length }, (_, index) => rows[0][index] ?? "");
    return { filename: fileInput.files[0].name, sheet: sheet().name, rows, mapping };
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
    const omitted = columns.filter(column => !column.select.value || column.select.value === "skip");
    const omissions = byId("commit-omissions");
    omissions.hidden = !omitted.length;
    omissions.textContent = omitted.length ? "При импорте будут пропущены колонки: " + omitted.map(c => c.labelText).join(", ") + "." : "";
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
  toggle.addEventListener("click", () => setSettings(settings.hidden));
  byId("preview-import").addEventListener("click", inspect);
  confirm.addEventListener("click", commit);
  refreshCatalogue().catch(error => {
    byId("import-panel").open = true;
    announce("Сохранённый каталог недоступен. " + error.message, true);
  });
})();
