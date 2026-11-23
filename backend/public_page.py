"""Bounded public-page reader with DNS validation, pinned TCP destination and TLS hostname."""

import asyncio
import ipaddress
import json
import os
import re
import socket
from urllib.parse import urljoin

import httpx


# Globally reachable special-use services still are not ordinary supplier hosts.
SPECIAL_USE = tuple(map(ipaddress.ip_network, (
    "192.0.0.0/24", "192.88.99.0/24", "192.175.48.0/24", "192.31.196.0/24", "192.52.193.0/24",
    "2001::/23", "2620:4f:8000::/48",
)))


def website_url(value: str) -> httpx.URL:
    if not isinstance(value, str) or not value.strip() or len(value) > 2048:
        raise ValueError("Укажите ссылку HTTP или HTTPS.")
    try:
        url = httpx.URL(value.strip())
        if (url.scheme not in {"http", "https"} or not url.host or url.port or url.userinfo
                or "%" in url.host or "\\" in value):
            raise ValueError
        return url.copy_with(raw_path=url.raw_path, fragment=None)
    except (httpx.InvalidURL, ValueError):
        raise ValueError("Нужна публичная страница HTTP или HTTPS на стандартном порту, без логина и пароля.") from None


def public_address(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local:
        return False
    if any(ip in net for net in SPECIAL_USE):
        return False
    if ip.version == 6:
        return (ip in ipaddress.ip_network("2000::/3") and ip.sixtofour is None and ip.teredo is None
                and ip not in ipaddress.ip_network("2001:db8::/32"))
    return True


async def limited_body(response: httpx.Response, limit: int) -> bytes:
    declared = response.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise ValueError("Превышен допустимый размер ответа.")
    data = bytearray()
    async for chunk in response.aiter_bytes(chunk_size=16384):
        if len(data) + len(chunk) > limit:
            raise ValueError("Превышен допустимый размер ответа.")
        data.extend(chunk)
    return bytes(data)


async def resolve_public(host: str, client: httpx.AsyncClient) -> str:
    try:
        ips = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            records = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
            ips = [ipaddress.ip_address(item[4][0]) for item in records]
        except (OSError, ValueError):
            raise ValueError("Не удалось найти адрес сайта (DNS).") from None
        synthetic = ipaddress.ip_network("198.18.0.0/15")
        if ips and all(ip in synthetic for ip in ips):
            if os.getenv("SITE_PUBLIC_DNS") != "google":
                raise ValueError("DNS вернул служебный адрес VPN. Проверьте DNS или настройте SITE_PUBLIC_DNS (см. README).")
            async with client.stream("GET", "https://dns.google/resolve", params={"type": "A", "name": host}) as res:
                if res.status_code != 200:
                    raise ValueError("Публичный DNS недоступен.")
                try:
                    answers = json.loads(await limited_body(res, 65536)).get("Answer", [])
                    ips = [ipaddress.IPv4Address(entry["data"]) for entry in answers if entry.get("type") == 1]
                except (AttributeError, KeyError, TypeError, ValueError):
                    raise ValueError("Публичный DNS вернул некорректный ответ.") from None
    if not ips or not all(public_address(str(ip)) for ip in ips):
        raise ValueError("Доступ разрешён только к публичным сайтам.")
    return str(next((ip for ip in ips if ip.version == 4), ips[0]))


def origin(url: httpx.URL) -> str:
    return f"{url.scheme}://{url.netloc.decode('ascii')}"


async def read_public_page(value: str, same_origin: str | None = None) -> dict:
    url = website_url(value)
    try:
        async with asyncio.timeout(9), httpx.AsyncClient(
            timeout=9, follow_redirects=False, trust_env=False,
            limits=httpx.Limits(max_keepalive_connections=0)
        ) as client:
            for _ in range(5):
                if same_origin and origin(url) != same_origin:
                    raise ValueError("Дополнительная страница ведёт на другой сайт.")
                host = url.raw_host.decode("ascii")
                ip = await resolve_public(host, client)
                # Both the HTTP Host header and TLS certificate/SNI use the original DNS name.
                # The transport sees a literal IP and therefore cannot resolve the name again.
                headers = {"Host": url.netloc.decode("ascii"), "Accept": "text/html,application/xhtml+xml",
                           "Accept-Encoding": "identity", "User-Agent": "Mukosvod/0.4 supplier-catalog"}
                async with client.stream("GET", url.copy_with(host=ip), headers=headers,
                                         extensions={"sni_hostname": host}) as res:
                    if res.status_code in {301, 302, 303, 307, 308} and "location" in res.headers:
                        url = website_url(urljoin(str(url), res.headers["location"]))
                        continue
                    if not res.is_success:
                        raise ValueError(f"Сайт ответил HTTP {res.status_code}.")
                    mime = res.headers.get("content-type", "")
                    if mime.partition(";")[0].strip().lower() not in {"text/html", "application/xhtml+xml"}:
                        raise ValueError("По ссылке нет HTML-страницы.")
                    if res.headers.get("content-encoding", "identity").lower() not in {"", "identity"}:
                        raise ValueError("Сайт не предоставил HTML без сжатия.")
                    try:
                        raw = await limited_body(res, 2 * 1024 * 1024)
                    except ValueError:
                        raise ValueError("Размер HTML превышает 2 МиБ.") from None
                    charset = re.search(r"""charset\s*=\s*["']?([\w-]+)""", mime, re.I) or re.search(
                        r"""<meta[^>]*charset\s*=\s*["']?([\w-]+)""", raw[:4096].decode("latin1"), re.I)
                    try:
                        html = raw.decode(charset[1] if charset else "utf-8", errors="replace")
                    except LookupError:
                        html = raw.decode("utf-8", errors="replace")
                    return {"url": str(url), "html": html}
            raise ValueError("Слишком много перенаправлений.")
    except (TimeoutError, httpx.TimeoutException):
        raise ValueError("Истекло время ожидания сайта.") from None
    except httpx.HTTPError:
        raise ValueError("Не удалось подключиться к сайту.") from None
