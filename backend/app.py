import json
import os
import re
import sqlite3
from asyncio import to_thread
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.exceptions import HTTPException

from .prices import read_price
from .sites import DEMO_SITES, collect_site, site_modes
from .store import Store

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "dist"
MIB = 1024 * 1024


def seed_suppliers():
    # The same JSON array also initializes the browser catalogue in file:// mode.
    script = (ASSETS / "suppliers.js").read_text(encoding="utf-8")
    return json.loads(script.split("globalThis.suppliers = ", 1)[1].strip().removesuffix(";"))


@asynccontextmanager
async def lifespan(app):
    path = Path(os.environ.get("DB_PATH") or ROOT / "data" / "catalog.sqlite")
    path.parent.mkdir(parents=True, exist_ok=True)
    app.state.store = Store(path, seed_suppliers())
    app.state.active_imports = 0
    try:
        yield
    finally:
        app.state.store.close()


app = FastAPI(title="Мукосвод", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        self.status, self.message = status, message


class SiteImport(BaseModel):
    url: str = Field(max_length=2048)
    mode: Literal["rules", "openai", "ollama"]


class Choice(BaseModel):
    """Snapshot of the offer and order conditions the buyer saw when choosing it."""

    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    supplier: str = Field(min_length=1, max_length=250)
    product: str = Field(min_length=1, max_length=250)
    source: str = Field(max_length=3000)
    packKg: float | None = Field(gt=0)
    pricePerKg: float | None = Field(ge=0)
    price: float | None = Field(default=None, ge=0)
    unit: Literal["", "кг", "т", "упаковка"] = ""
    minTonnes: float | None = Field(ge=0)
    delivery: str = Field(max_length=3000)
    phone: str = Field(max_length=250)
    city: str = Field(max_length=250)
    volume: float | None = Field(gt=0)
    note: str = Field(max_length=2000)


@app.exception_handler(ApiError)
async def api_error(request, error):
    return JSONResponse({"error": error.message}, status_code=error.status)


@app.exception_handler(HTTPException)
async def http_error(request, error):
    message = "Метод не поддерживается." if error.status_code == 405 else "Страница не найдена."
    if request.method == "POST" and request.url.path.startswith("/api/") and error.status_code == 404:
        message = "Команда импорта не найдена."
    return JSONResponse({"error": message}, status_code=error.status_code, headers=error.headers)


@app.middleware("http")
async def local_access(request: Request, call_next):
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::[0-9]+)?", host, re.I):
        return JSONResponse({"error": "Используйте локальный адрес сервиса."}, status_code=403)
    if request.method == "POST" and origin and origin != "http://" + host:
        return JSONResponse({"error": "Откройте импорт в локальном каталоге."}, status_code=403)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


async def read_body(request: Request, mime: str, limit: int, message: str):
    if request.headers.get("content-type", "").partition(";")[0].strip() != mime:
        raise ApiError(415, message)
    body = bytearray()
    size = request.headers.get("content-length", "")
    if size.isascii() and size.isdigit() and (len(size) > 10 or int(size) > limit):
        raise ApiError(413, "Файл или таблица превышает допустимый размер.")
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise ApiError(413, "Файл или таблица превышает допустимый размер.")
        body.extend(chunk)
    return body


async def read_json(request, limit, mime_error, json_error):
    data = await read_body(request, "application/json", limit, mime_error)
    try:
        return json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise ApiError(400, json_error) from error


@app.get("/api/catalog")
async def catalog():
    return {"suppliers": await to_thread(app.state.store.catalog)}


@app.get("/api/choice")
async def get_choice():
    return {"choice": await to_thread(app.state.store.choice)}


@app.post("/api/choice")
async def save_choice(request: Request):
    data = await read_json(request, 64 * 1024, "Ожидался выбор в JSON.", "Некорректные данные выбора.")
    try:
        choice = Choice.model_validate(data)
    except ValidationError as error:
        raise ApiError(400, "Проверьте выбранное предложение и заметку (до 2000 символов).") from error
    return {"choice": await to_thread(app.state.store.save_choice, choice.model_dump(exclude_unset=True))}


@app.post("/api/read")
async def price_file(request: Request, name: str = ""):
    raw = await read_body(request, "application/octet-stream", 4 * MIB, "Ожидался файл прайса.")
    try:
        return {"sheets": await to_thread(read_price, name, bytes(raw))}
    except ValueError as error:
        raise ApiError(400, str(error)) from error


@app.post("/api/preview")
@app.post("/api/commit")
async def process_sheet(request: Request):
    data = await read_json(request, 16 * MIB, "Ожидалась таблица в JSON.", "Некорректные данные таблицы.")
    try:
        return await to_thread(app.state.store.process, data, commit=request.url.path == "/api/commit")
    except ValueError as error:
        raise ApiError(400, str(error)) from error


@app.get("/api/site-modes")
async def modes():
    return site_modes()


@app.get("/api/site-history")
async def history():
    return {"items": await to_thread(app.state.store.site_history)}


@app.get("/api/site-demo", response_class=HTMLResponse)
async def demo(url: str = ""):
    if url not in DEMO_SITES:
        raise ApiError(404, "Учебная страница не найдена.")
    return HTMLResponse(DEMO_SITES[url], headers={"Content-Security-Policy": "default-src 'none'"})


@app.post("/api/site-import")
async def import_site(request: Request):
    data = await read_json(request, 8192, "Ожидалась ссылка в JSON.", "Некорректный запрос.")
    try:
        site = SiteImport.model_validate(data, strict=True)
    except ValidationError as error:
        raise ApiError(400, "Проверьте ссылку и режим.") from error
    if app.state.active_imports >= 2:
        raise ApiError(429, "Уже обрабатываются два сайта. Повторите позже.")
    app.state.active_imports += 1
    try:
        extracted, warnings = await collect_site(site.url, site.mode)
        result = await to_thread(app.state.store.save_site, extracted, site.mode)
        if warnings:
            result["reason"] += " " + " ".join(warnings)
    except ValueError as error:
        result = {"status": "skipped", "count": 0, "reason": str(error)}
    except sqlite3.Error:
        result = {"status": "skipped", "count": 0, "reason": "Не удалось сохранить данные сайта."}
    finally:
        app.state.active_imports -= 1
    await to_thread(app.state.store.record_site_result, site.url, site.mode, result)
    return {**result, "url": site.url}


@app.api_route("/", methods=["GET", "HEAD"])
@app.api_route("/{name}", methods=["GET", "HEAD"])
async def asset(name: str = "index.html"):
    if not re.fullmatch(r"[a-z\d][a-z\d.-]*\.(?:css|js|csv|html)", name, re.I | re.ASCII):
        raise ApiError(404, "Страница не найдена.")
    path = ASSETS / name
    if not path.is_file():
        raise ApiError(404, "Файл не найден.")
    mime = {".css": "text/css", ".js": "text/javascript", ".csv": "text/csv", ".html": "text/html"}
    return FileResponse(path, media_type=mime[path.suffix.lower()])
