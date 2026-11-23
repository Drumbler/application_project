"""Regression coverage for field-level row repair and website offer replacement."""
import pytest

from backend.store import Store


@pytest.fixture
def store():
    database = Store(":memory:")
    try:
        yield database
    finally:
        database.close()


FIELDS = ["company", "product", "category", "price", "unit", "phone", "url"]
VALID = ["Мельница", "Мука", "Мука", 50, "кг", "", ""]


def sheet(*rows):
    return {
        "filename": "offers.csv", "sheet": "CSV",
        "mapping": {field: i for i, field in enumerate(FIELDS)},
        "rows": [FIELDS, *rows],
    }


def test_invalid_rows_identify_the_field_to_edit(store):
    rows = []
    for index, bad_value in enumerate(["", "", "", "-1", "литр", "телефон", "нет ссылки"]):
        invalid = VALID.copy()
        invalid[index] = bad_value
        rows.append(invalid)
    result = store.process(sheet(VALID, *rows))
    assert result["counts"] == {"added": 1, "updated": 0, "unchanged": 0, "invalid": 7}
    assert [(item["row"], item["field"]) for item in result["items"][1:]] == list(enumerate(FIELDS, start=3))

    missing_unit = sheet(VALID)
    del missing_unit["mapping"]["unit"]
    assert store.process(missing_unit)["items"][0]["field"] == "unit"
    assert store.catalog() == []


def test_duplicate_after_repair_can_be_corrected_before_commit(store):
    row = VALID.copy()
    row[0] = ""
    payload = sheet(VALID, row)
    assert store.process(payload)["items"][1]["field"] == "company"
    row[0] = VALID[0]
    duplicate = store.process(payload)["items"][1]
    assert duplicate["status"] == "invalid" and "field" not in duplicate
    assert "Повтор позиции" in duplicate["reason"]

    row[0] = "Другая мельница"
    preview = store.process(payload)
    assert preview["counts"]["added"] == 2 and preview["counts"]["invalid"] == 0
    assert store.catalog() == []
    assert store.process(payload, commit=True) == preview
    assert [supplier["name"] for supplier in store.catalog()] == [VALID[0], row[0]]


def test_updated_site_price_and_empty_extraction_keep_one_offer(store):
    offer = {
        "product": "Мука пшеничная", "category": "Пшеничная мука",
        "sourceUrl": "https://demo.example/flour", "evidence": "Мука пшеничная 54 ₽/кг",
        "price": 54, "unit": "кг",
    }
    result = {"company": "Тестовая мельница", "offers": [offer]}
    assert store.save_site(result, "rules")["status"] == "added"
    offer.update(price=56, evidence="Мука пшеничная 56 ₽/кг")
    assert store.save_site(result, "rules")["status"] == "updated"
    saved = store.catalog()
    [supplier] = saved
    [updated] = supplier["offers"]
    assert updated["pricePerKg"] == 56
    assert updated["evidence"] == offer["evidence"]
    assert store.save_site(result, "rules")["status"] == "unchanged"
    assert store.save_site({**result, "offers": []}, "rules")["status"] == "skipped"
    assert store.catalog() == saved
