"use strict";

const demoSites = new Map([
  ["https://mill.example/opt", `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Учебная мельница «Колос» — мука оптом</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Учебная мельница «Колос»"},{"@type":"Product","name":"Мука пшеничная хлебопекарная высшего сорта","manufacturer":{"@type":"Organization","name":"Учебная мельница «Колос»"}}]}</script></head>
<body><p>Учебная страница для демонстрации импорта.</p><h1>Учебная мельница «Колос»</h1><p>Производим муку. Поставляем пекарням и хлебозаводам оптом.</p><h2>Мука пшеничная хлебопекарная высшего сорта</h2><p>Отдел продаж принимает заявки через сайт.</p></body></html>`],
  ["https://news.example/weather", `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Учебная сводка погоды</title><p>Учебная страница для демонстрации импорта.</p><h1>Погода в выходные</h1><p>Ожидаются осадки.</p></html>`]
]);
module.exports = { demoSites };
