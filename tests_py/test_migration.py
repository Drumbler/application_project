"""Golden results from the 0.4 Node store. Tests run against a private SQLite copy."""
from contextlib import closing
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import shutil
import sqlite3

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook


FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def legacy(tmp_path, monkeypatch):
    oracle = json.loads((FIXTURES / "node04_contract.json").read_text(encoding="utf-8"))
    seed_db = tmp_path / "from-node.sqlite"
    with closing(sqlite3.connect(seed_db)) as conn:
        conn.executescript((FIXTURES / "node04_snapshot.sql").read_text(encoding="utf-8"))
    target = tmp_path / "migration-copy.sqlite"
    shutil.copyfile(seed_db, target)
    monkeypatch.setenv("DB_PATH", str(target))
    return oracle, target


def client():
    from backend.app import app
    return TestClient(app, base_url="http://127.0.0.1")


def decoded(response):
    assert response.status_code == 200, response.text
    return response.json()


def rows_on_disk(path):
    with closing(sqlite3.connect(path)) as conn:
        return conn.execute("SELECT rowid,* FROM offers ORDER BY rowid").fetchall()


def test_existing_node_database_round_trip(legacy):
    oracle, db = legacy
    original_rows = rows_on_disk(db)
    payload = oracle["payload"]
    with client() as api:
        assert decoded(api.get("/api/catalog")) == oracle["catalog"]
        assert decoded(api.get("/api/site-history")) == oracle["history"]
        assert decoded(api.post("/api/preview", json=payload)) == oracle["repeated"]
        assert decoded(api.post("/api/commit", json=payload)) == oracle["repeated"]
        assert rows_on_disk(db) == original_rows
        modified = deepcopy(payload)
        modified["rows"][1][4] = "1 300,50"
        preview = decoded(api.post("/api/preview", json=modified))
        assert preview["counts"] == {"added": 0, "updated": 1, "unchanged": 2, "invalid": 2}
        assert rows_on_disk(db) == original_rows
        assert decoded(api.post("/api/commit", json=modified)) == preview
    with client() as restarted:
        suppliers = decoded(restarted.get("/api/catalog"))["suppliers"]
        assert [item["name"] for item in suppliers] == [item["name"] for item in oracle["catalog"]["suppliers"]]
        offer = next(s for s in suppliers if s["name"] == "ООО «Ёлка»")["offers"][0]
        assert offer["price"] == 1300.5
        assert offer["pricePerKg"] == pytest.approx(26.01)
        assert offer["minTonnes"] == 0.5
        assert [(row[0], row[1]) for row in rows_on_disk(db)] == [(row[0], row[1]) for row in original_rows]
        assert decoded(restarted.get("/api/site-history")) == oracle["history"]


def test_empty_database_row_5_correction_matches_node(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "empty.sqlite"))
    oracle = json.loads((FIXTURES / "node04_contract.json").read_text(encoding="utf-8"))
    corrected = oracle["payload"]
    original = deepcopy(corrected)
    original["rows"][4][0] = ""
    original.pop("edits")
    with client() as api:
        preview = decoded(api.post("/api/preview", json=original))
        assert preview["counts"] == {"added": 2, "updated": 0, "unchanged": 0, "invalid": 3}
        assert next(i for i in preview["items"] if i["row"] == 5)["field"] == "company"
        assert decoded(api.post("/api/preview", json=corrected)) == oracle["added"]
        assert len(decoded(api.get("/api/catalog"))["suppliers"]) == 3
        assert decoded(api.post("/api/commit", json=corrected)) == oracle["added"]
        assert decoded(api.post("/api/commit", json=corrected)) == oracle["repeated"]
        supplier = next(s for s in decoded(api.get("/api/catalog"))["suppliers"] if s["name"] == "Мельница № 2")
        offer = supplier["offers"][0]
        assert offer["row"] == 5
        assert offer["cells"]["company"] == "A5"
        assert offer["corrections"] == {"company": ""}


def test_import_xlsx_and_encoded_csv(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "format.sqlite"))
    book = Workbook()
    book.active.title = "Описание"
    book.active.append(["Инструкция"])
    sheet = book.create_sheet("Позиции")
    sheet.append(["Продукт", "Цена", "Формула"])
    sheet.append(["Мука", 55.50, "=B2*2"])
    sheet.append([])
    sheet.append(["Рожь", 28, "#DIV/0!"])
    hidden = book.create_sheet("Черновик")
    hidden["A1"] = "скрытый"
    hidden.sheet_state = "hidden"
    binary = BytesIO()
    book.save(binary)
    headers = {"content-type": "application/octet-stream"}
    with client() as api:
        xlsx = decoded(api.post("/api/read?name=price.xlsx", content=binary.getvalue(), headers=headers))
        assert [s["name"] for s in xlsx["sheets"]] == ["Описание", "Позиции"]
        parsed = xlsx["sheets"][1]["rows"]
        assert parsed[1][0:2] == ["Мука", 55.5]
        assert "error" in parsed[1][2]
        assert parsed[2] == []
        assert "#DIV/0!" in parsed[3][2]["error"]
        csv = 'Поставщик;Товар\r\n"Мельница; запад";"Мука ""Белая"""\r\n'
        expected = {"sheets": [{"name": "CSV", "rows": [["Поставщик", "Товар"], ["Мельница; запад", 'Мука "Белая"']]}]}
        for encoding in ("utf-8-sig", "cp1251", "utf-16"):
            assert decoded(api.post("/api/read?name=price.csv", content=csv.encode(encoding), headers=headers)) == expected
        bad = api.post("/api/read?name=price.xlsx", content=b"not a workbook", headers=headers)
        assert bad.status_code == 400
        assert bad.json()["error"]
