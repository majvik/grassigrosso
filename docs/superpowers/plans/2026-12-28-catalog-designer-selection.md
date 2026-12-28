# Локальное обновление каталога showcase

**Цель** — подготовить контент и текущий выбор дизайнера к локальной проверке.

- [x] Сверить CSV с seed и сопоставить все модели из экспорта по `document_id`. Зафиксировать решения по заполнению пустых полей и выбрать кадры.
- [x] Проверить SHA-256 исходных файлов, реальные размеры и форматы. Подготовить обложки и кадры галереи под существующие слоты. Проверить результаты декодированием.
- [x] Обновить черновые и опубликованные записи Strapi из копии seed. Проверить целостность SQLite, наличие медиа и полное соответствие CSV. Пересобрать seed и snapshot.
- [x] Запустить локальные проверки showcase, typecheck, API, UI, perf и production build. Зафиксировать команды и результаты.

## Исходные замеры

- `python3 scripts/check-catalog-csv.py '/Users/vik/Downloads/Каталог Grassi.csv'` прошёл на исходном seed. Подтверждены 32 позиции, деактивация, восстановление и идемпотентность.
- `npm run check:responsive-picture` прошёл на исходных файлах.
- В JSON дизайнера 29 models и 29 совпадающих `document_id`. Пользователь подтвердил подготовку всех 29 моделей локально.

## Результаты локальной проверки

- Загружены 72 исходных файла. Проверены SHA-256 и декодирование. Из 29 обложек 9 содержат бирку в исходном кадре, 9 используют включённый дизайнером слой бирки, 11 оставлены без бирки согласно текущему выбору.
- Подготовлены 58 обложек и 34 кадра галереи. Сохранены 1 494 адаптивных варианта WebP, AVIF и PNG. Для WebP и AVIF применено качественное сжатие, PNG сохранён без потерь. При кадрировании не увеличивалось разрешение исходника. Для кадров с биркой без известной границы сохранена полная композиция.
- В seed обновлены связи медиа 29 моделей, сохранены прежние кадры галерей. Для четырёх моделей заполнены шесть пустых текстовых полей. Чехлы «Ориент» и «Ориент Плюс» сохранены по существующему seed из-за расхождения с паспортами дизайнера. В CSV эти поля пустые.
- `npm run strapi:sync-seed -- <локальная копия БД>` и `npm run catalog:export-snapshot` завершились успешно. Экспорт выполнен из локального Strapi в режиме showcase.
- `python3 scripts/check-catalog-csv.py '/Users/vik/Downloads/Каталог Grassi.csv'`, `python3 scripts/check-catalog-designer-import.py '/Users/vik/Downloads/Каталог Grassi.csv' strapi-catalog/database/seed/data.db`, `python3 scripts/check-catalog-seed.py` прошли.
- `node scripts/check-catalog-designer-feed.mjs scripts/fixtures/catalog-designer-media.json http://127.0.0.1:18400` прошёл. Проверены 92 основных файла и 100 адаптивных образцов по HTTP.
- `npm run typecheck`, `npm run build`, `npm run check:site-mode`, `npm run check:showcase-server`, `npm run check:showcase-ui`, `npm run check:showcase-bundle` прошли.
- `npm run check:catalog-api`, `npm run check:catalog-ui`, `npm run check:catalog-perf`, `npm run check:responsive-media`, `npm run check:responsive-picture`, проверки идентичности и порядка изображений прошли. UI показал 7 запросов uploads и 2 eager-изображения в первом экране.
- Выбор и контрольные суммы записаны в `scripts/fixtures/catalog-designer-selection.json` и `scripts/fixtures/catalog-designer-media.json`.
