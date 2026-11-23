"use strict";

const path = require("node:path");
const { parse } = require("csv-parse/sync");
const ExcelJS = require("exceljs");
const { Open } = require("unzipper");

const maxRows = 5001; // Включая строку заголовков.
const maxColumns = 200;

function decodeCsv(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

function readCsv(bytes) {
  const input = decodeCsv(bytes);
  if (!input.trim() || input.includes("\0")) throw Error("Файл CSV пуст или содержит двоичные данные.");
  const options = { bom: true, relax_column_count: true, max_record_size: 65536 };
  let delimiter = ";";
  let width = 0;
  for (const candidate of [";", ",", "\t"]) {
    try {
      const [header] = parse(input, { ...options, delimiter: candidate, to: 1 });
      if (header.length > width) { width = header.length; delimiter = candidate; }
    } catch { /* В кавычках могут быть другие разделители. */ }
  }
  let rows;
  try {
    rows = parse(input, { ...options, delimiter, to: maxRows + 1 });
  } catch {
    throw Error("Не удалось прочитать CSV. Проверьте кавычки и разделители в файле.");
  }
  if (rows.length > maxRows || rows.some(row => row.length > maxColumns)) throw Error("Максимум 5000 строк данных и 200 столбцов.");
  return [{ name: "CSV", rows }];
}

function cellValue(value) {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value !== "object") return value;
  if ("formula" in value || "sharedFormula" in value) {
    return value.result == null ? { error: "У формулы нет сохранённого результата. Пересчитайте книгу в Excel." } : cellValue(value.result);
  }
  if (value.error) return { error: "Ошибка Excel: " + value.error };
  if (value.richText) return value.richText.map(run => run.text).join("");
  return value.text ?? "";
}

async function readExcel(bytes) {
  let workbook;
  try {
    const archive = await Open.buffer(bytes);
    const expanded = archive.files.reduce((sum, file) => sum + file.uncompressedSize, 0);
    if (expanded > 32 * 1024 * 1024 || archive.files.length > 1000) throw new RangeError("Книга Excel слишком велика после распаковки.");
    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes, { ignoreNodes: ["drawing", "picture", "dataValidations"] });
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw Error("Не удалось прочитать книгу XLSX. Проверьте формат и защиту паролем.");
  }
  const sheets = [];
  let totalCells = 0;
  for (const sheet of workbook.worksheets) {
    if (sheet.state !== "visible" || !sheet.rowCount) continue;
    if (sheet.rowCount > maxRows || sheet.columnCount > maxColumns) throw Error("На листе допускается до 5000 строк данных и 200 столбцов.");
    const rows = [];
    for (let index = 1; index <= sheet.rowCount; index++) {
      const values = sheet.getRow(index).values;
      const width = Math.max(values.length - 1, 0);
      totalCells += width;
      if (totalCells > 150000) throw Error("В книге слишком много ячеек. Сохраните нужный лист отдельно.");
      rows.push(Array.from({ length: width }, (_, i) => cellValue(values[i + 1])));
    }
    sheets.push({ name: sheet.name, rows });
  }
  if (!sheets.length) throw Error("В книге нет видимых листов с данными.");
  return sheets;
}

async function readPrice(filename, bytes) {
  switch (path.extname(filename).toLowerCase()) {
    case ".csv": return readCsv(bytes);
    case ".xlsx": return readExcel(bytes);
    default: throw Error("Выберите файл CSV или XLSX.");
  }
}

module.exports = { readPrice };
