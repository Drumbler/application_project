-- Synthetic database exported from the 0.4 Node SQLite implementation.
BEGIN TRANSACTION;
CREATE TABLE offers (
    business_key TEXT PRIMARY KEY, payload TEXT NOT NULL,
    origin TEXT NOT NULL, imported_at TEXT NOT NULL
  );
INSERT INTO "offers" VALUES('["ооо \"елка\"","мука пшеничная","мука","упаковка",50,"пермь"]','{"company":"ООО «Ёлка»","product":"Мука пшеничная","category":"Мука","city":"Пермь","price":1250.5,"unit":"упаковка","packKg":50,"minTonnes":0.5,"phone":"8 (999) 000-00-00","phoneHref":"tel:+79990000000","url":"https://price.example/","pricePerKg":25.01}','{"filename":"Прайс.xlsx","sheet":"Опт-1","row":2,"cells":{"company":"A2","product":"B2","category":"C2","price":"E2","unit":"F2","packKg":"G2","minTonnes":"H2","city":"D2","phone":"I2","url":"J2"}}','2026-11-23T11:56:21.730Z');
INSERT INTO "offers" VALUES('["ооо \"елка\"","мука ржаная","мука","т",null,"казань"]','{"company":"ООО «Ёлка»","product":"Мука ржаная","category":"Мука","city":"Казань","price":31500,"unit":"т","packKg":null,"minTonnes":1,"phone":"","phoneHref":"","url":"","pricePerKg":31.5}','{"filename":"Прайс.xlsx","sheet":"Опт-1","row":3,"cells":{"company":"A3","product":"B3","category":"C3","price":"E3","unit":"F3","packKg":"G3","minTonnes":"H3","city":"D3","phone":"I3","url":"J3"}}','2026-11-23T11:56:21.730Z');
INSERT INTO "offers" VALUES('["мельница no 2","мука рисовая","мука","кг",null,""]','{"company":"Мельница № 2","product":"Мука рисовая","category":"Мука","city":"","price":58,"unit":"кг","packKg":null,"minTonnes":0.1,"phone":"","phoneHref":"","url":"","pricePerKg":58}','{"filename":"Прайс.xlsx","sheet":"Опт-1","row":5,"cells":{"company":"A5","product":"B5","category":"C5","price":"E5","unit":"F5","packKg":"G5","minTonnes":"H5","city":"D5","phone":"I5","url":"J5"},"corrections":{"company":""}}','2026-11-23T11:56:21.730Z');
INSERT INTO "offers" VALUES('["site","https://mukomol.com/qa","вкхп \"мукомол\"","мука тестовая","кг",null,""]','{"company":"ВКХП «Мукомол»","product":"Мука тестовая","category":"Мука","city":"","price":32,"unit":"кг","packKg":null,"minTonnes":null,"phone":"","phoneHref":"","url":"https://mukomol.com/qa","pricePerKg":32}','{"originType":"site","sourceUrl":"https://mukomol.com/qa","evidence":"Мука тестовая 32 ₽/кг","mode":"rules","demo":false,"companySourceUrl":"https://mukomol.com/"}','2026-11-23T11:56:21.739Z');
CREATE TABLE site_attempts (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
    reason TEXT NOT NULL, company TEXT NOT NULL, count INTEGER NOT NULL, at TEXT NOT NULL
  );
INSERT INTO "site_attempts" VALUES(1,'https://mukomol.com/qa','rules','added','Предложений добавлено: 1, обновлено: 0, без изменений: 0.','ВКХП «Мукомол»',1,'2026-11-23T11:56:21.745Z');
INSERT INTO "site_attempts" VALUES(2,'https://weather.example/','rules','skipped','Учебная страница погоды','',0,'2026-11-23T11:56:21.756Z');
COMMIT;
