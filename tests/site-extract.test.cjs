const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePage, extractSite } = require("../lib/site-extract.cjs");
const { collectSite } = require("../lib/site-import.cjs");

const home = "https://mill.test/";
const pricePage = home + "catalog/flour";
const company = "Мельница Сосновая";
const product = "Мука ржаная обдирная";
const quote = "Мука ржаная обдирная";
const homeHtml = `<html lang="ru"><head><title>${company}</title>
  <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: company })}</script>
  </head><body><h1>${company}</h1><p>Производитель и поставщик муки.</p><a href="/catalog/flour">Каталог муки</a></body></html>`;
const catalogHtml = `<html lang="ru"><head><title>Каталог — ${company}</title>
  <script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "Product", name: product,
    offers: { "@type": "Offer", price: "1250", priceCurrency: "RUB" }
  })}</script></head><body><h1>Каталог</h1><h2>${product}</h2>
  <p>Цена партии по запросу. Товар: ${quote}.</p></body></html>`;

test("HTML-ссылки разрешаются относительно страницы, предложение содержит подтверждённый товар и источник", async () => {
  const pages = [parsePage(homeHtml, home), parsePage(catalogHtml, pricePage)];
  assert.ok(pages[0].links.some(link => link.url === pricePage && /Каталог/.test(link.label)));
  const result = await extractSite(pages);
  assert.equal(result.company, company);
  const offer = result.offers.find(item => item.product === product);
  assert.ok(offer && offer.sourceUrl === pricePage && offer.evidence);
  assert.ok(offer.unit !== "кг", "Цена без указанной единицы не является ценой килограмма");
});

test("Сбор проходит по ссылке на каталог того же сайта и сохраняет источник конкретной позиции", async () => {
  const calls = [];
  const result = await collectSite({ url: home, mode: "rules" }, { read: async (url, origin) => {
    calls.push([url, origin]);
    assert.ok([home, pricePage].includes(url));
    return { url, html: url === home ? homeHtml : catalogHtml };
  } });
  assert.deepEqual(calls, [[home, undefined], [pricePage, new URL(home).origin]]);
  assert.equal(result.extracted.offers[0].sourceUrl, pricePage);
});

test("Явно отсутствующая позиция не добавляется повторно из видимого заголовка", async () => {
  const unavailable = catalogHtml
    .replace('"priceCurrency":"RUB"', '"priceCurrency":"RUB","availability":"https://schema.org/OutOfStock"')
    .replace("Цена партии по запросу.", "Нет в наличии.");
  const pages = [parsePage(homeHtml, home), parsePage(unavailable, pricePage)];
  await assert.rejects(extractSite(pages), /не найдены|нет предложений/i);
});

test("Статья о муке не становится предложением поставщика", async () => {
  const source = parsePage("<title>Как приготовить хлеб</title><h2>Мука ржаная</h2><p>Купить муку для рецепта</p>", home + "recipes/bread");
  await assert.rejects(extractSite([source]), /статьи|рецепты/i);
});

for (const mode of ["openai", "ollama"]) {
  test(`Транспорт ${mode} получает страницы и возвращает только подтверждённые предложения`, async () => {
    const pages = [parsePage(homeHtml, home), parsePage(catalogHtml, pricePage)];
    const generated = {
      company, companySourceUrl: home,
      offers: [
        { product, sourceUrl: pricePage, evidence: quote },
        { product: "Мука из амаранта", sourceUrl: pricePage, evidence: "Несуществующая строка" },
        { product, sourceUrl: "https://other.test/", evidence: quote }
      ]
    };
    let called = 0;
    const result = await extractSite(pages, mode, {
      env: { OPENAI_API_KEY: "fixture-key", OPENAI_MODEL: "fixture-model", OLLAMA_MODEL: "fixture-model" },
      fetchImpl: async (url, options) => {
        called++;
        assert.equal(options.method, "POST");
        const body = JSON.parse(options.body);
        assert.equal(body.model, "fixture-model");
        assert.match(JSON.stringify(body), /Мука ржаная обдирная/);
        if (mode === "openai") {
          assert.equal(String(url), "https://api.openai.com/v1/responses");
          assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-key");
          assert.equal(body.text.format.type, "json_schema");
        } else {
          assert.equal(String(url), "http://127.0.0.1:11434/api/chat");
          assert.equal(body.stream, false);
          assert.equal(body.format.type, "object");
        }
        const text = JSON.stringify(generated);
        const envelope = mode === "openai" ? { output: [{ type: "message", content: [{ type: "output_text", text }] }] } : { message: { content: text } };
        return Response.json(envelope);
      }
    });
    assert.equal(called, 1);
    assert.equal(result.company, company);
    assert.deepEqual(result.offers.map(item => item.product), [product]);
    assert.equal(result.offers[0].sourceUrl, pricePage);
  });
}

test("Отказ провайдера и неверный формат ответа получают понятную причину", async () => {
  const pages = [parsePage(homeHtml, home), parsePage(catalogHtml, pricePage)];
  await assert.rejects(extractSite(pages, "openai", {
    env: {}, fetchImpl: () => assert.fail("Без ключа обращение к провайдеру не требуется")
  }), /OPENAI_API_KEY/);
  await assert.rejects(extractSite(pages, "ollama", {
    env: { OLLAMA_MODEL: "fixture" }, fetchImpl: async () => new Response("", { status: 503 })
  }), /Ollama.*503/i);
  await assert.rejects(extractSite(pages, "openai", {
    env: { OPENAI_API_KEY: "fixture-key" }, fetchImpl: async () => Response.json({ output: [] })
  }), /структурированн/i);
});
