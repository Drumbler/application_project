"use strict";

(() => {
  if (location.protocol === "file:") return;
  const byId = id => document.getElementById(id);
  const urls = byId("site-urls");
  const mode = byId("site-mode");
  const controls = byId("site-controls");
  const status = byId("site-status");
  const results = byId("site-results");
  const states = {
    waiting: "В очереди", working: "Обработка", added: "Добавлено",
    updated: "Обновлено", unchanged: "Без изменений", skipped: "Пропущено"
  };
  let entries = [];
  let busy = false;
  let demoUrls = [];
  let examples = [];
  let reportVersion = 0;
  let showingHistory = false;
  async function request(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Сервер не смог выполнить запрос.");
    return data;
  }
  function render() {
    results.replaceChildren();
    for (const entry of entries) {
      const item = element("li");
      item.dataset.status = entry.state;
      item.append(element("span", "", entry.url));
      const label = [states[entry.state], entry.company].filter(Boolean).join(" · ");
      item.append(element("strong", "", label));
      if (entry.at) {
        const stamp = new Date(entry.at).toLocaleString("ru");
        item.append(element("small", "", stamp + " · " + ({ rules: "по правилам", openai: "OpenAI", ollama: "Ollama" }[entry.mode] || entry.mode)));
      }
      if (entry.reason) item.append(element("small", "", entry.reason));
      if (entry.state === "skipped") {
        const retry = element("button", "reset site-retry", "Повторить");
        retry.type = "button";
        retry.setAttribute("aria-label", "Повторить обработку " + entry.url);
        retry.disabled = busy;
        retry.onclick = () => run([entry]);
        item.append(retry);
      }
      results.append(item);
    }
  }
  function progress() {
    const totals = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
    for (const entry of entries) if (Object.hasOwn(totals, entry.state)) totals[entry.state]++;
    const done = Object.values(totals).reduce((sum, value) => sum + value, 0);
    status.textContent = `Обработано ${done} из ${entries.length}. Добавлено: ${totals.added}, обновлено: ${totals.updated}, без изменений: ${totals.unchanged}, пропущено: ${totals.skipped}.`;
  }
  async function run(batch) {
    if (busy) return;
    busy = true;
    controls.disabled = true;
    if (showingHistory) {
      entries = batch;
      showingHistory = false;
    }
    const method = mode.value;
    reportVersion++;
    const title = byId("site-report-title");
    title.hidden = false;
    title.textContent = "Результат обработки";
    let reloadFailed = false;
    try {
      for (const entry of batch) {
        Object.assign(entry, { state: "working", reason: "", company: "" });
        delete entry.at;
        render();
        progress();
        try {
          const answer = await request("/api/site-import", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: entry.url, mode: method })
          });
          if (!["added", "updated", "unchanged", "skipped"].includes(answer.status)) {
            throw new Error("Сервер вернул неизвестный результат обработки.");
          }
          Object.assign(entry, { state: answer.status, company: answer.company, reason: answer.reason });
        } catch (error) {
          entry.state = "skipped";
          entry.reason = error.message || "Ошибка при обращении к локальному серверу.";
        }
        render();
        progress();
      }
      if (batch.some(entry => entry.state !== "skipped")) {
        try { updateCatalogue((await request("/api/catalog", { cache: "no-store" })).suppliers); }
        catch { reloadFailed = true; }
      }
    } finally {
      busy = false;
      controls.disabled = false;
      render();
      progress();
      if (reloadFailed) status.textContent += " Обновите страницу, чтобы перечитать сохранённые предложения.";
    }
  }
  function populate(list, demo) {
    urls.value = list.join("\n");
    byId("site-demo-note").hidden = !demo;
    if (demo) {
      mode.value = "rules";
      byId("site-openai-note").hidden = true;
    }
    urls.focus();
  }
  byId("site-start").onclick = () => {
    if (busy) return;
    const list = urls.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!list.length || list.length > 10) {
      status.textContent = "Укажите от 1 до 10 адресов, по одному в строке.";
      urls.focus();
      return;
    }
    entries = list.map(url => ({ url, state: "waiting" }));
    run(entries);
  };
  mode.onchange = () => { byId("site-openai-note").hidden = mode.value !== "openai"; };
  byId("site-demo").onclick = () => populate(demoUrls, true);
  byId("site-examples").onclick = () => populate(examples, false);
  urls.oninput = () => { byId("site-demo-note").hidden = true; };
  byId("site-local").hidden = true;
  controls.hidden = false;
  const historyVersion = reportVersion;
  request("/api/site-history").then(({ items }) => {
    if (historyVersion !== reportVersion || !items?.length) return;
    entries = items.map(item => ({ ...item, state: item.status }));
    showingHistory = true;
    const title = byId("site-report-title");
    title.textContent = "Последние обработки · история";
    title.hidden = false;
    render();
  }).catch(() => {});
  request("/api/site-modes").then(config => {
    for (const [key, title] of [["openai", "OpenAI"], ["ollama", "Ollama"]]) {
      const option = mode.querySelector(`option[value="${key}"]`);
      option.disabled = !config[key];
      option.textContent = title + (config[key] ? " · настроено" : " · нет конфигурации");
    }
    demoUrls = config.demoUrls || [];
    examples = config.examples || [];
    byId("site-demo").disabled = !demoUrls.length;
    byId("site-examples").hidden = !examples.length;
  }).catch(() => { status.textContent = "Сведения о режимах недоступны. Можно попробовать обработку по правилам."; });
})();
