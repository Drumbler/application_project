"""Site discovery and bounded collection. No database writes are performed here."""

import asyncio
import os
import re
from urllib.parse import urlsplit

from .extract import extract_site, parse_page
from .public_page import origin, read_public_page, website_url


DEMO_SITES = {
    "https://mill.example/opt": """<!doctype html><html lang="ru"><head><meta charset="utf-8">
<title>Учебная мельница «Колос» — мука оптом</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Учебная мельница «Колос»"},{"@type":"Product","name":"Мука пшеничная хлебопекарная высшего сорта","manufacturer":{"@type":"Organization","name":"Учебная мельница «Колос»"}}]}</script></head>
<body><p>Учебная страница для демонстрации импорта.</p><h1>Учебная мельница «Колос»</h1><p>Производим муку. Поставляем пекарням и хлебозаводам оптом.</p><h2>Мука пшеничная хлебопекарная высшего сорта</h2><p>Отдел продаж принимает заявки через сайт.</p></body></html>""",
    "https://news.example/weather": """<!doctype html><html lang="ru"><meta charset="utf-8"><title>Учебная сводка погоды</title><p>Учебная страница для демонстрации импорта.</p><h1>Погода в выходные</h1><p>Ожидаются осадки.</p></html>""",
}


def site_modes():
    return {
        "openai": bool(os.getenv("OPENAI_API_KEY", "").strip()),
        "ollama": bool(os.getenv("OLLAMA_MODEL", "").strip()),
        "demoUrls": list(DEMO_SITES),
        "examples": ["https://bavly-muka.ru/", "https://dov-muka.ru/"],
    }


async def collect_site(url: str, mode: str = "rules") -> tuple[dict, list[str]]:
    if mode not in ("rules", "openai", "ollama"):
        raise ValueError("Выберите способ обработки.")
    if mode == "openai" and not site_modes()["openai"]:
        raise ValueError("OpenAI API не настроен. Выберите режим без ключа или задайте OPENAI_API_KEY.")
    if mode == "ollama" and not site_modes()["ollama"]:
        raise ValueError("Локальная модель не настроена. Задайте OLLAMA_MODEL и запустите Ollama.")
    entry = str(website_url(url))
    first = {"url": entry, "html": DEMO_SITES[entry]} if entry in DEMO_SITES else await read_public_page(entry)
    pages = [parse_page(first["html"], first["url"])]
    warnings = []
    if entry not in DEMO_SITES:
        home_origin = origin(website_url(first["url"]))
        visited = {first["url"]}
        follow = []
        for pattern in [r"продукц|каталог|ассортимент|product|catalog|flour", r"контакт|contact|отдел продаж"]:
            for link in pages[0]["links"]:
                target = website_url(link["url"])
                if (origin(target) == home_origin and str(target) not in visited
                        and re.search(pattern, link["label"] + " " + target.path, re.I)):
                    follow.append(str(target))
                    visited.add(str(target))
                    break
        extra = await asyncio.gather(*(read_public_page(path, home_origin) for path in follow), return_exceptions=True)
        for path, result in zip(follow, extra):
            if isinstance(result, Exception):
                warnings.append("Дополнительная страница " + urlsplit(path).path + " недоступна.")
            else:
                pages.append(parse_page(result["html"], result["url"]))
    return await extract_site(pages, mode), warnings
