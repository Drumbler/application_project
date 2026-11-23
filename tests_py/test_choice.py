from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from backend.app import app


CHOICE = {
    "supplier": "Учебная мельница",
    "product": "Мука пшеничная высшего сорта",
    "source": "Фасовки.csv · CSV · строка 3",
    "packKg": 50,
    "price": 1400,
    "unit": "упаковка",
    "pricePerKg": 28,
    "minTonnes": 0.25,
    "delivery": "Доставка в Казань",
    "phone": "+7 (999) 000-00-01",
    "note": "Уточнить стоимость доставки\nи срок отгрузки.",
    "city": "Казань",
    "volume": 2,
}


@pytest.fixture
def client_factory(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "choice.sqlite"))
    return lambda: TestClient(app, base_url="http://127.0.0.1")


def test_choice_survives_restarts_and_can_be_replaced(client_factory):
    with client_factory() as client:
        assert client.get("/api/choice").json() == {"choice": None}
        response = client.post("/api/choice", json=CHOICE)
        assert response.status_code == 200
        saved = response.json()["choice"]
        assert datetime.fromisoformat(saved["savedAt"]).utcoffset() is not None
        assert saved == {**CHOICE, "savedAt": saved["savedAt"]}

    with client_factory() as client:
        assert client.get("/api/choice").json() == {"choice": saved}
        revised = {**CHOICE, "product": "Мука ржаная", "pricePerKg": None, "price": 880,
                   "minTonnes": None, "packKg": None, "volume": None,
                   "source": "https://mill.example/prices", "phone": "", "note": ""}
        response = client.post("/api/choice", json=revised)
        assert response.status_code == 200
        replacement = response.json()["choice"]
        assert replacement == {**revised, "savedAt": replacement["savedAt"]}

    with client_factory() as client:
        assert client.get("/api/choice").json() == {"choice": replacement}


def test_invalid_changes_preserve_the_previous_choice(client_factory):
    with client_factory() as client:
        original = client.post("/api/choice", json={**CHOICE, "note": "я" * 2000}).json()
        for change in [
            {"supplier": "  "}, {"product": ""}, {"packKg": 0}, {"pricePerKg": -0.1},
            {"minTonnes": -1}, {"volume": 0}, {"pricePerKg": "30"},
            {"price": -1}, {"note": "я" * 2001}, {"savedAt": "2000-01-01"},
        ]:
            response = client.post("/api/choice", json={**CHOICE, **change})
            assert response.status_code == 400, change
            assert response.json()["error"], change
            assert client.get("/api/choice").json() == original


def test_choice_without_original_price_fields_still_saves(client_factory):
    old_payload = {key: value for key, value in CHOICE.items() if key not in {"price", "unit"}}
    with client_factory() as client:
        response = client.post("/api/choice", json=old_payload)
        assert response.status_code == 200
        saved = response.json()["choice"]
        assert all(saved[key] == value for key, value in old_payload.items())
        assert saved.get("price") is None
        assert not saved.get("unit")
