# План переключателя просмотрщика характеристик

## 1. Локальный запуск и тесты

- [x] Запустить Strapi, API и Vite командой `npm run dev:all`. Каталог и Strapi Admin отвечают HTTP 200, API `/health` возвращает `status: ok`.
- [x] Дополнить `scripts/check-product-page-cms-schema.mjs`, `scripts/check-catalog-api.mjs` и `scripts/check-catalog-ui.mjs`. До реализации `npm run check:product-page-cms-schema` упал на отсутствующем атрибуте и поле в layout.

## 2. Реализация и проверка

- [x] Добавить обязательный Boolean с default false в Product и layout Content Manager. Заполнить только пустые значения при bootstrap Strapi. Передать поле через полный feed. В карточке сохранить сетку характеристик и убрать кнопки открытия при включённом переключателе.
- [x] `npm run check:product-page-cms-schema` — прошёл. В локальной SQLite поле выключено у 41 из 41 товара. Метаданные Content Manager подтверждают, что поле видимо и расположено сразу после изображений характеристик.
- [x] `npm run check:catalog-api` — прошёл на рабочей базе. `CATALOG_API_BASE_URL=http://127.0.0.1:3001 npm run check:catalog-api` — прошёл на временной копии сида. На той же копии записали значение для Davos и проверили через HTTP, что его feed отдаёт true, а Orient продолжает отдавать false.
- [x] `CATALOG_UI_BASE_URL=http://127.0.0.1:5177 npm run check:catalog-ui` — прошёл на временной копии сида с 45 товарами. Chrome проверил полноэкранный просмотр характеристик на десктопе и мобильном, сохранение изображений и отсутствие окна при включённом переключателе, открытие основной галереи.
- [x] `npm run check:product-page-prototype` — прошёл после обновления устаревших проверок обложки, галереи и шкалы жёсткости под текущие компоненты.
- [x] `npm run typecheck`, `npm run build` и `git diff --check` — прошли.
- [x] `npm run check:catalog-perf` — прошёл на рабочей базе. Listing API 25 461 байт, 6 карточек, 886 DOM-узлов, 2 eager-ресурса, 0 скрытых eager-ресурсов, 86 КБ uploads, TTFB 169 мс, DCL 323 мс.

Запуск `npm run check:catalog-ui` на рабочей базе завершился таймаутами проверок счётчиков каталога и фильтров: скрипт рассчитан на сид с 45 товарами, рабочая база содержит 41. Полный сценарий повторён успешно на отдельной копии сида. Сайт оставлен запущенным на рабочей базе.

## 3. Уточнение названия и значения по умолчанию

- [x] Заменить поле на «Включить просмотрщик изображений характеристик» с default false. Отсутствующее значение и «Нет» показывают изображения без просмотра, «Да» включает просмотрщик.
- [x] До изменения `npm run check:product-page-cms-schema` упал на отсутствующем новом поле. После изменения `npm run check:product-page-cms-schema`, `npm run check:product-page-prototype`, `npm run typecheck`, `npm run build` и `git diff --check` прошли.
- [x] `npm run check:catalog-api` прошёл на рабочей базе и с `CATALOG_API_BASE_URL=http://127.0.0.1:3001` на копии сида. В рабочей базе и её публичном API 41 из 41 товаров имеют false. В layout Strapi видимо новое поле с точным названием, предыдущего поля нет.
- [x] `CATALOG_UI_BASE_URL=http://127.0.0.1:5177 npm run check:catalog-ui` прошёл на копии сида. Chrome проверил оба состояния и основную галерею. Каталог и Strapi Admin на рабочей базе отвечают HTTP 200.
