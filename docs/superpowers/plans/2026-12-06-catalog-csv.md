# Синхронизация каталога по CSV

## Фаза 1. Импорт и регрессионный тест

- [x] `scripts/update-catalog-from-xlsx.py` читает CSV в существующем формате каталога, восстанавливает видимость позиций из файла и отключает позиции вне списка. При несопоставленном названии транзакция завершается ошибкой.
- [x] `python3 scripts/check-catalog-csv.py '/Users/vik/Downloads/Каталог Grassi - Каталог.csv'` до обновления импортёра завершилась ошибкой чтения CSV, после изменений прошла. Тест проверяет создание Блисса и Баланса, деактивацию Дуала, частичное обновление и возврат Аспекта, набор активных товаров и идемпотентность.

## Фаза 2. Данные и резервные снимки

- [x] `python3 scripts/update-catalog-from-xlsx.py '/Users/vik/Downloads/Каталог Grassi - Каталог.csv' --create-missing --database strapi-catalog/.tmp/catalog-csv-seed.db --apply` применила 30 совпадений, создала две позиции и скрыла 15 архивных записей в копии seed.
- [x] `npm run strapi:sync-seed -- strapi-catalog/.tmp/catalog-csv-seed.db` обновила seed и его манифест.
- [x] `python3 scripts/update-catalog-from-xlsx.py '/Users/vik/Downloads/Каталог Grassi - Каталог.csv' --create-missing --apply` обновила рабочую БД. Для новых товаров использованы те же идентификаторы документов, что в seed.
- [x] `npm run catalog:export-snapshot` получила 32 позиции из живого Strapi. `python3 scripts/check-catalog-seed.py` подтвердила совпадение полного и сокращённого снимков с seed.
- [x] Независимая сверка полного снимка с CSV подтвердила названия, коллекции, числовые характеристики, сторонность и заполненные текстовые поля.

## Фаза 3. Локальные проверки

- [x] `npm run typecheck` и `npm run build` прошли. Собраны Vite и админка Strapi.
- [x] `npm run check:catalog-api` и `npm run check:catalog-ui` прошли. Проверены 32 позиции, пять позиций Classic, фильтры конструкции и обновлённые карточки.
- [x] `npm run check:catalog-perf` прошла. Ответ listing 19 880 байт, девять стартовых карточек, два eager-изображения, семь запросов uploads.
- [x] `npm run check:site-mode && npm run check:showcase-server && npm run check:showcase-ui` прошла.
- [x] `git diff --check` прошла.
