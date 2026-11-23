"use strict";

const { parsePage, extractSite } = require("./site-extract.cjs");
const { websiteUrl, readPublicPage } = require("./public-page.cjs");
const { demoSites } = require("./demo-sites.cjs");

function siteModes() {
  return {
    openai: Boolean(process.env.OPENAI_API_KEY?.trim()), ollama: Boolean(process.env.OLLAMA_MODEL?.trim()),
    demoUrls: [...demoSites.keys()], examples: ["https://bavly-muka.ru/", "https://dov-muka.ru/"]
  };
}

async function collectSite(input, options = {}) {
  const { mode, url } = input;
  const modes = siteModes();
  if (!["rules", "openai", "ollama"].includes(mode)) throw Error("Выберите способ обработки.");
  if (mode === "openai" && !modes.openai) throw Error("OpenAI API не настроен. Выберите режим без ключа или задайте OPENAI_API_KEY.");
  if (mode === "ollama" && !modes.ollama) throw Error("Локальная модель не настроена. Задайте OLLAMA_MODEL и запустите Ollama.");
  const entry = websiteUrl(url).href;
  const read = options.read || readPublicPage;
  const first = demoSites.has(entry) ? { url: entry, html: demoSites.get(entry) } : await read(entry);
  const pages = [parsePage(first.html, first.url)];
  const warnings = [];
  if (!demoSites.has(entry)) {
    const home = new URL(first.url);
    const visited = new Set([first.url]);
    const follow = [];
    for (const pattern of [/продукц|каталог|ассортимент|product|catalog|flour/i, /контакт|contact|отдел продаж/i]) {
      for (const link of pages[0].links || []) {
        let target;
        try { target = websiteUrl(new URL(link.url, home).href); } catch { continue; }
        if (target.origin !== home.origin || visited.has(target.href) || !pattern.test(link.label + " " + target.pathname)) continue;
        visited.add(target.href); follow.push(target.href); break;
      }
    }
    const extra = await Promise.allSettled(follow.map(target => read(target, home.origin)));
    for (const [index, result] of extra.entries()) {
      if (result.status === "fulfilled") pages.push(parsePage(result.value.html, result.value.url));
      else warnings.push("Дополнительная страница " + new URL(follow[index]).pathname + " недоступна.");
    }
  }
  const extracted = await extractSite(pages, mode);
  if (!extracted?.company || !extracted.offers?.length) throw Error("Подтверждённые предложения муки не найдены.");
  return { extracted, warnings };
}

module.exports = { collectSite, siteModes };
