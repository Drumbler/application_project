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
  const sheetsState = new WeakMap();
  let editing = null;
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
    editing = null;
    confirm.disabled = true;
    preview.hidden = true;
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
  function sheetState() {
    const current = sheet();
    if (!sheetsState.has(current)) sheetsState.set(current, { edits: new Map(), selections: null, page: 0 });
    return sheetsState.get(current);
  }
  function setSettings(open) {
    settings.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }

  function assignColumns(onLoad = false) {
    invalidatePreview();
    sheetState().selections = columns.map(col => col.select.value);
    if (!onLoad) page = sheetState().page = 0;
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
    const state = sheetState();
    page = state.page;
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
      if (state.selections) select.value = state.selections[index];
      else if (guess && counts.get(guess) === 1) select.value = guess;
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
    const edits = [];
    for (const { row, column, original, value } of sheetState().edits.values()) {
      if (rows[row - 1] === sheet().rows[row - 1]) rows[row - 1] = rows[row - 1].slice();
      rows[row - 1][column] = value;
      edits.push({ row, column, original });
    }
    return { filename: fileInput.files[0].name, sheet: sheet().name, rows, mapping, edits };
  }
  async function send(path, payload) {
    return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  }
  function focusMapping(field) {
    setSettings(true);
    const target = columns.find(column => column.select.value === field)?.select
      ?? unresolvedBox.querySelector("select") ?? mappingBox.querySelector("select") ?? toggle;
    target.focus();
  }

  function createEditor(item, column) {
    const editor = element("form", "cell-editor");
    editor.id = "cell-editor";
    const label = element("label", "", `${titles.get(item.field)} · строка ${item.row}, колонка ${column + 1}`);
    label.htmlFor = "cell-value";
    const input = element("input");
    input.id = "cell-value";
    const value = inspected.payload.rows[item.row - 1][column];
    input.value = value && typeof value === "object" ? "" : String(value ?? "");
    const reason = element("p", "edit-reason", item.reason);
    reason.id = "cell-reason";
    input.setAttribute("aria-describedby", reason.id);
    editor.append(label, input, reason);
    if (item.field === "company") {
      const datalist = element("datalist");
      datalist.id = "company-suggestions";
      const candidates = inspected.payload.rows.slice(1).map(row => row[column]).concat(suppliersList.map(s => s.name));
      const names = new Set(candidates.filter(v => typeof v === "string").map(s => s.trim()).filter(Boolean));
      for (const name of [...names].sort((a, b) => a.localeCompare(b, "ru"))) datalist.append(new Option(name));
      input.setAttribute("list", datalist.id);
      editor.append(datalist);
    }
    const apply = element("button", "primary-action", "Применить");
    apply.type = "submit";
    apply.id = "cell-apply";
    const cancel = element("button", "reset", "Отмена");
    cancel.id = "cell-cancel";
    cancel.type = "button";
    const actions = element("div", "import-actions");
    actions.append(apply, cancel);
    editor.append(actions);
    cancel.addEventListener("click", () => {
      editing = null;
      showPage();
      byId("import-results").querySelector(`[data-edit-row="${item.row}"][data-edit-field="${item.field}"]`)?.focus();
    });
    input.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); cancel.click(); }
    });
    editor.addEventListener("submit", event => {
      event.preventDefault();
      const original = sheet().rows[item.row - 1][column] ?? null;
      const edits = sheetState().edits;
      const key = item.row + ":" + column;
      const unchanged = String(original ?? "") === input.value && (original === null || typeof original !== "object");
      if (unchanged) {
        edits.delete(key);
      } else {
        edits.set(key, { row: item.row, column, original, value: input.value });
      }
      inspect(item.row);
    });
    return editor;
  }

  function showPage() {
    const { items, counts } = inspected.result;
    page = Math.max(0, Math.min(page, Math.ceil(items.length / pageSize) - 1));
    sheetState().page = page;
    byId("import-summary").textContent = `Добавить: ${counts.added} · Обновить: ${counts.updated} · Без изменений: ${counts.unchanged} · Ошибок: ${counts.invalid}`;
    const commonMissingField = items.length && requiredKeys.find(field =>
      items.every(item => !String(inspected.payload.rows[item.row - 1]?.[inspected.payload.mapping[field]] ?? "").trim())
    );
    const verifyMapping = byId("verify-mapping");
    verifyMapping.hidden = !commonMissingField;
    verifyMapping.onclick = () => focusMapping(commonMissingField);
    const slice = items.slice(page * pageSize, (page + 1) * pageSize);
    const grid = table(["Строка", "Действие", "Поставщик", "Товар", "Цена", "Пояснение"], slice.map(item => [
      item.row, labels[item.status], item.company, item.product,
      item.price != null && item.price !== "" ? String(item.price) + " ₽ / " + (item.unit || "?") : "—",
      item.reason
    ]));
    const resultRows = [...grid.tBodies[0].rows];
    const fieldByColumn = new Map(Object.entries(inspected.payload.mapping).map(([field, index]) => [index, field]));
    const correctedFields = new Map();
    for (const edit of inspected.payload.edits) {
      const key = fieldByColumn.get(edit.column);
      if (!key) continue;
      if (!correctedFields.has(edit.row)) correctedFields.set(edit.row, []);
      correctedFields.get(edit.row).push(key);
    }
    slice.forEach((item, index) => {
      const tr = resultRows[index];
      tr.dataset.sourceRow = String(item.row);
      tr.tabIndex = -1;
      const failedField = item.status === "invalid" && titles.has(item.field) ? item.field : null;
      const available = new Set(failedField ? [failedField] : []);
      for (const field of correctedFields.get(item.row) ?? []) available.add(field);
      for (const field of available) {
        const isMapped = Number.isInteger(inspected.payload.mapping[field]);
        let text = "Изменить правку: " + titles.get(field);
        if (field === failedField) text = isMapped ? "Исправить" : "Настроить соответствие";
        const action = element("button", "mapping-link cell-edit", text);
        action.type = "button";
        action.dataset.editRow = String(item.row);
        action.dataset.editField = field;
        action.setAttribute("aria-label", `${text}, поле «${titles.get(field)}», строка ${item.row}`);
        action.disabled = Boolean(editing);
        action.onclick = () => {
          if (!isMapped) { focusMapping(field); return; }
          editing = { row: item.row, field };
          showPage();
          byId("cell-value").focus();
        };
        tr.lastElementChild.append(action);
      }
      if (editing?.row === item.row) {
        const editRow = document.createElement("tr");
        const editCell = editRow.insertCell();
        editCell.colSpan = tr.cells.length;
        editCell.append(createEditor({ ...item, field: editing.field }, inspected.payload.mapping[editing.field]));
        tr.after(editRow);
      }
    });
    byId("import-results").replaceChildren(grid);
    const nav = byId("import-pages");
    nav.replaceChildren();
    if (items.length > pageSize) {
      const previous = element("button", "reset", "Предыдущие"); previous.type = "button"; previous.disabled = !!editing || page === 0;
      const next = element("button", "reset", "Следующие"); next.type = "button"; next.disabled = !!editing || (page + 1) * pageSize >= items.length;
      previous.onclick = () => { page--; showPage(); };
      next.onclick = () => { page++; showPage(); };
      nav.append(previous, element("span", "", `${page * pageSize + 1}–${Math.min(items.length, (page + 1) * pageSize)} из ${items.length}`), next);
    }
    confirm.disabled = !!editing || counts.added + counts.updated === 0;
    const omitted = columns.filter(column => !column.select.value || column.select.value === "skip");
    const omissions = byId("commit-omissions");
    omissions.hidden = !omitted.length;
    omissions.textContent = omitted.length ? "При импорте будут пропущены колонки: " + omitted.map(c => c.labelText).join(", ") + "." : "";
    preview.hidden = false;
  }
  async function inspect(focusRow) {
    invalidatePreview();
    const version = revision;
    try {
      const payload = getPayload();
      announce("Проверяем строки…");
      const result = await send("/api/preview", payload);
      if (version !== revision) return;
      inspected = { payload, result };
      showPage();
      if (Number.isInteger(focusRow)) {
        byId("import-results").querySelector(`[data-source-row="${focusRow}"]`)?.focus();
      }
      announce(result.counts.invalid ? "Строки с ошибками будут пропущены." : "Проверка завершена.");
    } catch (error) { if (version === revision) announce(error.message, true); }
  }
  async function commit() {
    if (editing || !inspected || controls.disabled || confirm.disabled) return;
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
