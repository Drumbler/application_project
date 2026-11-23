import csv
from contextlib import ExitStack, closing
from datetime import date, datetime, time, timedelta
from io import BytesIO, StringIO
from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook

MAX_ROWS = 5001  # Header and 5000 data rows.
MAX_COLUMNS = 200
MAX_CELLS = 150_000


def read_csv(raw):
    if raw.startswith(b"\xff\xfe"):
        text = raw[2:].decode("utf-16-le", errors="replace")
    else:
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("windows-1251", errors="replace")
    if not text.strip() or "\0" in text:
        raise ValueError("Файл CSV пуст или содержит двоичные данные.")

    delimiter, width = ";", 0
    for candidate in (";", ",", "\t"):
        try:
            header = next(csv.reader(StringIO(text, newline=""), delimiter=candidate, strict=True))
        except csv.Error:
            continue
        if len(header) > width:
            delimiter, width = candidate, len(header)
    rows = []
    try:
        for row in csv.reader(StringIO(text, newline=""), delimiter=delimiter, strict=True):
            if len(rows) >= MAX_ROWS or len(row) > MAX_COLUMNS:
                raise ValueError("Максимум 5000 строк данных и 200 столбцов.")
            if sum(map(len, row)) > 65536:
                raise csv.Error("record too long")
            rows.append(row or [""])
    except csv.Error as error:
        raise ValueError("Не удалось прочитать CSV. Проверьте кавычки и разделители в файле.") from error
    return [{"name": "CSV", "rows": rows}]


def cell_value(cell):
    value = cell.value
    if cell.data_type == "e":
        return {"error": "Ошибка Excel: " + str(value)}
    if isinstance(value, (date, datetime)):
        return value.isoformat()[:10]
    if isinstance(value, time):
        return "1899-12-30"
    if isinstance(value, timedelta):
        return value.total_seconds() / 86400
    return "" if value is None else value


class WorkbookLimit(ValueError):
    pass


def read_excel(raw):
    sheets = []
    total_cells = 0
    try:
        with ZipFile(BytesIO(raw)) as archive:
            files = archive.infolist()
            if len(files) > 1000 or sum(entry.file_size for entry in files) > 32 * 1024**2:
                raise WorkbookLimit("Книга Excel слишком велика после распаковки.")
        with ExitStack() as stack:
            # The formula view distinguishes an empty cell from a formula without a cached value.
            values, formulas = [
                stack.enter_context(closing(load_workbook(
                    BytesIO(raw), read_only=True, data_only=cached, keep_links=False
                ))) for cached in (True, False)
            ]
            for sheet in values.worksheets:
                if sheet.sheet_state != "visible":
                    continue
                formula_sheet = formulas[sheet.title]
                sheet.reset_dimensions()
                formula_sheet.reset_dimensions()
                rows = []
                for row, originals in zip(sheet.rows, formula_sheet.rows, strict=True):
                    if len(rows) >= MAX_ROWS or len(row) > MAX_COLUMNS:
                        raise WorkbookLimit("На листе допускается до 5000 строк данных и 200 столбцов.")
                    total_cells += len(row)
                    if total_cells > MAX_CELLS:
                        raise WorkbookLimit("В книге слишком много ячеек. Сохраните нужный лист отдельно.")
                    cells = []
                    for cell, original in zip(row, originals, strict=True):
                        if original.data_type == "f" and cell.value is None:
                            cells.append({"error": "У формулы нет сохранённого результата. Пересчитайте книгу в Excel."})
                        else:
                            cells.append(cell_value(cell))
                    rows.append(cells)
                if any(rows):
                    sheets.append({"name": sheet.title, "rows": rows})
    except WorkbookLimit:
        raise
    except Exception as error:
        raise ValueError("Не удалось прочитать книгу XLSX. Проверьте формат и защиту паролем.") from error
    if not sheets:
        raise ValueError("В книге нет видимых листов с данными.")
    return sheets


def read_price(filename: str, raw: bytes):
    match Path(filename).suffix.lower():
        case ".csv":
            return read_csv(raw)
        case ".xlsx":
            return read_excel(raw)
        case _:
            raise ValueError("Выберите файл CSV или XLSX.")
