import asyncio
import json

import httpx
import pytest

from backend import public_page, sites
from backend.extract import extract_site, parse_page


def test_demo_and_weather_work_without_network(monkeypatch):
    async def no_network(*_):
        raise AssertionError("Offline demo attempted a request")

    monkeypatch.setattr(sites, "read_public_page", no_network)
    result, warnings = asyncio.run(sites.collect_site("https://mill.example/opt", "rules"))
    assert not warnings
    assert result["company"] == "Учебная мельница «Колос»"
    assert result["offers"][0]["category"] == "Пшеничная мука"
    with pytest.raises(ValueError, match="подтвердить"):
        asyncio.run(sites.collect_site("https://news.example/weather", "rules"))


def test_collection_preserves_company_and_offer_sources(monkeypatch):
    homepage = "https://testing.example/"
    product_page = homepage + "catalog/flour"
    home = '<h1>ООО «Мельница»</h1><p>Поставщик муки</p><a href="/catalog/flour">Каталог</a><a href="/contact">Контакты</a>'
    product = "<h1>Каталог</h1><h2>Мука ржаная обдирная — 38 ₽/кг</h2>"
    reads = []

    async def reader(url, same_origin=None):
        reads.append((url, same_origin))
        if url.endswith("/contact"):
            raise ValueError("Сайт недоступен.")
        return {"url": url, "html": home if url == homepage else product}

    monkeypatch.setattr(sites, "read_public_page", reader)
    result, warnings = asyncio.run(sites.collect_site(homepage, "rules"))
    assert len(reads) == 3 and reads[1][1] == "https://testing.example"
    assert result["companySourceUrl"] == homepage
    offer, = result["offers"]
    assert (offer["product"], offer["category"], offer["price"], offer["unit"], offer["sourceUrl"]) == (
        "Мука ржаная обдирная", "Ржаная мука", 38, "кг", product_page)
    assert len(warnings) == 1 and "/contact" in warnings[0]


@pytest.mark.parametrize("html,url", [
    ("<h1>ООО «Мельница»</h1><h2>Мука ржаная</h2><p>Нет в наличии</p><p>Каталог</p>", "https://example.org/"),
    ("<h1>ООО «Мельница»</h1><h2>Мука ржаная</h2><p>Купить</p>", "https://example.org/blog/recipe"),
])
def test_unavailable_and_editorial_pages_are_skipped(html, url):
    with pytest.raises(ValueError):
        asyncio.run(extract_site([parse_page(html, url)]))


@pytest.mark.parametrize("mode", ["openai", "ollama"])
def test_provider_transport_and_grounding(mode):
    url, html = next(iter(sites.DEMO_SITES.items()))
    page = parse_page(html, url)
    product = "Мука пшеничная хлебопекарная высшего сорта"
    model = {"company": "Учебная мельница «Колос»", "companySourceUrl": url, "offers": [
        {"product": product, "evidence": product, "sourceUrl": url, "price": 17},
        {"product": "Ржаная мука", "evidence": "Ржаная мука по 12 ₽/кг", "sourceUrl": url}]}

    def handler(request):
        payload = json.loads(request.content)
        assert product in json.dumps(payload, ensure_ascii=False)
        if mode == "openai":
            assert str(request.url) == "https://api.openai.com/v1/responses"
            assert request.headers["Authorization"] == "Bearer fixture"
            assert payload["text"]["format"]["strict"] and "tools" not in payload
            envelope = {"output": [{"content": [{"type": "output_text", "text": json.dumps(model)}]}]}
        else:
            assert str(request.url) == "http://127.0.0.1:11434/api/chat"
            assert payload["format"]["type"] == "object" and not payload["stream"]
            envelope = {"message": {"content": json.dumps(model)}}
        return httpx.Response(200, json=envelope)

    result = asyncio.run(extract_site([page], mode, env={"OPENAI_API_KEY": "fixture", "OLLAMA_MODEL": "fixture"},
                                      transport=httpx.MockTransport(handler)))
    offer, = result["offers"]
    assert offer["product"] == product and "price" not in offer


@pytest.mark.parametrize("address", ["0.0.0.0", "127.0.0.1", "10.0.0.1", "169.254.5.1", "198.18.1.1",
                                      "100.64.1.1", "224.0.0.1", "::1", "::ffff:192.168.1.1", "2002::1",
                                      "192.0.0.9", "192.52.193.1", "2620:4f:8000::1"])
def test_reserved_addresses(address):
    assert not public_page.public_address(address)


@pytest.mark.parametrize("url", ["ftp://example.org", "https://user:pass@example.org/",
                                  "http://example.org:81/", "mailto:hello@example.org"])
def test_page_url_restrictions(url):
    with pytest.raises(ValueError):
        public_page.website_url(url)


def test_fetch_uses_checked_ip_and_tls_hostname(monkeypatch):
    resolved = []

    async def resolve(host, _):
        resolved.append(host)
        return "93.184.216.34"

    def handler(request):
        assert request.url.host == "93.184.216.34"
        assert request.headers["host"] == "example.org"
        assert request.extensions["sni_hostname"] == "example.org"
        if request.url.path == "/":
            return httpx.Response(302, headers={"location": "https://different.example/next"})
        return httpx.Response(200, content="<p>Мука</p>".encode("cp1251"),
                              headers={"content-type": "text/html; charset=windows-1251"})

    factory = httpx.AsyncClient
    monkeypatch.setattr(public_page, "resolve_public", resolve)
    monkeypatch.setattr(public_page.httpx, "AsyncClient",
                        lambda **kw: factory(transport=httpx.MockTransport(handler), **kw))
    page = asyncio.run(public_page.read_public_page("https://example.org/catalog"))
    assert page == {"url": "https://example.org/catalog", "html": "<p>Мука</p>"}
    with pytest.raises(ValueError, match="другой сайт"):
        asyncio.run(public_page.read_public_page("https://example.org/", "https://example.org"))
    assert resolved == ["example.org", "example.org"]
