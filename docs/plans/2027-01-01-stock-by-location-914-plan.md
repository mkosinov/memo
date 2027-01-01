# План: склад по локациям (#914)

## Goal

Реализовать спеку `docs/specs/2027-01-01-stock-by-location-914-design.md`: третий тип каталога — складской товар с вариантами; категории-папки и галочка «Показывать на витрине» на всю категорию; склады (склад каждой локации создаётся сам, ручные — вручную) с архивированием остатков перемещением; документы движений — поступление, перемещение, списание из записи, инвентаризация — с пересчётом остатков; остатки и список «К докупке»; раздел админки «Склад» из 5 страниц; разделы витрины на сайте. Доменные правила: `docs/domain-rules/stock.md`.

## Architecture

Снизу вверх:

- **БД**: одна миграция от текущей головы Alembic (на момент написания плана — `944ab785a0d4`, миграция #944; голова движется — идёт волна зарплат #942–#945; спека называла `917ab785a0d1` — на момент дизайна она была головой; если к старту реализации появилась более новая — миграция цепляется за неё): 9 новых таблиц (`shop_categories`, `shop_stock_items`, `shop_stock_variants`, `service_stock_items`, `visit_stock_items`, `warehouses`, `stock_documents`, `stock_operations`, `stock_balances`); пересборка `shop_offers` — `price_kopecks` становится nullable, CHECK цены заменяется именованным `ck_shop_offers_price`, прежний CHECK сертификата получает имя `ck_shop_offers_certificate_nominal`, добавляется `category_id`; заливка — категории «Сертификаты» и «Картины», категория существующим товарам по типу, склад каждой локации (включая архивные). Модели несут ту же схему: create_all-БД (тесты, сид, e2e) миграцию не проходят, поэтому две категории и склады локаций сида заводит сид.
- **Домен**: `backend/src/domain/stock.py` — остаток как сумма строк движений, «К докупке»; `backend/src/domain/shop_kinds.py` — реестр типов товара `OFFER_KINDS`.
- **Сервисы** (вертикали «таблица → endpoint/service/repo», `docs/domain-rules/service-layer.md`): `shop_categories`, `warehouses`, `stock_documents`; остатки и сводка — читающие функции `backend/src/services/stock.py`; операции локаций — сценарии `backend/src/usecases/locations.py` (склад локации, архивация с остатками).
- **API**: `/api/v1/shop/categories` (+ `/all`, `/showcase`), `/api/v1/warehouses`, `/api/v1/stock/documents`, `/api/v1/stock/balances`, `/api/v1/stock/summary`, `POST /api/v1/records/{record_id}/stock-write-offs`, `GET /api/v1/public/shop/sections`; расширения каталога (тип `stock`, фильтр `kind`), услуги (`stock_items`), визита (`stock_items`), архивации локации (`move_stock_to`). Маршрутизаторы подключаются в `backend/src/main.py` там же, где остальные (`app.include_router(..., prefix="/api/v1/...")`).
- **Удаление** (`docs/domain-rules/deletion.md`): документ движения — лист семейства (`{expected: {}}`); категория — зависимая с авто-каскадом; ручной склад — архивируемая сущность единого конвейера без `resolutions`; новые рёбра — строки `FK_MATRIX` (`backend/src/domain/deletion.py`).
- **Фронт**: `@memo/api-client` — новые модули `stock.ts`, `warehouses.ts`, `shopCategories.ts`, расширение схем каталога, услуги, визита, локации; админка — раздел «Склад», справочник «Категории товаров», правки «Витрины», «Сертификатов», формы услуги, панели записи, страницы локаций; сайт — переключатель разделов `/shop` по открытым разделам.

## Tech Stack

Backend: FastAPI, Pydantic, SQLAlchemy async, alembic (batch, raw SQL), SQLite/WAL, pytest. Frontend: TypeScript, zod (`@memo/api-client`), Next.js 14/React, TanStack Query, Vitest, Playwright. Новых зависимостей нет.

Канон домена внесён тем же коммитом, что и план: `docs/domain-rules/stock.md` (новый), правки `shop.md`, `deletion.md`, `_overview.md`, `service-layer.md`, `locations.md`.

## Уточнения спеки по живому коду

Поведение не меняется; ниже — как требования спеки ложатся на код `main`, сверенный при написании плана.

1. Ошибка занятой базы: спека пишет «503 с `Retry-After`, как у счетов #850» — действующий обработчик `backend/src/main.py` отдаёт 503 `DB_BUSY` без заголовка. Заголовок добавляется в общий обработчик (Task 5).
2. Даты движений: `occurred_at` хранится наивным местным временем студии, как `activity.start`, по умолчанию `business_now()`; включительные фильтры `date_from`/`date_to` считаются по календарной дате без пересчёта поясов (Task 5).
3. Ошибки: общего класса исключения в `backend/src/errors.py` нет — ошибки бросаются `HTTPException` с телом по форме `ErrorDetail`. Доменные ошибки склада — классы в `backend/src/domain/errors.py` по образцу `CashboxDomainError`. Коды без имени в спеке (решение плана по образцу `RECORD_NOT_FOUND`): 404 — `WAREHOUSE_NOT_FOUND`, `STOCK_DOCUMENT_NOT_FOUND`, `SHOP_CATEGORY_NOT_FOUND`; пустая частичная инвентаризация — 422 `INVENTORY_EMPTY`.
4. Очистка e2e-баз: ручного списка таблиц нет — `frontend/admin/e2e/fixtures/seed-reset.ts` применяет сгенерированный канон сида (`backend/scripts/gen_seed_canon.py`), он очищает все таблицы, кроме `BLACKLIST_TABLES`. Сид сегодня не заводит строк каталога — две категории и склады локаций добавляет сид (Task 1), канон пересобирается.
5. Пересборка `shop_offers` с `copy_from` — приём новый для репозитория; `batch_alter_table` с именованными CHECK — штатный.
6. «Витрина» (`/shop`): список — простой перечень, публикация — кнопка «Опубликовать/Скрыть» в форме. Для колонки «Категория» список переводится на общий `DataTable`, кнопка публикации — на галочку «Показывать на витрине» (Task 12).
7. Меню: спека ждёт раздел «Склад» непосредственно перед «Уведомлениями» — это правило и выполняется. Раздел «Финансы» уже есть на `main` (появился с #942, стоит перед «Справочниками» с пунктом «Расчёт зарплат»); #913 (в реализации) дополнит его своими пунктами — на место «Склада» это не влияет.
8. Локации: архивация и восстановление — наследуемые методы `ArchiveService` (`backend/src/services/generic.py`), окна подтверждения у «В архив» нет — окно перемещения остатков пишется с нуля (Task 6, Task 14).
9. `MASTER_ALLOWED_PATHS` живёт только во фронте (`Menubar.tsx` → `AuthGate.tsx`); права API задаются отдельно в `ROLE_PERMISSIONS`.
10. Проверка владельца записи — `_record_scoped_or_404` (`backend/src/api/v1/payments.py`), чужая запись даёт 404; подмаршрутов `/api/v1/records/{record_id}/...` сегодня нет — списание становится первым (Task 9).
11. Голова миграций: в спеке — `917ab785a0d1`; за время дизайна голова ушла на три миграции волны зарплат (#942–#944, сейчас `944ab785a0d4`) и может уйти ещё (#945 в очереди); миграция цепляется за текущую голову на старте реализации (Task 1).

## Соответствие сценариев спеки и проверок

| Сценарий (User Scenarios спеки) | Задачи | E2E-спек (Task 15) |
|---|---|---|
| US-1 товар с вариантами и галочка в услуге | 2, 3, 8, 12, 14 | `stock-item-variants-and-service-flag` |
| US-2 склады, поступление, архивация с остатками | 1, 4, 5, 6, 13, 14 | `stock-warehouses-and-receipt` |
| US-3 размер в записи и «Запрошено» | 8, 10, 14 | `stock-booking-requested-variant` |
| US-4 списание из записи | 9, 14 | `stock-write-off-from-record` |
| US-5 мастер — только своя запись | 4, 5, 9, 12–14 | `stock-master-own-record-only` |
| US-6 инвентаризация: полная, по категории, частичная | 7, 13 | `stock-inventory-full-category-partial` |
| US-7 перемещение, минус, правка и удаление документа | 5, 13 | `stock-transfer-edit-delete-recompute` |
| US-8 «К докупке» и меню | 10, 12, 13 | `stock-reorder-list-and-menu` |
| US-9 галочка категории, удаление категории, сайт | 2, 3, 11, 12 | `stock-category-showcase-and-delete` |

Браузерные E2E админки пишутся в Task 15 (RED-GREEN-REFACTOR); до этого сценарий закрывается pytest/vitest-проверками своей задачи. E2E сайта (скрытый раздел `/shop`) пишется в Task 11. Порядок задач: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11; фронт 12–14 — после своих API; Task 15 — после всех.

## Task 1: Модели, миграция, сиды

### Classification: large

### Dispatch:

1. Модели каталога и связок. `backend/src/models/shop.py`: `ShopCategory` (`shop_categories`: UUID, `title` до 200 знаков, даты; уникальный индекс `ux_shop_categories_lower_title` по `lower(trim(title))` — образец `ux_locations_lower_short_title` в `backend/src/models/location.py`), `ShopStockItem` (`shop_stock_items`: `offer_id` PK/FK → `shop_offers.id` каскад, `title` до 200, `unit` до 20 с умолчанием «шт», `archived`, даты), `ShopStockVariant` (`shop_stock_variants`: UUID, `offer_id` FK каскад, `title` до 100, `position`, `min_stock` — целое ≥ 0 или NULL, даты; уникальные (`offer_id`, `title`) и (`offer_id`, `position`)); в `ShopOffer` — `price_kopecks` nullable, `category_id` (FK → `shop_categories.id`, SET NULL), оба CHECK именуются: `ck_shop_offers_price` = `(kind = 'stock' AND price_kopecks IS NULL) OR (typeof(price_kopecks) = 'integer' AND price_kopecks > 0)`, `ck_shop_offers_certificate_nominal` — прежнее условие номинала. `backend/src/models/service_stock.py`: `ServiceStockItem` (`service_stock_items`: составной ключ (`service_id`, `offer_id`), оба FK каскад, `per_visitor` по умолчанию false — образец `backend/src/models/service_material.py`). `backend/src/models/visit_stock.py`: `VisitStockItem` (`visit_stock_items`: составной ключ (`visit_id`, `offer_id`), `variant_id` FK → `shop_stock_variants.id`, RESTRICT, nullable). Регистрация новых моделей в `backend/src/models/__init__.py` (импорт + `__all__`) — @backend-coder — `cd backend && uv run pytest tests/test_shop.py tests/test_shop_catalog.py` без регрессий.
2. Модели склада — `backend/src/models/stock.py`: `Warehouse` (`warehouses`: UUID, `title` до 200 nullable, `location_id` FK → `locations.id` уникальный nullable, `is_active`, даты; CHECK `ck_warehouses_owner` — заполнено ровно одно из `title` и `location_id`), `StockDocument` (`stock_documents`: UUID, `kind` `receipt | transfer | write_off | inventory`, `warehouse_id` FK RESTRICT, `to_warehouse_id` FK RESTRICT nullable, `record_id` FK → `records.id` SET NULL nullable, `occurred_at`, `comment`, `coverage`, `category_id` FK → `shop_categories.id` SET NULL nullable, `request_id`, `created_by`, уникальный `ux_stock_documents_request` (`created_by`, `request_id`), даты), `StockOperation` (`stock_operations`: целочисленный id, `document_id` FK каскад, `kind` `in | out`, `warehouse_id` FK RESTRICT, `variant_id` FK → `shop_stock_variants.id` RESTRICT, `qty` целое со знаком, `counted_qty`, `expected_qty`, `visit_id` FK → `visits.id` SET NULL nullable, даты; частичные уникальные индексы `ux_stock_operations_visit_line` по (`document_id`, `variant_id`, `visit_id`) `WHERE visit_id IS NOT NULL` и `ux_stock_operations_line` по (`document_id`, `kind`, `warehouse_id`, `variant_id`) `WHERE visit_id IS NULL` — образец `ux_certificate_operations_issue` в `backend/src/models/certificate.py`), `StockBalance` (`stock_balances`: составной ключ (`warehouse_id`, `variant_id`), `qty`, `updated_at`; FK на склад — каскад). Регистрация в `backend/src/models/__init__.py` — @backend-coder — `create_all` поднимает все 9 таблиц с индексами и CHECK: `cd backend && uv run pytest tests/test_shop.py tests/test_shop_catalog.py` без регрессий.
3. Миграция новый файл в `backend/alembic/versions/` с именем вида `*_stock_by_location.py` и `down_revision = "944ab785a0d4"` (текущая голова на момент написания плана — миграция #944; если к старту реализации появилась более новая, цепляться за неё; идентификатор ревизии генерирует Alembic), одна транзакция, по разделу спеки «Миграция и совместимость»: создание `shop_categories` и остальных 8 таблиц с именованными CHECK и частичными индексами (рецептура именованных CHECK — `915ab785a0d1_add_photo_library.py`, `a7b8c9d0e1f2_rename_location_tag_label_fields.py`); пересборка `shop_offers` через `op.batch_alter_table("shop_offers", copy_from=ShopOffer.__table__)` — безымянные CHECK не переносятся, оба создаются заново с именами из шага 1, добавляется `category_id`; заливка отдельной функцией, вызываемой из `upgrade`: категории «Сертификаты» и «Картины» (без дублей по уникальному названию), `category_id` существующим товарам по типу (`published` не трогается), склад каждой локации, включая архивные (`INSERT … SELECT … WHERE NOT EXISTS`); `downgrade` — предварительный подсчёт товаров с `price_kopecks IS NULL` или `kind = 'stock'`: ненулевое число — остановка с числом строк (образец `922e9f141ace_shop_kopecks.py`), иначе удаление добавленного вместе с категориями. Тест `backend/tests/test_migration_stock_914.py` по образцу `backend/tests/test_migration_certificates.py` (`_cfg` из `tests/test_migration_cashboxes.py`): база на ревизии `944ab785a0d4` (родитель новой миграции) с предложениями сертификата и картины, заказом и двумя локациями (одна архивная) → `upgrade` до головы — строки, UUID и связи (`shop_order_items`, `shop_paintings`) сохранены, оба именованных CHECK есть, `PRAGMA foreign_key_check` пуст, CHECK цены пропускает складской товар без цены и отклоняет сертификат без цены, CHECK склада отклоняет строку `warehouses` с обоими полями и без обоих, категории заведены, товары отнесены по типу с прежними галочками, у каждой локации склад; двукратный вызов заливки дублей не создаёт; `downgrade` при складском товаре останавливается с числом строк, на исходных данных проходит — @backend-coder — `cd backend && uv run pytest tests/test_migration_stock_914.py`.
4. Сиды и SQLAdmin. `backend/src/seed/seed.py`: `_seed_shop_categories` («Сертификаты», «Картины») и `_seed_warehouses` (склад каждой локации сида) внутри `seed_data`; проверки в `backend/tests/test_seed.py`; канон пересобрать — `bash backend/scripts/recreate_dev_db.sh && uv run python scripts/gen_seed_canon.py` — после чего `backend/tests/test_seed_canon.py` зелёный. `backend/src/admin/setup.py`: представления только на чтение для всех 9 новых моделей по образцу `PaymentAdmin`, внесение в `ALL_ADMIN_VIEWS`; тест по образцу `backend/tests/test_admin_payment_readonly.py` — @backend-coder — `cd backend && uv run pytest tests/test_seed.py tests/test_seed_canon.py tests/test_admin_payment_readonly.py`.
5. Матрица удаления и коды ошибок. `backend/src/domain/deletion.py`: строки `FK_MATRIX` и счётчики для всех новых входящих рёбер с действиями по матрице `docs/domain-rules/_overview.md` (категория ← товары и инвентаризации; склад ← документы и строки; локация ← склад; запись ← документы списания; визит ← строки движений и `visit_stock_items`; услуга ← `service_stock_items`; документ ← свои строки; вариант ← строки движений и `visit_stock_items`) — обработчики и маршруты добавляются задачами 2, 4–6, 8; страж `backend/tests/test_delete_matrix_guard.py` остаётся зелёным (таблицы без жёсткого удаления исключаются так же, как таблицы каталога #917). `backend/src/errors.py`: коды спеки — 422 `VARIANT_TITLE_CONFLICT`, `VARIANT_IN_USE`, `VARIANT_NOT_OF_ITEM`, `STOCK_ITEM_UNAVAILABLE`, `VISIT_STOCK_ITEM_NOT_PER_VISITOR`, `VISIT_NOT_VISITED`, `STOCK_LINE_DUPLICATE`, `STOCK_KIND_NOT_ALLOWED`, `INVENTORY_NOT_FULL`, `INVENTORY_CATEGORY_MISMATCH`, `INVENTORY_EMPTY`, `WAREHOUSE_UNAVAILABLE`, `WAREHOUSE_ARCHIVED`, `WAREHOUSE_LINKED`, `WAREHOUSE_NEGATIVE_BALANCE`, `WAREHOUSE_NOT_EMPTY`, `LOCATION_STOCK_NOT_EMPTY`; 409 `STOCK_BALANCE_CHANGED`, `STOCK_REQUEST_CONFLICT`, `WAREHOUSE_TITLE_CONFLICT`, `CATEGORY_TITLE_CONFLICT`; 404 `WAREHOUSE_NOT_FOUND`, `STOCK_DOCUMENT_NOT_FOUND`, `SHOP_CATEGORY_NOT_FOUND` — с русскими сообщениями в `ERROR_MESSAGES`; в `backend/src/domain/errors.py` — `StockError` (код, статус, детали) по образцу `CashboxDomainError` — @backend-coder — `cd backend && uv run pytest tests/test_delete_matrix_guard.py`.

### Required Docs

- `docs/domain-rules/stock.md` — разделы «Товары и категории», «Склады», «Остаток», «Движения»: таблицы, ключи, знаки количества.
- `docs/domain-rules/shop.md` — типы товаров, именованные CHECK каталога.
- `docs/domain-rules/_overview.md` — матрица внешних ключей: действия новых рёбер.
- Спека — разделы «Данные и инварианты» (состав колонок), «Миграция и совместимость» (шаги миграции и заливки).

### DoD

`cd backend && uv run pytest tests/test_migration_stock_914.py tests/test_delete_matrix_guard.py tests/test_seed.py tests/test_seed_canon.py tests/test_admin_payment_readonly.py tests/test_shop.py` зелёный; канон сида пересобран; сценарии 2 и 9 на этом этапе закрыты проверками миграции, E2E — Task 15.

## Task 2: Категории товаров

### Classification: large

### Dispatch:

1. Справочник. Схемы `backend/src/schemas/shop_category.py` (`ShopCategoryCreate`, `ShopCategoryPatch` (`title`), `ShopCategoryView` `{id, title, offers_count, published_count}`, `ShopCategoryListParams(PaginationParams)` с `q`, `ShopCategoryShowcaseIn {published}`, `ShopCategoryShowcaseOut {updated, skipped: [{offer_id, code}]}`); сервис `backend/src/services/shop_categories.py`; маршрутизатор `backend/src/api/v1/shop_categories.py` под `/api/v1/shop/categories` с `require_admin`, мутации под `verify_fetch_metadata`. `GET` — постранично, `title ASC`, `q`, счётчики товаров и опубликованных; `GET /all` — простой массив с пределом `BARE_LIST_MAX_ROWS` (`BareListLimitExceededError` → 422); `POST`, `PATCH /{id}` — название обрезается, пустое — 422, повтор без учёта регистра — 409 `CATEGORY_TITLE_CONFLICT`. `EXPECTED_PAGINATED_LISTS` в `backend/tests/test_list_id_uniform_guards.py` +1 — @backend-coder — `cd backend && uv run pytest tests/test_shop_categories.py tests/test_list_id_uniform_guards.py`.
2. Галочка категории — `POST /api/v1/shop/categories/{id}/showcase` `{published: true | false}` одной транзакцией: снятие — всем товарам категории без условий; установка — всем товарам категории, кроме картин, картина — только при условиях публикации #917 (та же проверка пригодности, что в PATCH каталога; коды причин `painting_photo_required`, `painting_studio_unavailable`), непригодные возвращаются в `skipped`; товары в архиве не затрагиваются; ревизия каждого изменённого товара растёт на 1 тем же условным UPDATE, что PATCH каталога, у пропущенных не меняется; ответ `{updated, skipped}`; аудит по строке на изменённый товар, после коммита метки `shop_categories` и `shop_offers` (`mark_changed`, `backend/src/events/emitter.py`). Тест со складским товаром дописывается в Task 3 — @backend-coder — `cd backend && uv run pytest tests/test_shop_categories.py -k showcase`.
3. Удаление — `DELETE /api/v1/shop/categories/{id}` единым конвейером (`backend/src/api/v1/_delete_family.py`: `form_rejection` → сухой прогон → `stale_expected_entities` → коммит): без товаров и инвентаризаций сухой прогон даёт 204; иначе 409-дерево с видимыми авто-узлами «Товары: N» и «Инвентаризации: N» (пустого узла нет; инвентаризации считаются по `stock_documents.category_id`); без тела и флага — 422 `expected_state_required`; коммит `{resolutions: {}, expected}` с subset-сверкой отвязывает товары (`category_id` NULL, галочки не меняются) и обнуляет категорию у инвентаризаций. Обработчики в `NULLIFY_HANDLERS`, префикс `shop/categories` в `_PREFIX_TO_SUBJECT` (`backend/tests/test_delete_matrix_guard.py`); тест с инвентаризацией дописывается в Task 7 — @backend-coder — `cd backend && uv run pytest tests/test_shop_categories.py tests/test_delete_matrix_guard.py`.
4. `packages/api-client/src/shopCategories.ts` по образцу `certificates.ts`: `listAdminShopCategories(params, signal?)`, `listAllAdminShopCategories()`, `createAdminShopCategory`, `updateAdminShopCategory`, `setAdminShopCategoryShowcase(id, published)`, `dryRunDeleteShopCategory(id)`, `resolveDeleteShopCategory(id, {resolutions: {}, expected})`; экспорт в `index.ts`; тест `shopCategories.test.ts` по образцу `cashboxes.test.ts` — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Товары и категории»: правило галочки категории и удаления категории.
- `docs/domain-rules/deletion.md` — таблица применения: строка категории.
- `docs/domain-rules/shop.md` — условия публикации картины.
- Спека — раздел «API и безопасность», пункт о категориях; Tests «Категории», «Галочка категории».

### DoD

`cd backend && uv run pytest tests/test_shop_categories.py tests/test_delete_matrix_guard.py tests/test_list_id_uniform_guards.py` зелёный; E2E сценария 9 — Task 15.

## Task 3: Каталог — тип `stock`

### Classification: large

### Dispatch:

1. Реестр типов — `backend/src/domain/shop_kinds.py`: `OFFER_KINDS = ("certificate", "painting", "stock")`; неизвестный `kind` в запросе — 422 схемной валидацией. Все литералы типов заменяются реестром: `backend/src/schemas/shop_catalog.py`, `backend/src/schemas/shop.py`, `backend/src/api/v1/shop.py`, `backend/src/api/v1/certificates.py`, `backend/src/services/shop.py`, `backend/src/services/shop_catalog.py`. Публичные маршруты по-прежнему отдают только сертификаты и картины, checkout отвергает складской товар существующей проверкой типа — @backend-coder — `cd backend && uv run pytest tests/test_shop.py tests/test_shop_catalog.py`.
2. Третий тип в каталоге — `backend/src/schemas/shop_catalog.py`, `backend/src/api/v1/shop.py`: `StockCreate` (`title`, `price_rub?` — отсутствие или NULL значит «цена не задана», `category_id?`, `unit?`, `archived?`, `published?`, `stock_variants: [{title, min_stock?}]`) — третий член объединения по `kind`; `category_id` принимается любым типом (несуществующий — 404 `SHOP_CATEGORY_NOT_FOUND`); `GET /api/v1/shop/offers` получает повторяемый фильтр `kind` (по умолчанию — `certificate` и `painting`) параметрами одной моделью `Annotated[OfferListParams, Query()]`; `AdminOfferView.kind` расширен, у складского товара название полем верхнего уровня, `price_rub` и `price_kopecks` — число или NULL, у всех товаров `category_id` и `category_title` — @backend-coder — `cd backend && uv run pytest tests/test_shop_stock_catalog.py`.
3. Варианты и цена в POST и PATCH: строка с `id` переименовывает вариант, без `id` создаёт, `position` — по порядку строк; вариантов не меньше одного, пустое название только у единственного варианта («целиком»), пустой `stock_variants` заменяется одним вариантом «целиком»; список с пустым названием вместе с другими — 422; повтор названия — 422 `VARIANT_TITLE_CONFLICT`; `min_stock` отрицательное — 422; вариант, отсутствующий в списке, удаляется, если у него нет движений и запросов посетителей, иначе — 422 `VARIANT_IN_USE` со списком названий. В PATCH NULL разрешён ровно двум полям — `price_rub` у типа `stock` (стирает цену) и `category_id` у любого типа (без категории); NULL в остальных полях и у сертификата с картиной — по-прежнему 422 `invalid_offer_patch`; поле `kind` в PATCH — 422; `published: true` у складского товара сохраняется. Тест галочки категории со складским товаром (Task 2, шаг 2) дописывается сюда — @backend-coder — `cd backend && uv run pytest tests/test_shop_stock_catalog.py tests/test_shop_categories.py` по списку Tests спеки «Каталог».
4. `packages/api-client/src/shop-catalog.ts`: `adminOfferSchema.kind` — три типа, `price_rub` nullable, `category_id`, `category_title`, у складского товара `unit`, `archived`, `stock_variants`; `listAdminShopOffers` принимает `kind`; типы `StockOfferCreate`, `StockOfferPatch`. Тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Товары и категории»: варианты, архив товара, цена.
- `docs/domain-rules/shop.md` — реестр типов, список каталога с фильтром `kind`.
- Спека — «Концепт и границы» (абзацы «Складской товар», «Витрина сайта»), «Данные и инварианты» (первые 3 пункта, «Публичная пригодность»), раздел «API и безопасность», пункт о каталоге; Tests «Каталог».

### DoD

`cd backend && uv run pytest tests/test_shop_stock_catalog.py tests/test_shop.py tests/test_shop_catalog.py` зелёный; E2E сценариев 1 и 9 — Task 15.

## Task 4: Склады — справочник

### Classification: large

### Dispatch:

1. Права и справочник. В `backend/src/auth/permissions.py` мастеру добавляется `stock:read` (в `ROLE_PERMISSIONS`), `stock:write` остаётся только администратору. Схемы `backend/src/schemas/warehouse.py` (`WarehouseCreate`, `WarehousePatch`, `WarehouseView` `{id, title, location_id, location_title, items_in_stock, is_active}`, `WarehouseListParams(PaginationParams)` со `status: active | archived | all`, `WarehouseDeleteBody`); сервис `backend/src/services/warehouses.py` (`WarehouseService` над `ArchiveService`); маршрутизатор `backend/src/api/v1/warehouses.py`. `GET` — постранично, право `stock:read`, мастер видит только активные, у склада локации название — имя локации, `items_in_stock` — число позиций с ненулевым остатком; `POST`, `PATCH /{id}` — только ручные склады (склад локации — 422 `WAREHOUSE_LINKED`), название после обрезки уникально среди активных без учёта регистра — иначе 409 `WAREHOUSE_TITLE_CONFLICT`; `POST /{id}/restore` — только ручные склады (склад локации — 422 `WAREHOUSE_LINKED`: он возвращается из архива только вместе с локацией), занятое название — 409 `WAREHOUSE_TITLE_CONFLICT`. `EXPECTED_PAGINATED_LISTS` +1; матрица 403 мастера в `backend/tests/test_master_scope_contract.py` пополняется мутациями складов — @backend-coder — `cd backend && uv run pytest tests/test_warehouses.py tests/test_master_scope_contract.py tests/test_list_id_uniform_guards.py`.
2. Удаление — `DELETE /api/v1/warehouses/{id}`: отложенный контракт без `resolutions` — `?dry_run=true` → 204 без движений или 409-дерево с блокирующим узлом «Движения: N» (`allowed_actions: []`; текст подсказки в `message` узла зависит от состояния склада — активному предлагается архивирование, архивному объясняется, что история хранится в архиве и удалить склад можно после восстановления, предварительно удалив движения); без тела и флага — 422 `expected_state_required`; коммит `{expected: {}}` после кольца 5 секунд → 204, повторный коммит — тихий успех; движения, появившиеся за окно, — 409 `stale_dependencies` с деревом; склад локации — 422 `WAREHOUSE_LINKED`; нулевые строки остатков удаляются вместе со складом. Обработчики в `FK_MATRIX[Warehouse]`, префикс `warehouses` в `_PREFIX_TO_SUBJECT` (`backend/tests/test_delete_matrix_guard.py`) — @backend-coder — `cd backend && uv run pytest tests/test_warehouses.py tests/test_delete_matrix_guard.py`.
3. `packages/api-client/src/warehouses.ts`: `listWarehouses(params, signal?)`, `createWarehouse`, `updateWarehouse`, `restoreWarehouse`, `archiveWarehouse(id, {moveBalancesTo}?)` со схемой `WarehouseArchiveResponse` (серверная часть — Task 6), `dryRunDeleteWarehouse(id)`, `resolveDeleteWarehouse(id, {expected: {}})`; тест `warehouses.test.ts` — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Склады», «Доступ».
- `docs/domain-rules/deletion.md` — таблица применения: строка склада; контракт ошибок коммита D4.
- `docs/domain-rules/_overview.md` — матрица внешних ключей: строка склада.
- Спека — «Данные и инварианты» (`warehouses`, «Удаление»), раздел «API и безопасность», пункт `GET /api/v1/warehouses`; Tests «Склады» (справочная часть), «Права и аудит».

### DoD

`cd backend && uv run pytest tests/test_warehouses.py tests/test_delete_matrix_guard.py tests/test_master_scope_contract.py` зелёный; E2E сценариев 2 и 5 — Task 15.

## Task 5: Движения — домен остатков, поступление и перемещение

### Classification: large

### Dispatch:

1. Домен `backend/src/domain/stock.py`: `compute_balance(operations)` — сумма `qty` строк ключа (склад, вариант), для истории строки упорядочены по (`occurred_at`, id); `recalculate(session, keys)` — пересчёт затронутых ключей в `stock_balances` в той же транзакции, у перемещения — оба склада. Тест `backend/tests/domain/test_stock.py` по примеру Tests спеки «Вычисление остатка»: поступление 15 → списание 3 → инвентаризация с пересчитанным 10 (−2) → списание 2 → поступление 5, датированное раньше инвентаризации, → 13; одинаковая дата — по id; списание 20 при остатке 8 → −8 — @backend-coder — `cd backend && uv run pytest tests/domain/test_stock.py`.
2. Создание документов — сервис `backend/src/services/stock_documents.py`, схемы `backend/src/schemas/stock.py`, маршрутизатор `backend/src/api/v1/stock.py`: `POST /api/v1/stock/documents` (только администратор, `stock:write`, `verify_fetch_metadata`) — поступление (`warehouse_id`, `lines: [{variant_id, qty}]`) и перемещение (`warehouse_id`, `to_warehouse_id` не равен ему; логические строки → две строки базы на позицию: `out` с отрицательным количеством на источнике, `in` с положительным на получателе); вид `write_off` здесь — 422 `STOCK_KIND_NOT_ALLOWED`, вид `inventory` — Task 7. Проверки: склад активен, иначе 422 `WAREHOUSE_UNAVAILABLE`; товар не в архиве, иначе 422 `STOCK_ITEM_UNAVAILABLE`; количество — целое больше 0; документ без строк — 422; повтор строки — 422 `STOCK_LINE_DUPLICATE`; минус не блокируется. Транзакция начинается с `BEGIN IMMEDIATE` (образец — `checkout` в `backend/src/services/shop.py`), после записи строк — пересчёт остатков; идемпотентность: уникальная пара (`created_by`, `request_id`) — повтор с той же полезной нагрузкой возвращает сохранённый документ, иная полезная нагрузка — 409 `STOCK_REQUEST_CONFLICT`; в обработчик `DB_BUSY` (`backend/src/main.py`) добавляется заголовок `Retry-After`. Ядра сервиса (создание документа, пересчёт) — методы без транзакции: их вызовут архивирование с остатками (Task 6) и списание из записи (Task 9). Тест-инвариант `stock_balances`: фиксированное зерно, 200 случайных операций (создание документа, правка количества строки, удаление документа) над 3 товарами, 6 вариантами, 3 складами — после каждой операции остаток каждого ключа равен вычислению по строкам (инвентаризация и списание из записи входят в генератор в Tasks 7 и 9) — @backend-coder — `cd backend && uv run pytest tests/test_stock_documents.py`.
3. Список, карточка, правка, удаление — тот же сервис и маршрутизатор: `GET /api/v1/stock/documents` (`stock:read`, постранично, параметры одной моделью `Annotated[StockDocumentListParams, Query()]`: `date_from`/`date_to` включительно по календарной дате, `warehouse_id`, `kind`, повторяемый `offer_id`, `record_id`; порядок `occurred_at DESC, id DESC`; администратор видит всё, мастер — только списания своих записей, документы без записи — только администратору); `GET /{id}` (чужое мастеру — 404); `PUT /{id}` (`occurred_at`, `comment`, `lines` — замена: проверки создания применяются к новым и изменённым строкам, неизменённые сохраняются как есть; смена вида, складов или записи — 422; архивный склад — 422 `WAREHOUSE_ARCHIVED`); `DELETE /{id}` — форма визита и платежа (`_delete_family.py`: `?dry_run=true` → 204, без тела → 422 `expected_state_required`, коммит `{expected: {}}` → 204, повторный коммит — тихий успех). Ответ документа — названия товара и варианта, положительное количество, оба склада у перемещения, имя посетителя. `FK_MATRIX[StockDocument]` (свои строки — каскад вместе с документом), `_PREFIX_TO_SUBJECT` += `stock/documents`, `EXPECTED_PAGINATED_LISTS` +1. Право `PUT`/`DELETE`: администратор; мастер — только документ-списание своей записи (проверка владельца — Task 9). Документов-списания в Task 5 ещё нет — они появляются в Task 9, поэтому DoD Task 5 содержит только 403 мастера на поступления и перемещения (свои и чужие); позитивный кейс «мастер правит и удаляет списание своей записи» входит в DoD Task 9 и в Task 5 не проверяется — @backend-coder — `cd backend && uv run pytest tests/test_stock_documents.py tests/test_delete_matrix_guard.py tests/test_list_id_uniform_guards.py` (Tests спеки «Документы»: фикстура из 6 документов и каждый фильтр, PUT поступления 10 → 12 даёт +2, все ветки DELETE).
4. `packages/api-client/src/stock.ts`: `listStockDocuments(params, signal?)`, `getStockDocument`, `createReceipt`, `createTransfer`, `updateStockDocument`, `deleteStockDocument(id, {expected: {}})` (как `deleteVisit`); тест `stock.test.ts` — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Остаток», «Движения».
- `docs/domain-rules/service-layer.md` — правило 3 (декорированный метод поверх ядра без транзакции).
- Спека — «Данные и инварианты» (`stock_documents`, `stock_operations`, «Остаток вычисляется по строкам»), раздел «API и безопасность», пункты о документах и о повторе `POST`; Tests «Уникальность и знаки строк», «Документы», «Идемпотентность».

### DoD

`cd backend && uv run pytest tests/domain/test_stock.py tests/test_stock_documents.py` зелёный; E2E сценариев 2, 5 и 7 — Task 15.

## Task 6: Локации и архивирование с остатками

### Classification: large

### Dispatch:

1. Сценарии локаций — `backend/src/usecases/locations.py` (`@transactional`, канон `service-layer.md`, коридор 2): `create_location`, `update_location`, `patch_location`, `archive_location`. В `backend/src/services/location.py` методы `create`/`update`/`patch` получают ядра без транзакции, декорированные методы остаются тонкими над ними (правило 3 канона). Сценарии создания, замены и правки после записи локации проверяют её склад — нет строки в `warehouses` с `location_id` локации → создают; сценарий `archive_location` — правило шага 2. Маршруты `POST /api/v1/locations`, `PUT` и `PATCH /{id}`, `POST /{id}/archive` (`backend/src/api/v1/locations.py`) переходят на сценарии; «Восстановить» остаётся наследуемым `ArchiveService.restore` (`backend/src/services/generic.py`), строку склада не трогает. `POST /{id}/archive` получает необязательное тело `{move_stock_to?}` (`backend/src/schemas/location.py`: `LocationArchiveIn`, `LocationArchiveResponse` — поля локации и `moved_document_id`); `LocationResponse` остальных маршрутов не меняется — @backend-coder — `cd backend && uv run pytest tests/test_locations_stock.py tests/test_api_locations.py`.
2. Архивирование с остатками — общее ядро без транзакции в `WarehouseService` (`backend/src/services/warehouses.py`); его вызывают декорированный метод `POST /api/v1/warehouses/{id}/archive` (тело `{move_balances_to?}`, ответ `WarehouseArchiveResponse` — строка склада и `moved_document_id`) и сценарий `archive_location`. Проверки по порядку, срабатывает первая: склада или локации нет — 404; ручной запрос к складу локации — 422 `WAREHOUSE_LINKED`; уже архивный — 200 без изменений и без нового перемещения; получатель передан, но не существует, неактивен или совпадает с архивируемым — 422 `WAREHOUSE_UNAVAILABLE`; есть позиция с отрицательным остатком — 422 `WAREHOUSE_NEGATIVE_BALANCE` со списком позиций; есть остатки, получатель не передан — 422 `WAREHOUSE_NOT_EMPTY` у склада, `LOCATION_STOCK_NOT_EMPTY` у локации. Дальше одна транзакция `BEGIN IMMEDIATE`: чтение текущих остатков, один документ перемещения через ядро сервиса документов (Task 5) — строка на каждую позицию с положительным остатком, включая позиции архивного товара, количество равно остатку, дата — сейчас, комментарий вида «Остатки при архивировании склада Гараж» — с названием архивируемого склада, `created_by` — выполняющий архивирование администратор, `request_id` — новый UUID, — пересчёт остатков, затем ветка по архивируемому: ручной склад — меняется только его строка `warehouses` (`is_active`); локация — меняется только строка локации, строка её склада не трогается ни при архивации, ни при восстановлении (активность склада выводится из активности локации, `is_active` у него не читается). Аудит одной транзакцией: строка созданного документа, у ручного склада — `warehouses`, у локации — `locations` (строки аудита склада локации не появляется); после коммита метки `stock_documents`, `stock_balances`, `warehouses` (склад перестал быть активным фактически), при архивации локации дополнительно `locations`; `stock_balances` как метка регистрируется каскадной записью в `backend/src/events/entities.py` (`_CASCADE_ONLY_MODEL_ENTITY`). Сбой после создания документа (инъекция ошибки) оставляет склад активным, остатки и число документов неизменными. Пока склад в архиве, `PUT`/`DELETE` созданного перемещения — 422 `WAREHOUSE_ARCHIVED`, после восстановления оно правится как обычный документ — @backend-coder — `cd backend && uv run pytest tests/test_warehouses.py tests/test_locations_stock.py` (Tests спеки «Склады» — архивирование, и «Локации»: после архивации поступление на склад локации → 422 `WAREHOUSE_UNAVAILABLE`, остатки вне `GET /api/v1/stock/balances` — сверка дописывается в Task 10).
3. Удаление локации навсегда — `delete_location` (`backend/src/api/v1/locations.py`) и `FK_MATRIX[Location]` пополняются складом: у склада локации есть документы — блокирующий узел «Склад» (`allowed_actions: []`, число движений в подсказке); документов нет — авто-каскад: склад удаляется вместе с локацией командой сервиса складов (запись в `CASCADE_HANDLERS`) — @backend-coder — `cd backend && uv run pytest tests/test_locations_stock.py tests/test_delete_matrix_guard.py`.
4. `packages/api-client/src/endpoints.ts`: `archiveLocation(id, body?: {moveStockTo?})` возвращает `LocationArchiveResponse` (схема в `schemas.ts`); тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Склады» (архивный склад остатков не хранит, порядок проверок), «Локации».
- `docs/domain-rules/service-layer.md` — коридор 2, правила 2, 3, 5.
- `docs/domain-rules/locations.md` — «Archive & delete semantics», таблица зависимостей локации.
- Спека — «Данные и инварианты» («Архивирование с остатками», «Локации», «Удаление»), раздел «API и безопасность», пункты об архивации склада и локации; Tests «Склады», «Права и аудит» (строка аудита `locations`).

### DoD

`cd backend && uv run pytest tests/test_locations_stock.py tests/test_warehouses.py tests/test_api_locations.py tests/test_location_short_title.py tests/test_locations_guard.py tests/test_delete_matrix_guard.py` зелёный; E2E сценария 2 — Task 15.

## Task 7: Инвентаризация

### Classification: large

### Dispatch:

1. Вид `inventory` в `POST /api/v1/stock/documents` (`backend/src/services/stock_documents.py`, `backend/src/schemas/stock.py`): `warehouse_id`, `coverage` (`full | category | partial`), `category_id` (обязателен при `category` и запрещён при остальных охватах — иначе 422), `lines: [{variant_id, counted_qty — целое ≥ 0, expected_qty}]`. Сверка `expected_qty` с текущим остатком в той же транзакции: расхождение — 409 `STOCK_BALANCE_CHANGED` со списком строк и актуальными остатками, ничего не сохраняется. По строке создаётся движение: фактическое меньше остатка — `out` на разницу, больше — `in` на разницу, равно — `in` с нулём (отметка «пересчитано», `counted_qty = expected_qty`); в строках хранятся `counted_qty`, `expected_qty` и разница `qty`. Покрытие: `full` — строка на каждую позицию склада со строкой остатка, включая нулевые и минусовые, иначе 422 `INVENTORY_NOT_FULL`; склад без единой позиции — пустой документ; `category` — то же по позициям товаров категории на складе, строка с товаром вне категории — 422 `INVENTORY_CATEGORY_MISMATCH`, категория без позиций с учётом — 422; `partial` — любой непустой набор; позиции архивного товара с остатком доступны во всех трёх охватах. Инвентаризация входит в генератор теста-инварианта Task 5 (правка `counted_qty`) — @backend-coder — `cd backend && uv run pytest tests/test_stock_inventory.py` (Tests спеки «Инвентаризация»: частичная по M (10 при 12) → одна строка −2, S не тронут; по категории только M → 422 `INVENTORY_NOT_FULL`, обе позиции → строки 0 и −2; излишек 15 при 12 → +3; полная только по M → 422; `expected_qty` 15 при остатке 12 → 409; отрицательное `counted_qty` → 422; позиция архивного товара +1 → 0).
2. Правка `PUT /{id}` инвентаризации: охват и категория в теле не передаются и не меняются; сервер сверяет `expected_qty` и пересчитывает движения — разница считается от остатка без вклада строк этого документа, сохраняются присланный `expected_qty` и новое `counted_qty`; покрытие `full` и `category` проверяется заново по состоянию склада и составу категории на момент правки (позиция, появившаяся в категории после создания, обязательна — иначе 422 `INVENTORY_NOT_FULL`); частичная не может стать пустой — 422 `INVENTORY_EMPTY`; категория, удалённая после создания (`category_id` NULL), — покрытие не проверяется. Список и карточка несут `coverage`, `category_id`, `category_title`, у строк — `counted_qty` и `expected_qty`. Узел «Инвентаризации: N» удаления категории (Task 2, шаг 3) получает тест с настоящей инвентаризацией: после коммита у документа `category_id` NULL и правка проходит без проверки покрытия — @backend-coder — `cd backend && uv run pytest tests/test_stock_inventory.py tests/test_shop_categories.py` (правка 10 → 11 даёт строку −1 и остаток 11; правка с устаревшим `expected_qty` → 409, документ не изменён; удаление инвентаризации возвращает остаток 12).
3. `packages/api-client/src/stock.ts`: `createInventory`, поля инвентаризации в `getStockDocument`/`listStockDocuments` (`coverage`, `category_id`, `category_title`, `counted_qty`, `expected_qty`); тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Инвентаризация», «Остаток».
- Спека — «Данные и инварианты» («Инвентаризация»), «Концепт и границы» (абзац «Инвентаризация»), раздел «API и безопасность», пункты `POST`/`PUT` документов; Tests «Инвентаризация».

### DoD

`cd backend && uv run pytest tests/test_stock_inventory.py tests/test_shop_categories.py tests/test_stock_documents.py` зелёный; E2E сценария 6 — Task 15.

## Task 8: Товар в услуге и в записи

### Classification: large

### Dispatch:

1. Услуга — `stock_items: [{offer_id, per_visitor}]` в `ServiceCreate`/`ServiceUpdate`/`ServicePatch` (`backend/src/schemas/service.py`); `ServiceResponse.stock_items: [{offer_id, title, unit, category_title, archived, per_visitor, variants: [{id, title}]}`; замена списка по образцу `_replace_service_materials` (`backend/src/services/service.py`): создание и `PUT` — полная замена, `PATCH` без поля — сохранить, с полем — замена; новая связка требует товар типа `stock` не из архива, иначе 422 `STOCK_ITEM_UNAVAILABLE`; существующая связка с товаром, ушедшим в архив, сохраняется без проверки; каскад при удалении услуги — строка `service_stock_items` в `FK_MATRIX[Service]` и обработчик. Публичная проекция услуги (`ServicePublicResponse`) поле не несёт — @backend-coder — `cd backend && uv run pytest tests/test_stock_service_visit.py tests/test_delete_matrix_guard.py`.
2. Визит — `stock_items: [{offer_id, variant_id?}]` в `VisitCreate`/`VisitUpdate`/`VisitPatch` (`backend/src/schemas/visit.py`) и в `VisitItem` записи (`backend/src/schemas/record.py`), замена списка при каждом сохранении визита. Проверки: товар отмечен в услуге занятия «Для каждого посетителя», иначе 422 `VISIT_STOCK_ITEM_NOT_PER_VISITOR`; вариант принадлежит товару, иначе 422 `VARIANT_NOT_OF_ITEM`; архивный товар в новой строке — 422 `STOCK_ITEM_UNAVAILABLE`, существующая строка остаётся до сохранения записи; если услуга занятия перестала содержать товар или его галочку, сохранённые строки остаются в базе и в спросе, запрос с такой строкой даёт 422, сохранение без неё строку удаляет. `VisitResponse.stock_items: [{offer_id, title, unit, variant_id?, variant_title}]`; быстрая запись (`POST /api/v1/records/quick`) строк не создаёт; `/public/...` и `/my/...` (`backend/src/schemas/my.py`) поле не несут — закрепляется тестом. Зависимости удаления: `FK_MATRIX[Visit]` пополняется `visit_stock_items` (каскад) и `stock_operations.visit_id` (обнуление), `FK_MATRIX[Record]` — `stock_documents.record_id` (обнуление, движения остаются историей), с обработчиками и счётчиками — @backend-coder — `cd backend && uv run pytest tests/test_stock_service_visit.py tests/test_delete_matrix_guard.py` (Tests спеки «Визиты»).
3. `packages/api-client/src/schemas.ts`, `endpoints.ts`: `stock_items` в схемах услуги, визита и `VisitItem`; тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Товар в услуге и в записи», «Спрос и „К докупке“».
- `docs/domain-rules/service-layer.md` — правило 1 (связки без своего жизненного цикла обслуживает владелец).
- `docs/domain-rules/visits.md` — статусы визита, замена списка визитов в записи.
- Спека — «Данные и инварианты» (`service_stock_items`, `visit_stock_items`, «Спрос»), раздел «API и безопасность», пункты «Услуги», «Визиты»; Tests «Визиты».

### DoD

`cd backend && uv run pytest tests/test_stock_service_visit.py tests/test_delete_matrix_guard.py tests/test_api_services.py tests/test_schemas_service.py` зелёный; E2E сценариев 1 и 3 — Task 15.

## Task 9: Списание из записи

### Classification: standard

### Dispatch:

1. `POST /api/v1/records/{record_id}/stock-write-offs` в `backend/src/api/v1/records.py` (первый подмаршрут записи): право `records:write`, проверка владельца `_record_scoped_or_404` по образцу `backend/src/api/v1/payments.py` (чужая запись — 404), `verify_fetch_metadata`; тело `lines: [{variant_id, qty, visit_id?}]`, `warehouse_id?`, `occurred_at?`, `comment?`, `request_id` (обязателен). Документ вида `write_off` создаёт ядро сервиса документов (Task 5) с проверками: строка с `visit_id` — визит принадлежит этой записи и в статусе «Пришел», иначе 422 `VISIT_NOT_VISITED`; товар строки с посетителем отмечен в услуге занятия «Для каждого посетителя», иначе 422 `VISIT_STOCK_ITEM_NOT_PER_VISITOR`; строка «На занятие» — любой складской товар не из архива; склад не указан — склад локации записи; склад неактивен или отсутствует — 422 `WAREHOUSE_UNAVAILABLE`; `lines: []` — 422; повтор строки тому же посетителю с тем же вариантом — 422 `STOCK_LINE_DUPLICATE`, тому же посетителю с разными вариантами — разрешено; идемпотентность по (`created_by`, `request_id`); одно сохранение — один документ. Право мастера на `PUT`/`DELETE` документа-списания (Task 5) подключается: проверка владельца по записи документа; документ без записи — только администратору; повтор `POST` мастером, потерявшим право записи, — 403. Удаление записи обнуляет `record_id` документов списания — тест дописывается сюда; списание входит в генератор теста-инварианта Task 5 Общий тест `backend/tests/test_stock_permissions_audit.py`: мастер — 403 на поступление, перемещение, инвентаризацию, мутации складов, сводку, каталог и категории; остатки и список складов доступны; 404 на чужой документ и на документ без записи; клиент — 403 на всём; строки аудита у мутаций (у галочки категории — по строке на изменённый товар), `verify_fetch_metadata` на каждой мутации, SSE-метки после коммита — @backend-coder — `cd backend && uv run pytest tests/test_stock_write_offs.py tests/test_stock_documents.py tests/test_stock_permissions_audit.py` (Tests спеки «Списание из записи», «Права и аудит»).
2. `packages/api-client/src/stock.ts`: `createRecordWriteOff(recordId, body)`; тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Списание из записи», «Движения», «Доступ».
- `docs/domain-rules/visits.md` — статусы визита.
- Спека — «Данные и инварианты» («Списание», «Удаление»), раздел «API и безопасность», пункт `POST /api/v1/records/{record_id}/stock-write-offs`; Tests «Списание из записи», «Идемпотентность».

### DoD

`cd backend && uv run pytest tests/test_stock_write_offs.py tests/test_stock_documents.py` зелёный; E2E сценариев 4 и 5 — Task 15.

## Task 10: Остатки и сводка «К докупке»

### Classification: standard

### Dispatch:

1. `GET /api/v1/stock/balances` (`stock:read`) — читающая функция `list_stock_balances_view` в `backend/src/services/stock.py`, маршрутизатор `backend/src/api/v1/stock.py`; параметры одной моделью `Annotated[StockBalanceListParams, Query()]` (`warehouse_id?`, `location_id?`, повторяемый `offer_id?`). Строки `{warehouse_id, offer_id, title, unit, category_id, category_title, variant_id, variant_title, qty, min_stock, has_balance_row}`: склады только активные; товары не в архиве плюс архивные с ненулевым остатком; без строки остатка — 0 и `has_balance_row = false`; `location_id` сужает до склада локации. Новая константа `STOCK_LIST_MAX_ROWS = 2000` рядом с `BARE_LIST_MAX_ROWS` (`backend/src/services/generic.py`), свыше — `BareListLimitExceededError` → 422 стандартным конвертом — @backend-coder — `cd backend && uv run pytest tests/test_stock_balances_summary.py` (Tests спеки «Остатки»; сверка из Task 6: остатки склада архивной локации не выдаются).
2. `GET /api/v1/stock/summary` (только администратор, `stock:write`): `only_need?`; строки по варианту `{variant_id, offer_id, title, variant_title, unit, total_qty, requested_qty, min_stock, need_qty}`; `requested_qty` — число строк `visit_stock_items` с вариантом у визитов в статусе «не отмечен»; `total_qty` — сумма по активным складам; `need_qty = max(min_stock − total_qty, requested_qty − total_qty, 0)` (домен `backend/src/domain/stock.py`); порядок `title ASC, position ASC`; архивные товары вне сводки; предел 2000 → 422; мастер — 403 — @backend-coder — `cd backend && uv run pytest tests/test_stock_balances_summary.py` (Tests спеки «Сводка», «Спрос и „К докупке“»: `requested_qty` = 2 при двух неотмеченных визитах с вариантом M, 0 после отметки; `need_qty` 3/5 → 2, 8/10 → 2, 3 при минимуме 5 и спросе 10 → 7).
3. `packages/api-client/src/stock.ts`: `listStockBalances(params, signal?)`, `getStockSummary({onlyNeed?}, signal?)`; тесты пакета пополняются — @frontend-coder — `cd packages/api-client && pnpm test && pnpm type-check`.

### Required Docs

- `docs/domain-rules/stock.md` — «Остаток», «Спрос и „К докупке“», «Доступ».
- `docs/domain-rules/service-layer.md` — правило 8 (читающие композиты, одна модель запроса).
- Спека — «Концепт и границы» (абзац «Остатки и „К докупке“»), «Данные и инварианты» («Спрос», «К докупке»), раздел «API и безопасность», пункты о балансах и сводке; Tests «Остатки», «Сводка», «Спрос и „К докупке“».

### DoD

`cd backend && uv run pytest tests/test_stock_balances_summary.py` зелёный; E2E сценариев 3 и 8 — Task 15.

## Task 11: Разделы витрины и сайт `/shop`

### Classification: standard

### Dispatch:

1. `GET /api/v1/public/shop/sections` в `backend/src/api/v1/public.py` рядом с `/shop/offers` и `/shop/paintings`: ответ `{sections: ["paintings", "certificates"]}` — типы, у которых есть хотя бы один пригодный товар, порядок фиксированный, `no-store`, без авторизации; запись в `PUBLIC_ROUTES` (`backend/src/auth/public.py`), правило отбора описано в OpenAPI; складской товар с галочкой в разделы не попадает — @backend-coder — `cd backend && uv run pytest tests/test_shop_sections.py tests/test_auth_permissions.py` (Tests спеки «Витрина сайта»: снятие галочки у последней картины убирает `paintings`, возврат ставит обратно; точное равенство `PUBLIC_ROUTES`).
2. `packages/api-client/src/shop-catalog.ts`: `listPublicShopSections(signal?)` с `cache: 'no-store'`. Сайт — `frontend/web/app/shop/ShopCatalog.tsx` и `CertificateShop.tsx`: переключатель разделов «Картины» / «Сертификаты» строится по `listPublicShopSections` (сегодня — две жёсткие ссылки, `ShopCatalog.tsx:121–126`); раздел без товаров не показывается; разделов нет — «Товары скоро появятся» без переключателя; параметр `category` скрытого раздела ведёт на первый открытый; ошибка загрузки разделов — сообщение и кнопка повторной загрузки по образцу `CertificateShop.tsx:195–199`, разделы не выдумываются — @frontend-coder — `cd frontend/web && pnpm test` (vitest: страница `/shop` без открытых разделов, скрытый `category`, ошибка с повтором).
3. E2E сайта `frontend/web/e2e/shop-sections.spec.ts` (RED-GREEN-REFACTOR): вход администратора через `adminContext()` (`frontend/web/e2e/fixtures/admin-activity.ts`); у всех опубликованных картин галочка снимается через `PATCH /api/v1/shop/offers/{id}` с `expected_revision`, исходное состояние запоминается; на `/shop` раздела «Картины» нет; в конце теста исходные галочки возвращаются — @tester — `cd frontend/web && pnpm exec playwright test e2e/shop-sections.spec.ts`.

### Required Docs

- `docs/domain-rules/shop.md` — «Разделы сайта», условия пригодности товара.
- `docs/domain-rules/service-layer.md` — правило 8 (форма параметров GET).
- Спека — «Концепт и границы» (абзац «Витрина сайта»), раздел «API и безопасность», пункт о публичных маршрутах и пункт «Сайт», «Сбои и восстановление» (последний пункт); Tests «Витрина сайта», «E2E».

### DoD

`cd backend && uv run pytest tests/test_shop_sections.py tests/test_auth_permissions.py` и E2E сайта зелёные; сценарий 9 (скрытый раздел на сайте) закрыт E2E, E2E админки — Task 15.

## Task 12: Админка — меню «Склад», «Товары», «Категории», «Витрина», «Сертификаты»

### Classification: large

### Dispatch:

1. Меню — `frontend/admin/app/components/layout/Menubar.tsx`: экспортируемый перечень `STOCK_ITEMS` («Остатки» → `/stock/balances`, «Движения» → `/stock/documents`, «Инвентаризация» → `/stock/inventories`, «Склады» → `/stock/warehouses`, «Товары» → `/stock/items`) и сворачиваемый раздел «Склад» по образцу раздела «Финансы»; в компьютерном меню раздел рендерится непосредственно перед `NOTIFICATIONS_ITEM`; `frontend/admin/app/components/layout/MobileHeader.tsx` рисует ту же группу перед «Уведомлениями» из `STOCK_ITEMS` (как группу «Финансы»), пункты входят в `getSectionTitle`; раздел виден только администратору (`getMenuItems(isAdmin)`); `MASTER_ALLOWED_PATHS` не меняется — мастер не проходит `frontend/admin/app/(main)/AuthGate.tsx`. Тесты: `frontend/admin/__tests__/Menubar.test.tsx` (раздел, порядок, отсутствие у мастера) и `frontend/admin/e2e/master-role-menu.spec.ts`. Снимки визуальных проверок с боковым меню (`e2e/visual-regression.spec.ts-snapshots/`, `e2e/week-view.spec.ts-snapshots/`) пересобрать через workflow `update-snapshots.yml` до CI — иначе визуальный шаг упадёт на изменившемся меню — @frontend-coder — `cd frontend/admin && pnpm test -- Menubar`.
2. Страница «Товары» `/stock/items` — `frontend/admin/app/(main)/stock/items/` (`page.tsx`, `components/`) и `frontend/admin/hooks/useStockMutations.ts` по раскладке страницы локаций (`page.tsx` + `components/` + `hooks/`): список `listAdminShopOffers({kind: 'stock'})` на `DataTable` (`frontend/admin/app/components/shared/DataTable.tsx`), строки группируются по категориям — группы сворачиваются, товары без категории стоят в группе «Без категории»; кнопки «Создать товар» и «Категории»; пустое состояние «Пока нет товаров — создать товар»; форма товара: название, «Цена закупки» (необязательна), «Единица», редактор вариантов (название, «Мин. остаток», порядок строк), «Категория» (выбор из `listAllAdminShopCategories`, «Без категории»), галочка «Показывать на витрине» с подписью «На сайте не показывается», действия «В архив»/«Восстановить»; сохранение с `expected_revision`, при 409 `shop_offer_stale` форма хранит ввод и перечитывает состояние (как `frontend/admin/app/(main)/shop/page.tsx`); 422 `VARIANT_IN_USE` показывает названия занятых вариантов — @frontend-coder — vitest страницы: список с группами и «Без категории», форма с вариантами, подпись у галочки, пустое состояние.
3. Справочник «Категории товаров» `/shop/categories` — `frontend/admin/app/(main)/shop/categories/` и `frontend/admin/hooks/useShopCategoryMutations.ts`: таблица на `DataTable` — «Категория», «Показывать на витрине» (галочка трёх состояний по `published_count` и `offers_count`: все, часть N из M, никого), «Товаров»; создание и переименование (409 `CATEGORY_TITLE_CONFLICT` — сообщение), галочка категории — окно подтверждения с числом товаров категории, после ответа список обновляется, пропущенные картины показываются с причиной; удаление — сухой прогон, при 409 `DeleteDialog` (`frontend/admin/app/components/DeleteDialog.tsx`) с узлами «Товары: N останутся без категории» и «Инвентаризации: N», коммит `{resolutions: {}, expected}`; пустой список — подсказка с действием «Создать категорию»; кнопка «Категории» со страниц «Витрина» и «Товары» ведёт сюда — @frontend-coder — vitest: строка категории с галочкой в трёх состояниях, окно подтверждения галочки, окно удаления.
4. «Витрина» `/shop` и «Сертификаты» `/certificates` — `frontend/admin/app/(main)/shop/page.tsx`: список переводится на `DataTable` с колонками «Товар», «Тип», «Цена», «Категория», «На витрине»; в форме сертификата и картины поле «Категория»; кнопка публикации «Опубликовать/Скрыть» заменяется галочкой «Показывать на витрине» в форме, сохраняемой кнопкой «Сохранить»; блок «Продажа картины» (сотрудник-автор, отметка проданной, возврат в наличие — #944) сохраняется без изменений; кнопка «Категории». `frontend/admin/app/(main)/certificates/page.tsx`: у галочки номинала подпись «Показывать на витрине». `frontend/admin/app/lib/api/parseApiError.ts` — русские сообщения новых кодов. `frontend/admin/e2e/shop-catalog.spec.ts` обновляется под галочку — @frontend-coder — `cd frontend/admin && pnpm test -- shop certificates` и `pnpm exec playwright test e2e/shop-catalog.spec.ts`.
5. Подсказки визуальных проверок спеки для страниц этой задачи: `node scripts/visual-compliance-parser.js docs/specs/2027-01-01-stock-by-location-914-design.md /tmp/vc-checks-914.json` — все machine-подсказки (`a[href="/stock/items"]`, тексты «Остатки», «Товары», «Создать товар», «Категории товаров», «Показывать на витрине», «останутся без категории», «Цена закупки», «Единица», «Категория») находятся на статически открываемых страницах по их `url`; полная визуальная проверка — Task 15 — @tester — `cd frontend/admin && pnpm test` зелёный и `node scripts/visual-compliance-check.sh "$STAND_URL" docs/specs/2027-01-01-stock-by-location-914-design.md /tmp/vc-out-914 mobile` без exit 3.

### Required Docs

- `docs/domain-rules/stock.md` — «Товары и категории», «Пустые состояния» спеки.
- `docs/domain-rules/shop.md` — типы товаров, галочка витрины, список каталога.
- `docs/design-system.md` — цвета статусов (минус, приглушённый ноль), таблицы и формы.
- Спека — «Концепт и границы» (абзацы «Где редактируется», «Витрина сайта», «Меню и страницы», «Пустые состояния»), «Visual Compliance Checks», Tests «Frontend (vitest)».

### DoD

`cd frontend/admin && pnpm test` зелёный; `pnpm exec playwright test e2e/shop-catalog.spec.ts e2e/master-role-menu.spec.ts` зелёный; E2E сценариев 1, 5, 8 и 9 — Task 15.

## Task 13: Админка — «Остатки», «Движения», «Инвентаризация», «Склады»

### Classification: large

### Dispatch:

1. Страница «Остатки» `/stock/balances` — `frontend/admin/app/(main)/stock/balances/` (`page.tsx`, `components/`): таблица «товар × вариант» на `DataTable` — колонки «Товар», «Вариант», по колонке на каждый активный склад, «Итого», «Запрошено» (из `getStockSummary`, соединение по `variant_id`), «Мин.»; переключатель «К докупке» (`only_need: true`) оставляет варианты с нехваткой и показывает колонку «Докупить»; минус подсвечен красным, ноль приглушён; пустые состояния: нет складских товаров — «Нет товаров», нет активных складов — «Нет активных складов», пустой «К докупке» — «Докупать нечего», поиск без совпадений — «Ничего не найдено» — @frontend-coder — vitest: таблица с минусом, нулём и колонкой «Запрошено», переключатель «К докупке», пустые состояния.
2. Страница «Движения» `/stock/documents` — `frontend/admin/app/(main)/stock/documents/` и `frontend/admin/hooks/useStockDocumentsMutations.ts`: список (`listStockDocuments`) всех видов документов с фильтрами периода, склада, типа и товара и колонками «Дата», «Тип», «Склад» (у перемещения — «Откуда» и «Куда»), строк, «Комментарий»; у инвентаризации в строке виден её охват — «Весь склад», «По категории» с названием категории или «Выбранные позиции»; кнопки «Поступление» и «Перемещение»; формы: склад (и получатель), строки «товар → вариант (остаток склада рядом) → количество»; `request_id` — новый UUID на отправку формы (повтор той же отправки шлёт тот же `request_id`); карточка документа — правка даты, комментария и строк (`updateStockDocument`), удаление: строка исчезает, кольцо 5 секунд (`UNDO_WINDOW_MS`, `frontend/admin/lib/constants.ts`), коммит `deleteStockDocument(id)`, ошибки коммита — через `frontend/admin/lib/staleAwareOnError.ts` (тост «Не удалось удалить. Изменение отменено»); 422 `WAREHOUSE_ARCHIVED` — сообщение с предложением восстановить склад; пустое состояние «Пока нет движений — Поступление или Перемещение» — @frontend-coder — vitest: список, форма поступления, правка строк, удаление с кольцом.
3. Страница «Инвентаризация» `/stock/inventories` — `frontend/admin/app/(main)/stock/inventories/`: список документов вида `inventory` с охватом, кнопка «Новая инвентаризация»; форма: склад, переключатель охвата «Весь склад», «По категории», «Выбранные позиции»; при охвате «По категории» список категорий строится по `category_id` позиций с учётом (`listStockBalances({warehouse_id})`, `has_balance_row = true`), позиции подставляются списком с учётным остатком; при «Весь склад» — все позиции с учётом; по строке показывается учётный остаток (`expected_qty`) и вводится фактический (`counted_qty`); 409 `STOCK_BALANCE_CHANGED` — строки с изменившимся остатком подсвечены, рядом актуальный остаток, ничего не сохранено; правка сохранённой инвентаризации — та же форма без охвата и категории; пустое состояние «Пока нет инвентаризаций — новая инвентаризация» — @frontend-coder — vitest: три охвата (по категории — позиции списком), обработка 409.
4. Страница «Склады» `/stock/warehouses` — `frontend/admin/app/(main)/stock/warehouses/` и `frontend/admin/hooks/useWarehousesMutations.ts`: список (название, локация, позиций в остатке, статус), фильтр по статусу, кнопка «Создать склад»; у активного ручного склада действия «Переименовать», «В архив», «Удалить», у архивного — «Переименовать», «Восстановить», «Удалить», у склада локации действий нет; окно «В архив» с остатками: позиции с количеством (минус с пометкой), выбор «Куда переместить остатки» (активные склады кроме текущего), подтверждение недоступно, пока склад не выбран; отрицательный остаток — подтверждение недоступно с пояснением; другого активного склада нет — предложение создать склад или списать остатки; 422 сервера показывается в том же окне; «Восстановить» при 409 `WAREHOUSE_TITLE_CONFLICT` — окно переименования и повтор; удаление — сухой прогон, кольцо, коммит, при 409 `DeleteDialog` с узлом «Движения» и подсказкой сервера (для активного склада — действие «В архив»); пустое состояние «Пока нет складов — создать склад» — @frontend-coder — vitest: окно «В архив» (остатки, минус, нет другого склада), окно удаления для активного и архивного склада, строка склада локации без действий, пустое состояние.
5. Подсказки визуальных проверок спеки для страниц этой задачи (парсер, как в Task 12, шаг 5): тексты «К докупке», «Поступление», «Новая инвентаризация», «Создать склад» на статически открываемых страницах; пункты про окна «В архив» и удаления склада — ручные строки рядом с machine-подсказкой страницы «Склады» (окна открываются действием, их машинная проверка — E2E Task 15) — @tester — `cd frontend/admin && pnpm test` зелёный и `node scripts/visual-compliance-parser.js docs/specs/2027-01-01-stock-by-location-914-design.md /tmp/vc-checks-914.json` без замечаний.

### Required Docs

- `docs/domain-rules/stock.md` — «Склады», «Движения», «Инвентаризация», «Спрос и „К докупке“».
- `docs/domain-rules/deletion.md` — контракт D4: кольцо, возврат строки, тосты.
- `docs/design-system.md` — цвета статусов, таблицы, формы, окна.
- Спека — «Концепт и границы» (абзацы «Склад», «Движения», «Инвентаризация», «Остатки и „К докупке“», «Меню и страницы», «Пустые состояния»), «Visual Compliance Checks», Tests «Frontend (vitest)».

### DoD

`cd frontend/admin && pnpm test` зелёный; E2E сценариев 2, 5, 6, 7 и 8 — Task 15.

## Task 14: Админка — услуга, запись, списание из записи, локации

### Classification: large

### Dispatch:

1. Форма услуги — `frontend/admin/app/(main)/services/components/ServiceModal.tsx`: раздел «Товары» рядом с текстом «Материалы» по образцу списка материалов (список с галочками и подполями, `data-testid="material-checkbox-{id}"`): перечень складских товаров не из архива (`listAdminShopOffers({kind: 'stock'})`), сгруппированный по категориям; у каждого товара галочка связи и, при связи, галочка «Для каждого посетителя» (`data-testid="stock-item-checkbox-{id}"`, `data-testid="stock-item-per-visitor-{id}"`); связка с архивным товаром показана приглушённой с подписью «В архиве» и снимается; `stock_items` уходит в создание и `PUT` полностью, в `PATCH` — только когда поле менялось; `frontend/admin/app/(main)/services/components/serviceFields.tsx` — поле `stock_items` рядом с полем «Материалы» — @frontend-coder — `cd frontend/admin && pnpm test -- ServiceModal`.
2. Выбор товара в записи — `frontend/admin/app/components/shared/record/blocks/RecordVisitsTable.tsx` и `frontend/admin/app/components/shared/record/InlineEditRow.tsx`: у посетителя поле «Товар» — по одному выбору на каждый товар услуги с галочкой «Для каждого посетителя»; рядом с вариантами наличие («M — 8 шт», «L — нет в наличии», «−2 шт») из `listStockBalances({location_id})` — склад локации занятия; пустой выбор у товара с вариантами подсвечен; ошибка запроса остатков — пометка «Остатки недоступны», сохранение записи не блокируется; сохранённые строки с товаром, которого больше нет в услуге или с которого снята галочка, показаны снятыми и при сохранении не отправляются; быстрая запись без имён не меняется — @frontend-coder — vitest: выбор с числом наличия, подсветка пустого выбора, «Остатки недоступны».
3. Блок «Товары» и списание — `frontend/admin/app/(main)/records/components/RecordDetailsBody.tsx`: новая карточка «Товары» рядом с «Оплата» — списания записи (кто, что, сколько), правка строк и удаление документа (Task 13), кнопка «Списать товары»; в строке посетителя со статусом «Пришел» (`RecordVisitsTable.tsx`) — действие «Списать товар», открывающее ту же форму; форма `RecordStockWriteOffForm.tsx` (`frontend/admin/app/components/shared/record/blocks/`): склад — по умолчанию локации записи, иначе любой активный (`listWarehouses`), остатки рядом с вариантами; склад локации неактивен — поле пустое и обязательное; активных складов нет — подпись «Нет активных складов», сохранение недоступно; раздел «По посетителям» — строка на каждого пришедшего с запрошенным вариантом по умолчанию, раздел «На занятие» — свободные строки; одно сохранение — один `createRecordWriteOff` с одним `request_id`; на странице «Записи» (`frontend/admin/app/(main)/records/components/RecordsTable.tsx`) блок только для чтения — @frontend-coder — vitest: блок «Товары» только для чтения, форма с разделами и складом локации по умолчанию, «Нет активных складов».
4. Локации — `frontend/admin/app/(main)/locations/components/LocationsTable.tsx` и новое окно `ArchiveLocationDialog.tsx` (тот же вид, что окно склада из Task 13): остатки склада локации читаются `listStockBalances({location_id})`; без ненулевых остатков — подтверждение в один шаг (как сегодня, `handleArchiveToggle`); с остатками — позиции, выбор «Куда переместить остатки», те же ограничения (минус блокирует подтверждение, другого активного склада нет — предложение создать склад или списать остатки); 422 `LOCATION_STOCK_NOT_EMPTY`, `WAREHOUSE_UNAVAILABLE`, `WAREHOUSE_NEGATIVE_BALANCE` показываются в окне; `archiveLocation(id, {moveStockTo})` → `LocationArchiveResponse`; `frontend/admin/hooks/useLocationsMutations.ts` — @frontend-coder — vitest: окно без остатков и с остатками, тексты ошибок сервера в окне.
5. Подсказки визуальных проверок спеки для этой задачи (парсер, как в Task 12, шаг 5): пункты про форму услуги, запись, панель записи и окно локации — про поверхности, открываемые действием: их machine-подсказки либо открываются по URL (параметр открытия формы), либо подтверждаются шагами E2E Task 15 как ручные строки рядом с machine-подсказкой страницы-хозяина; расхождение со спекой (подсказка недостижима и не ручная) — остановка и возврат в дизайн — @tester — `cd frontend/admin && pnpm test` зелёный и `node scripts/visual-compliance-parser.js docs/specs/2027-01-01-stock-by-location-914-design.md /tmp/vc-checks-914.json` без замечаний.

### Required Docs

- `docs/domain-rules/stock.md` — «Товар в услуге и в записи», «Списание из записи», «Локации».
- `docs/domain-rules/locations.md` — «Archive & delete semantics» со складом.
- `docs/domain-rules/visits.md` — статусы визита.
- `docs/design-system.md` — формы, статусы, окна.
- Спека — «Концепт и границы» (абзацы «Выбор для каждого посетителя», «Запись», «Списание с записи», «Склад» — архивирование локации), «Visual Compliance Checks», Tests «Frontend (vitest)».

### DoD

`cd frontend/admin && pnpm test` зелёный; E2E сценариев 1–5 — Task 15.

## Task 15: Сквозная проверка

### Classification: large

### Dispatch:

1. E2E сценариев 1–3 — `frontend/admin/e2e/stock-item-variants-and-service-flag.spec.ts`, `stock-warehouses-and-receipt.spec.ts`, `stock-booking-requested-variant.spec.ts` (RED-GREEN-REFACTOR, через реальный API и интерфейс, вход администратора из `globalSetup`): фабрики `frontend/admin/e2e/fixtures/factories.ts` пополняются `createTestShopCategory`, `createTestStockItem`, `createTestWarehouse`, `createTestStockDocument` (поступление) и зачисткой тестовых строк в `cleanup`; шаги — по тексту User Scenarios 1–3 спеки (товар без цены с вариантами S/M/L и минимумами, галочка в услуге, товар не появляется на сайте; склад с именем у каждой локации без ручных действий, поступление S 10 / M 15 / L 8, перемещение 5 шт. M в «Гараж», архивация «Гаража» возвращает остаток на склад студии одним перемещением, архивация арт-поинта со страницы локаций, удаление склада «Тест» без движений, окно удаления «Гаража» показывает, что мешает; выбор M с подписью «M — 15 шт», подсветка пустого выбора, «Запрошено 1» у M в «Итого») — @tester — `cd frontend/admin && pnpm exec playwright test e2e/stock-item-variants-and-service-flag.spec.ts e2e/stock-warehouses-and-receipt.spec.ts e2e/stock-booking-requested-variant.spec.ts`.
2. E2E сценариев 4–6 — `stock-write-off-from-record.spec.ts` (отметка «Пришел», действие «Списать товар», списание L вместо запрошенного M, остаток L −1, M без изменений, блок «Товары» показывает, кто и что получил), `stock-master-own-record-only.spec.ts` (сессия мастера — `frontend/admin/e2e/fixtures/master-session.ts`: списание в своей записи работает, чужая запись — 404, страницы `/stock/*` и `/shop/categories` — экран «Нет доступа», поступление и сводка через API — 403, остатки и список складов через API — 200), `stock-inventory-full-category-partial.spec.ts` (инвентаризация по категории подставляет все размеры, частичная по одной позиции, полная по складу, недостача — списание, излишек — приход, совпавшая строка — «пересчитано», изменение остатка во время пересчёта — 409 без сохранения, правка количества пересчитывает остаток) — @tester — `cd frontend/admin && pnpm exec playwright test e2e/stock-write-off-from-record.spec.ts e2e/stock-master-own-record-only.spec.ts e2e/stock-inventory-full-category-partial.spec.ts`.
3. E2E сценариев 7–9 — `stock-transfer-edit-delete-recompute.spec.ts` (перемещение 5 шт. M в «Гараж», списание сверх остатка — минус в «Остатках», правка и удаление документа пересчитывают остатки, поступление, датированное раньше инвентаризации, считается как любое другое), `stock-reorder-list-and-menu.spec.ts` («К докупке» с количеством к докупке, раздел «Склад» из 5 пунктов в компьютерном меню; мобильная панель — `frontend/admin/e2e/mobile/stock-menu.spec.ts`, проект `mobile`), `stock-category-showcase-and-delete.spec.ts` (галочка у категории «Картины» публикует картины с фото и студией, две без фото пропущены с причиной; снятие галочки в карточке убирает картину с сайта `/shop`; снятие галочки категории убирает раздел с сайта, установка возвращает; удаление непустой категории «Заготовки для росписи» оставляет товары в группе «Без категории») — @tester — `cd frontend/admin && pnpm exec playwright test e2e/stock-transfer-edit-delete-recompute.spec.ts e2e/stock-reorder-list-and-menu.spec.ts e2e/stock-category-showcase-and-delete.spec.ts e2e/mobile/stock-menu.spec.ts`.
4. Визуальные проверки — `bash scripts/visual-compliance-check.sh "$STAND_URL" docs/specs/2027-01-01-stock-by-location-914-design.md /tmp/vc-out-914 mobile` (`STAND_URL` — адрес стенда админки в окружении запуска; раннер запускается по канону секции спеки: exit 0, все machine-подсказки подтверждены); ручные пункты (окна «В архив» и удаления, формы в окнах) подтверждаются шагами E2E строк 1–3 — @tester — exit 0, в `/tmp/vc-out-914` нет проваленных пунктов.
5. Полный набор проверок PR — @tester — `cd backend && uv run pytest`; `pnpm test` в `packages/api-client`, `frontend/admin`, `frontend/web`; `pnpm exec playwright test` в `frontend/admin` (оба проекта) и `frontend/web`; снимки визуальных проверок с меню пересобраны заранее (Task 12); все наборы зелёные.

### Required Docs

- Спека — «User Scenarios» (шаги всех 9 сценариев), «Visual Compliance Checks», Tests «E2E».
- `docs/tests_workflow.md` — команды прогонов и блокировка тестовой базы.
- `docs/domain-rules/stock.md` — ожидаемые числа и сообщения в сценариях.

### DoD

Все 9 E2E-сценариев админки, E2E сайта (Task 11), визуальная проверка спеки и полный набор проверок PR зелёные.
