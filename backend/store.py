"""Local catalogue. The SQLite schema and business keys are shared with the Node release."""
from __future__ import annotations

import copy
import json
import math
import re
import sqlite3
import threading
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from urllib.parse import quote, unquote, urlsplit, urlunsplit


FIELDS = {
    "company": "Поставщик", "product": "Товар", "category": "Категория",
    "price": "Цена", "unit": "Единица цены", "packKg": "Вес упаковки",
    "minTonnes": "Минимальная партия", "city": "Город доставки", "phone": "Телефон", "url": "Сайт",
}
REQUIRED = ("company", "product", "category")
EXPLANATIONS = {
    "added": "Новая позиция.", "unchanged": "Позиция уже сохранена.",
    "updated": "Изменились данные позиции или её источник.",
}


class InputError(ValueError):
    def __init__(self, message, field=None):
        super().__init__(message)
        self.field = field


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def norm(value):
    text = unicodedata.normalize("NFKC", value).lower().replace("ё", "е")
    return " ".join(re.sub('[«»“”„"]', '"', text).split())


def js_number(value):
    """ECMAScript shortest-decimal spelling, including its fixed/exponent thresholds."""
    n = float(value)
    if not math.isfinite(n):
        raise ValueError("Некорректное число.")
    if n == 0:
        return "0"
    dec = Decimal(repr(n))
    if 1e-6 <= abs(n) < 1e21:
        fixed = format(dec, "f")
        return fixed.rstrip("0").rstrip(".") if "." in fixed else fixed
    mantissa, exponent = format(dec.normalize(), "e").split("e")
    return f"{mantissa}e{int(exponent):+d}"


def dump(value):
    # Business keys are text primary keys produced by JSON.stringify. In particular,
    # 50.0, 1e-07 and non-ASCII strings must be rendered as 50, 1e-7 and raw UTF-8.
    if type(value) in (int, float):
        return js_number(value)
    if isinstance(value, list):
        return "[" + ",".join(map(dump, value)) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(dump(k) + ":" + dump(v) for k, v in value.items()) + "}"
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def cell(raw, label, limit=250, field=None):
    if raw is None:
        return ""
    if isinstance(raw, dict) and isinstance(raw.get("error"), str):
        raise InputError(f"«{label}»: ошибка значения Excel. {raw['error'][:150]}", field)
    if isinstance(raw, str):
        value = raw.strip()
    elif type(raw) in (int, float):
        try:
            value = js_number(raw)
        except (OverflowError, ValueError):
            raise InputError(f"Некорректное значение в поле «{label}».", field) from None
    else:
        raise InputError(f"Некорректное значение в поле «{label}».", field)
    if len(value.encode("utf-16-le", "surrogatepass")) // 2 > limit:
        raise InputError(f"Поле «{label}» длиннее {limit} символов.", field)
    return value


def sheet_input(payload):
    if not isinstance(payload, dict):
        raise InputError("Ожидался объект импорта.")
    rows, mapping = payload.get("rows"), payload.get("mapping")
    filename, sheet = cell(payload.get("filename"), "Файл"), cell(payload.get("sheet"), "Лист")
    if not filename or not sheet:
        raise InputError("Укажите имя файла и листа.")
    if (not isinstance(rows, list) or not 1 <= len(rows) <= 5001
            or not isinstance(rows[0], list) or not 1 <= len(rows[0]) <= 200):
        raise InputError("Нужны строка заголовков и не более 5000 строк данных, до 200 столбцов.")
    if not isinstance(mapping, dict):
        raise InputError("Укажите столбцы для импорта.")
    used = set()
    for field, index in mapping.items():
        if index is None:
            continue
        if field not in FIELDS or type(index) is not int or not 0 <= index < len(rows[0]):
            raise InputError("В сопоставлении указан неизвестный столбец или поле.")
        if index in used:
            raise InputError("Один столбец сопоставлен с несколькими полями.")
        used.add(index)
    columns = {key: mapping[key] for key in FIELDS if mapping.get(key) is not None}
    for field in REQUIRED:
        if field not in columns:
            raise InputError(f"Выберите столбец «{FIELDS[field]}».")
    return filename, sheet, columns, rows


def decimal_value(value, field):
    if not value:
        return None
    if field == "packKg":
        packed = re.fullmatch(r"(?:(?:мешок|упаковка|пакет)\s+)?([0-9\s.,]+)\s*кг\.?", value, re.I)
        if packed:
            value = packed[1].strip()
    elif field == "minTonnes":
        value = re.sub(r"\s*т\.?$", "", value, flags=re.I).strip()
    valid = re.fullmatch(r"(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)(?:[.,][0-9]+)?", value)
    n = float(re.sub(r"\s", "", value).replace(",", ".")) if valid else 0
    if not 0 < n <= 2**53 - 1:
        raise InputError(f"«{FIELDS[field]}»: укажите положительное число.", field)
    return n


def checked_url(value):
    if not value:
        return ""
    message = "Для сайта укажите полный адрес HTTP или HTTPS без логина и пароля."
    try:
        u = urlsplit(value)
        if (not re.match(r"^https?://", value, re.I) or re.search(r"[\s\\\x00-\x1f\x7f]", value)
                or not u.hostname or u.username is not None or u.password is not None):
            raise ValueError
        hostname = unquote(u.hostname, errors="strict")
        if re.search(r"[\s#/%<>?@\\^|\x00-\x1f\x7f]", hostname):
            raise ValueError
        host = hostname.encode("idna").decode("ascii").lower()
        if ":" in host:
            host = f"[{host}]"
        if u.port is not None and u.port != {"http": 80, "https": 443}[u.scheme]:
            host += f":{u.port}"
        # Preserve already escaped bytes and literal slashes, normalize dot segments.
        segments = []
        path = u.path or "/"
        for part in path.split("/")[1:]:
            dot = re.sub(r"%2e", ".", part, flags=re.I)
            if dot == "..":
                if segments:
                    segments.pop()
            elif dot != ".":
                segments.append(part)
        path = "/" + "/".join(segments)
        if re.search(r"/(?:\.|%2e){1,2}$", u.path, re.I) and not path.endswith("/"):
            path += "/"
        path = quote(path, safe="/%:@!$&'()*+,;=-._~[]|^")
        query = quote(u.query, safe="/%?:@!$&()*+,;=-._~[]|^")
        fragment = quote(u.fragment, safe="/%?:@!$&'()*+,;=-._~[]|^#")
        # urlunsplit discards empty delimiters, whereas a WHATWG URL keeps them.
        base = urlunsplit((u.scheme, host, path, "", ""))
        if "?" in value.partition("#")[0]:
            base += "?" + query
        return base + ("#" + fragment if "#" in value else "")
    except (ValueError, UnicodeError, KeyError):
        raise InputError(message, "url") from None


def phone_link(phone):
    if not phone:
        return ""
    digits = re.sub("[^0-9]", "", phone)
    if not re.fullmatch(r"\+?[0-9\s()-]+", phone) or not 7 <= len(digits) <= 15:
        raise InputError("Проверьте номер телефона.", "phone")
    if phone.startswith("+"):
        return "tel:+" + digits
    if re.fullmatch(r"[78][0-9]{10}", digits):
        return "tel:+7" + digits[1:]
    return "tel:" + digits


def parse_offer(record):
    for key in REQUIRED:
        if not record[key]:
            raise InputError(f"Пустое обязательное поле «{FIELDS[key]}».", key)
    unit = norm(record["unit"])
    if unit in ("мешок", "упак.", "упак", "уп."):
        unit = "упаковка"
    if unit and unit not in ("кг", "т", "упаковка"):
        raise InputError("Единица цены должна быть «кг», «т» или «упаковка».", "unit")
    price = decimal_value(record["price"], "price")
    if price is not None and not unit:
        raise InputError("Для цены нужна единица измерения.", "unit")
    pack = decimal_value(record["packKg"], "packKg")
    divisor = {"кг": 1, "т": 1000, "упаковка": pack}.get(unit)
    per_kg = price / divisor if price is not None and divisor else None
    if per_kg is not None and not math.isfinite(per_kg):
        raise InputError("Проверьте величину цены и веса.", "price")
    return dict(company=record["company"], product=record["product"], category=record["category"],
                city=record["city"], price=price, unit=unit, packKg=pack,
                minTonnes=decimal_value(record["minTonnes"], "minTonnes"), phone=record["phone"],
                phoneHref=phone_link(record["phone"]), url=checked_url(record["url"]), pricePerKg=per_kg)


def column_name(index):
    letters = ""
    index += 1
    while index:
        index, rem = divmod(index - 1, 26)
        letters = chr(65 + rem) + letters
    return letters


def original_cells(edits, rows):
    if not isinstance(edits, list) or len(edits) > (len(rows) - 1) * len(rows[0]):
        raise InputError("Некорректный список исправлений.")
    result = {}
    for edit in edits:
        if not isinstance(edit, dict):
            raise InputError("Исправление находится за пределами таблицы.")
        row, col = edit.get("row"), edit.get("column")
        if type(row) is not int or not 2 <= row <= len(rows) or type(col) is not int or not 0 <= col < len(rows[0]):
            raise InputError("Исправление находится за пределами таблицы.")
        key = f"{column_name(col)}{row}"
        if key in result:
            raise InputError("Ячейка встречается в списке исправлений дважды.")
        v = edit.get("original")
        if isinstance(v, dict):
            v = v.get("error", v)
        if v is not None and type(v) not in (str, int, float, bool):
            raise InputError("Некорректное исходное значение ячейки.")
        result[key] = v
    return result


def source_host(value):
    return (urlsplit(value or "").hostname or "").lower().removeprefix("www.").removesuffix(".")


def legal_name(value):
    clean = norm(value).replace('"', "").strip()
    match = re.match(r"(ооо|пао|оао|зао|ао)\s+", clean)
    return (clean[match.end():], match[1]) if match else (clean, "")


def same_company(left, right):
    a, form_a = legal_name(left)
    b, form_b = legal_name(right)
    return a == b and (not form_a or not form_b or form_a == form_b)


def blank_supplier(name):
    return dict(name=name, region="Уточнить", delivery="Условия указаны в предложениях поставщика.",
                products=[], categories=[], deliveryCities=[], deliveryNationwide=False, minTonnes=None,
                phone="", phoneHref="", email="", source="", sourceLabel="", baseSupplier=None, offers=[])


class Store:
    def __init__(self, db_path, seeds=()):
        self.seeds = copy.deepcopy(seeds)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(db_path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS offers (
                business_key TEXT PRIMARY KEY, payload TEXT NOT NULL,
                origin TEXT NOT NULL, imported_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS site_attempts (
                id INTEGER PRIMARY KEY, url TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
                reason TEXT NOT NULL, company TEXT NOT NULL, count INTEGER NOT NULL, at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS buyer_choice (
                id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL);
        """)

    @contextmanager
    def transaction(self, write):
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def _apply(self, key, offer, origin, commit, timestamp):
        prior = self.db.execute("SELECT payload,origin FROM offers WHERE business_key=?", (key,)).fetchone()
        payload, provenance = dump(offer), dump(origin)
        if prior and prior["payload"] == payload and prior["origin"] == provenance:
            return "unchanged"
        if commit:
            self.db.execute("""INSERT INTO offers (business_key,payload,origin,imported_at) VALUES (?,?,?,?)
                ON CONFLICT(business_key) DO UPDATE SET payload=excluded.payload, origin=excluded.origin,
                imported_at=excluded.imported_at""", (key, payload, provenance, timestamp))
        return "updated" if prior else "added"

    def record_site_result(self, url, mode, result):
        count = result.get("count")
        with self.transaction(True):
            self.db.execute("INSERT INTO site_attempts (url,mode,status,reason,company,count,at) VALUES (?,?,?,?,?,?,?)",
                            (str(url), str(mode), result["status"], result.get("reason") or "",
                             result.get("company") or "", count if type(count) is int else 0, now()))
            self.db.execute("DELETE FROM site_attempts WHERE id NOT IN (SELECT id FROM site_attempts ORDER BY id DESC LIMIT 30)")

    def choice(self):
        with self.lock:
            row = self.db.execute("SELECT snapshot FROM buyer_choice WHERE id = 1").fetchone()
        return json.loads(row["snapshot"]) if row else None

    def save_choice(self, choice):
        with self.transaction(True):
            snapshot = {**choice, "savedAt": now()}
            self.db.execute(
                "INSERT INTO buyer_choice (id, snapshot) VALUES (1, ?) "
                "ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot",
                (json.dumps(snapshot, allow_nan=False),),
            )
        return snapshot

    def site_history(self):
        with self.lock:
            return [dict(row) for row in self.db.execute("SELECT url,mode,status,reason,company,count,at FROM site_attempts ORDER BY id DESC")]

    def catalog(self):
        suppliers = {norm(s["name"]): dict(copy.deepcopy(s), baseSupplier=copy.deepcopy(s), offers=[]) for s in self.seeds}
        with self.lock:
            rows = self.db.execute("SELECT payload,origin,imported_at FROM offers ORDER BY rowid").fetchall()
        for row in rows:
            offer = {**json.loads(row["payload"]), **json.loads(row["origin"]), "importedAt": row["imported_at"]}
            key = norm(offer["company"])
            is_site = offer.get("originType") == "site"
            if is_site:
                host = source_host(offer.get("companySourceUrl") or offer["sourceUrl"])
                candidates = [s for s in self.seeds if host and source_host(s.get("source")) == host
                              and same_company(s["name"], offer["company"])]
                key = norm(candidates[0]["name"]) if len(candidates) == 1 else ("website", host, key)
            if key not in suppliers:
                suppliers[key] = blank_supplier(offer["company"])
            supplier = suppliers[key]
            supplier["offers"].append(offer)
            for target, field in (("products", "product"), ("categories", "category"), ("deliveryCities", "city")):
                values = supplier[target]
                v = offer[field]
                if v and not any(norm(other) == norm(v) for other in values):
                    values.append(v)
            if not supplier.get("phone") and offer["phone"]:
                supplier.update(phone=offer["phone"], phoneHref=offer["phoneHref"])
            if not supplier.get("source") and offer["url"]:
                supplier.update(source=offer["url"], sourceLabel="Страница поставщика" if is_site else "Сайт из прайса")
        return list(suppliers.values())

    def process(self, payload, commit=False):
        filename, sheet, columns, rows = sheet_input(payload)
        originals = original_cells(payload.get("edits", []), rows)
        counts = dict(added=0, updated=0, unchanged=0, invalid=0)
        items, seen, timestamp = [], set(), now()
        with self.transaction(commit is True):
            for row, raw in enumerate(rows[1:], 2):
                if isinstance(raw, list) and len(raw) <= 200 and all(v is None or isinstance(v, str) and not v.strip() for v in raw):
                    continue
                item = dict(row=row, company="", product="", price=None, unit="", status="invalid", reason="")
                try:
                    if not isinstance(raw, list) or len(raw) > 200:
                        raise InputError("В строке допускается до 200 столбцов.")
                    record = dict.fromkeys(FIELDS, "")
                    cells, corrections = {}, {}
                    for field, index in columns.items():
                        value = raw[index] if index < len(raw) else None
                        record[field] = cell(value, FIELDS[field], 2048 if field == "url" else 250, field)
                        address = f"{column_name(index)}{row}"
                        cells[field] = address
                        if address in originals:
                            corrections[field] = originals[address]
                    item.update(company=record["company"], product=record["product"], unit=record["unit"], price=record["price"] or None)
                    offer = parse_offer(record)
                    key = dump([norm(offer["company"]), norm(offer["product"]), norm(offer["category"]),
                                offer["unit"], offer["packKg"], norm(offer["city"])])
                    if key in seen:
                        raise InputError("Повтор позиции в этом листе. Использована первая корректная строка.")
                    seen.add(key)
                    origin = dict(filename=filename, sheet=sheet, row=row, cells=cells)
                    if corrections:
                        origin["corrections"] = corrections
                    status = self._apply(key, offer, origin, commit is True, timestamp)
                    item.update(status=status, reason=EXPLANATIONS[status], price=offer["price"], unit=offer["unit"])
                except InputError as error:
                    item["reason"] = str(error)
                    if error.field:
                        item["field"] = error.field
                counts[item["status"]] += 1
                items.append(item)
        return dict(items=items, counts=counts)

    def save_site(self, extracted, mode):
        if mode not in ("rules", "openai", "ollama"):
            raise InputError("Неизвестный режим извлечения.")
        result = extracted if isinstance(extracted, dict) else {}
        company = cell(result.get("company"), "Поставщик")
        company_url = checked_url(cell(result.get("companySourceUrl"), "Источник компании", 2048))
        candidates = result.get("offers")
        if not company or not isinstance(candidates, list) or len(candidates) > 200:
            raise InputError("Для сайта нужны название компании и до 200 предложений.")
        entries = {}
        for candidate in candidates:
            if not isinstance(candidate, dict):
                continue
            url = checked_url(cell(candidate.get("sourceUrl"), "Источник", 2048))
            evidence = cell(candidate.get("evidence"), "Цитата", 2000)
            if not url or not evidence:
                continue
            record = {field: cell(candidate.get(field), label) for field, label in FIELDS.items()}
            record.update(company=company, url=url)
            offer = parse_offer(record)
            key = dump(["site", url.partition("#")[0], norm(company), norm(offer["product"]),
                        offer["unit"], offer["packKg"], norm(offer["city"])])
            origin = dict(originType="site", sourceUrl=url, evidence=evidence, mode=mode,
                          demo=urlsplit(url).hostname.endswith(".example"))
            if company_url:
                origin["companySourceUrl"] = company_url
            entries.setdefault(key, (offer, origin))
        count = len(entries)
        if not count:
            return dict(status="skipped", company=company, count=0,
                        reason="Нет предложений с подтверждающей цитатой и адресом страницы.")
        totals = dict(added=0, updated=0, unchanged=0)
        timestamp = now()
        with self.transaction(True):
            for key, (offer, origin) in entries.items():
                totals[self._apply(key, offer, origin, True, timestamp)] += 1
        status = "updated" if totals["updated"] else "added" if totals["added"] else "unchanged"
        reason = f"Предложений добавлено: {totals['added']}, обновлено: {totals['updated']}, без изменений: {totals['unchanged']}."
        return dict(status=status, company=company, count=count, reason=reason)

    def close(self):
        with self.lock:
            self.db.close()
