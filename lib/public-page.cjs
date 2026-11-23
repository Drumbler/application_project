"use strict";

const dns = require("node:dns").promises;
const http = require("node:http");
const https = require("node:https");
const ipaddr = require("ipaddr.js");

function websiteUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw Error("Укажите ссылку HTTP или HTTPS.");
  let url;
  try { url = new URL(value.trim()); } catch { throw Error("Некорректная ссылка. Укажите полный адрес сайта."); }
  if (!["https:", "http:"].includes(url.protocol) || url.port || url.username || url.password) {
    throw Error("Нужна публичная страница HTTP или HTTPS на стандартном порту, без логина и пароля.");
  }
  url.hash = "";
  return url;
}

function publicAddress(address) {
  const ip = ipaddr.parse(address);
  if (ip.kind() === "ipv6" && !ip.match(ipaddr.parse("2000::"), 3)) return false;
  return ip.range() === "unicast";
}

async function readOnce(url, deadline) {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const literal = ipaddr.isValid(hostname);
  let addresses = literal
    ? [{ address: hostname, family: ipaddr.parse(hostname).kind() === "ipv4" ? 4 : 6 }]
    : await dns.lookup(hostname, { all: true }).catch(() => { throw Error("Не удалось найти адрес сайта (DNS)."); });
  // Some VPN clients replace DNS answers with synthetic 198.18/15 addresses.
  // Opt in to a public lookup; never connect to the synthetic address itself.
  const synthetic = !literal && addresses.length && addresses.every(({address}) =>
    ipaddr.IPv4.isValid(address) && ipaddr.parse(address).match(ipaddr.parse("198.18.0.0"), 15));
  if (synthetic) {
    if (process.env.SITE_PUBLIC_DNS !== "google") throw Error("DNS вернул служебный адрес VPN. Проверьте DNS или настройте SITE_PUBLIC_DNS (см. README).");
    const lookup = await fetch("https://dns.google/resolve?type=A&name=" + encodeURIComponent(hostname), { signal: deadline, redirect: "error" });
    if (!lookup.ok) throw Error("Публичный DNS недоступен.");
    const answers = (await lookup.json()).Answer || [];
    addresses = answers.filter(a => a.type === 1 && ipaddr.IPv4.isValid(a.data)).map(a => ({address: a.data, family: 4}));
  }
  if (!addresses.length || !addresses.every(item => publicAddress(item.address))) throw Error("Доступ разрешён только к публичным сайтам.");
  deadline.throwIfAborted();
  const chosen = addresses.find(item => item.family === 4) || addresses[0];
  // Reuse the verified DNS answer for the connection; preserve TLS hostname.
  const transport = url.protocol === "https:" ? https : http;
  const response = await new Promise((resolve, reject) => {
    const request = transport.get(url, {
      agent: false, signal: deadline, autoSelectFamily: false, family: chosen.family,
      lookup: (_host, options, done) => options.all ? done(null, [chosen]) : done(null, chosen.address, chosen.family),
      headers: { Accept: "text/html,application/xhtml+xml", "Accept-Encoding": "identity", "User-Agent": "Mukosvod/0.4 supplier-catalog" }
    }, resolve);
    request.on("error", () => reject(Error(deadline.aborted ? "Истекло время ожидания сайта." : "Не удалось подключиться к сайту.")));
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
    response.destroy();
    return { redirect: websiteUrl(new URL(response.headers.location, url).href) };
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy(); throw Error("Сайт ответил HTTP " + response.statusCode + ".");
  }
  const type = response.headers["content-type"] || "";
  if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
    response.destroy(); throw Error("По ссылке нет HTML-страницы.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) { response.destroy(); throw Error("Размер HTML превышает 2 МиБ."); }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  const encoding = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1]
    || /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(buffer.subarray(0, 4096).toString("latin1"))?.[1] || "utf-8";
  let decoder;
  try { decoder = new TextDecoder(encoding); } catch { decoder = new TextDecoder(); }
  return { url: url.href, html: decoder.decode(buffer) };
}

async function readPublicPage(input, sameOrigin) {
  let url = websiteUrl(input);
  const signal = AbortSignal.timeout(9000);
  const timeout = new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("Истекло время ожидания сайта.")), { once: true }));
  for (let hop = 0; hop < 5; hop++) {
    if (sameOrigin && url.origin !== sameOrigin) throw Error("Дополнительная страница ведёт на другой сайт.");
    const page = await Promise.race([readOnce(url, signal), timeout]);
    if (!page.redirect) return page;
    url = page.redirect;
  }
  throw Error("Слишком много перенаправлений.");
}

module.exports = { websiteUrl, readPublicPage };
