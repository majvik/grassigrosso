# Каталог Grassigrosso: проверка и продолжение работы

## Локальный просмотр на Mac

Открыть **http://127.0.0.1:18622/catalog**. Карточка Balance: **http://127.0.0.1:18622/catalog?product=balance**. Vite обновляется при изменении клиентских файлов. Локальный API: 18620, Strapi: 18621. Все три слушают только loopback. Ничего не отправляется на хостинг.

```sh
python3 scripts/local-catalog-preview.py status
python3 scripts/local-catalog-preview.py stop
python3 scripts/local-catalog-preview.py start
```

Просмотр использует отдельную копию versioned seed. Исходная `strapi-catalog/.tmp/data.db` и основная БД заявок не используются. Чтобы применить новый seed после импорта, перезапустить preview: предыдущая локальная БД сохраняется в пользовательском кэше. Запуск адресный, только для текущего входа в macOS, без регистрации Login Item. На чистом checkout перед первым запуском собрать Strapi. После правок backend перезапустить preview; изменения frontend видны через HMR.

## Приоритеты данных

- `Каталог Grassi.csv`, SHA256 `c76025f59745ee26dcee2d815d5ed4e2f6c9ee21cdce97865930f60a29ff6842`. 32 активных товара; 15 ранее скрытых остались скрытыми. Заполненные тексты и атрибуты клиента первичны; пустые клетки не стирают имеющиеся значения.
- 29 паспортов сопоставлены по **точному Strapi documentId и slug**, не по английскому названию или идентификатору trial. 29 героев: 9 с наложенной биркой, 9 уже с биркой в кадре, 11 без. Девять обложек с уже встроенной биркой исправлены: исходный экспорт contain создавал серые поля. Перекадрированы из точных исходников с измеренными границами бирок; 18 версий desktop/mobile и все производные не содержат полей. Остальные 20 исходных обложек не перегенерировались.
- На 29 страницах 34 интерьерных + 106 товарных кадров в исходном порядке, 103 проверенных структурных кадра, 165 материалов со своим изображением и подписью. Кадры в разрезе не подменяют карточки материалов, модельные тексты о материалах не объединяются по общему названию. По уточнению Виктора при отсутствии авторских разрезов в блоке характеристик показываются до 4 уникальных реальных кадров этой же модели, чередуя галерею и материалы. Это не меняет исходное поле разрезов в CMS и не включает просмотрщик разрезов. Для семи групп галерея намеренно использует одинаковые исходные байты на разных моделях: сохраняются отдельные назначения и подписи.
- Авторские данные заголовка и локации записаны прямо в CMS: 18 паспортов, 11 маркированных исследований. Описание комнаты не выдаётся за подтверждённое место фотосъёмки. Не подставлять локации на Aspect, Premier, Relax, моделей нет во внешнем наборе.
- По решению Виктора у **Orient и Orient Plus — хлопковый тик, стёганный на синтепоне**. У Aspect убрано тестовое «123»; нового описания клиент не давал. Отсутствующие спецификации слоёв Balance/Bliss, размеры и несуществующие cutaways не сочинены. Старые товары/маркетинговые поля вне запроса не удалялись.
- `firmness` и `features` раздельны. Процедура старта Strapi не добавляет обратно «Разная жесткость сторон» в особенности, если в клиентской строке прямо указано только «Усиленный периметр». Это три товара: Elio, Imperio, Relax Plus. Теги и числовые жёсткости не изменены под старые данные дизайнера.

- «Ещё в коллекции» использует тот же первый кадр, что список каталога, через `getCatalogListingGallery`; ровно одно изображение, без слайдера. Используется крупный слот collection-card 768/1536 с ограничением исходным разрешением. Это отдельно проверяется на всех 32 страницах на 390/1900 px.

- Свитч `page_cover_muted` («Приглушить обложку») применяется только к hero товара: бесцветное интерактивное поле WebGL fluid-glass с мягким переменным blur; только desktop, мобильный без эффекта; в остальных секциях эффекта нет. По решению Виктора включён только `ortofoam-plus`.

## Проверки и повторный импорт

В Git сохраняются разрешённые атрибуты, исходные назначения и SHA в `scripts/fixtures/catalog-passport-*.json`. Исходные приватные файлы авторизованного сайта, cookie и учётные данные не помещать в checkout или коммит. Не править действующую базу под запущенным Strapi.

```sh
# Только схема входа, CSV и JSON располагаются у владельца.
python3 scripts/build-passport-content.py "$DESIGNER_JSON" /tmp/passport-content.json
cmp /tmp/passport-content.json scripts/fixtures/catalog-passport-content.json
cp strapi-catalog/database/seed/data.db /tmp/grassi-review-seed.db
python3 scripts/import-passport-content.py /tmp/grassi-review-seed.db "$CLIENT_CSV" scripts/fixtures/catalog-passport-assets.json
# Скрипт проверяет контрольные суммы мастеров, идентичность, второй проход без изменений, FK и integrity_check.
```

Для любых следующих обновлений заново проверить CSV/manifest и использовать новую временную копию. После утверждения локальной проверки могут быть синхронизированы versioned seed и snapshots. Пример тестов на текущем локальном проекте:

```sh
python3 scripts/check-passport-pages.py --csv "$CLIENT_CSV"
python3 scripts/check-catalog-csv.py "$CLIENT_CSV"
python3 scripts/check-catalog-seed.py
CATALOG_API_BASE_URL=http://127.0.0.1:18620 npm run check:catalog-api
CATALOG_API_BASE_URL=http://127.0.0.1:18620 npm run check:catalog-image-identity
CATALOG_API_BASE_URL=http://127.0.0.1:18620 CATALOG_UI_BASE_URL=http://127.0.0.1:18622 npm run check:catalog-ui
CATALOG_API_BASE_URL=http://127.0.0.1:18620 CATALOG_UI_BASE_URL=http://127.0.0.1:18622 npm run check:catalog-perf
node scripts/check-catalog-cover-matte.mjs
CATALOG_UI_BASE_URL=http://127.0.0.1:18622 npm run check:catalog-listing-photos
npm run check:responsive-media && npm run typecheck
SITE_MODE=showcase npm run build
```

## Отдельно: возможная публикация только в dev

**Пока только план.** Для этого проекта не переключаться на main и не менять production. На 28.12.2026 удалённый dev-манифест Timeweb на `majvik-grassigrosso-e3cd.twc1.net` совпал с 32-продуктовым snapshot ветки `origin/release/showcase-launch` (4ee3118), но перед реальным действием заново сверить branch mapping и upstream. В репозитории отсутствует Git LFS или объектное хранилище для этих uploads. Docker копирует `strapi-catalog/public` в runtime-образ, не создавая этих адаптивных картинок на сборке. Одни мастера без вариантов приведут к 404.

При явном разрешении на dev-публикацию:
1. Проверить ветку, отсутствие чужого staging и соответствие upstream (никаких force-пушей или push --all). Сохранить резервную точку и результаты проверки.
2. Выполнить `python3 scripts/audit-passport-release.py --write-nul /tmp/grassi-approved-media.nul`. Это NUL-список только нужных **новых** источников, вариантов и sidecar, а не случайные содержимое каталога uploads. Использовать его через `git add --pathspec-from-file=/tmp/grassi-approved-media.nul --pathspec-file-nul`. Исходники/seed/фикстуры/документация перечислены явно: проверить список и использовать `git add --pathspec-from-file=docs/catalog-passport-dev-files.txt`. Не делать `git add .`, git clean, push на main.
3. Перед локальным коммитом проверить `git diff --cached --stat`, `--name-only`, `--check`, список исключённых оригиналов и отсутствие секретов. Получится большой набор изображений: продумать размер пакета и не публиковать повреждённый или неполный набор. Любая смена media backend или схема дробления выпуска требует отдельного решения. Если требуется дробление, сначала только media в dev, затем код+seed+snapshots **последним** шагом.
4. После отдельного разрешения и зелёных тестов допустим лишь явный dev refspec: `git push origin HEAD:refs/heads/release/showcase-launch`. Не трогать production. Сверить обновлённый manifest, репрезентативные модели и доступность разрешённых медиа на dev.

## Docker rollout fix, 28.12.2026

Лог Timeweb для `90ca778` подтверждает успешную сборку web/Strapi и остановку BuildKit на экспорте образа (`Unavailable / EOF / graceful_stop`). Контекст 7,79 GB. Не исключать все uploads. Managed блок `.dockerignore` убирает только 4608 незадействованных производных из контекста (около 4,04 GB); `prepare-runtime-public.mjs` сохраняет все оригиналы, все семейства связанных записей (включая скрытые) и файлы из текущих snapshots. Обязательные 6901 активных пути проверяются на входе и выходе, отдельный аудит проверил 7682 идентичных файла вместе с мастер-картинками. Папка runtime логически 3,91 GB, без надежды на сохранение hardlink при экспорте. При следующем изменении каталога обновлять managed блок `node scripts/prepare-runtime-public.mjs . /tmp/<new-stage>` и `node scripts/update-docker-media-ignore.mjs /tmp/<new-stage>`, затем `--verify`. Если активный путь исключён, сборка завершается явной ошибкой вместо битой картинки.
