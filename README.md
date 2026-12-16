# ClearCheck MVP — светофор по санкционным спискам

Одна страница: ввёл имя → 🟢 / 🟡 / 🔴 → решение (Proceed / Escalate / Reject) → PDF для досье.

- **Списки (официальные первоисточники, бесплатно):** OFAC SDN и Consolidated (США), UN Security Council, EU Consolidated, UK Sanctions List (FCDO), UAE Local Terrorist List (EOCN).
- **Обновление:** каждый день в 07:15 по Дубаю GitHub Actions скачивает списки и кладёт их в `docs/data/`. Если какой-то источник не скачался, остаётся прошлая версия, на странице Sources он помечен как `stale`.
- **Приватность:** поиск идёт в браузере, имя клиента никуда не отправляется. История решений хранится в браузере, кнопка Export CSV выгружает её.
- **Хостинг:** GitHub Pages из папки `docs/`.

## Если не обновляется список ОАЭ
Сайт EOCN иногда закрыт для автоматической загрузки. Тогда скачай Excel с uaeiec.gov.ae и загрузи его в папку `data/manual/` под именем `uae.xlsx` (Add file → Upload files). Обновление запустится само.

## Для разработчика
```
python3 scripts/build_index.py --offline tests/fixtures --out tests/.built
node tests/matcher.test.js
```
Матчер: `docs/matcher.js` (транслитерация ar/ru → lat, удаление LLC/FZE/Al-, сравнение токенов в любом порядке, фонетический «скелет», учёт DOB). Пороги: ≥90 🔴, 78–89 🟡.
