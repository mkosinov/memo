# План: кассы, комиссии и поступления по услугам (#850)

## Goal

Реализовать спеку `docs/specs/2026-12-21-cashboxes-850-design.md`: справочник касс с правилом комиссии, неизменяемый журнал операций в копейках, перевод оплат с enum `method` на кассы (колонка `payments.method` удаляется из БД, в API v1 остаётся совместимым адаптером), автоматические проводки при всех мутациях платежей (включая каскадные удаления записей/занятий), ручные операции (начальный остаток, снятие, сверка), страницы админки и метка кассы в кабинете. Доменные правила: `docs/domain-rules/cashboxes.md`.

## Architecture

Снизу вверх:

- **БД**: новые таблицы `cashboxes` (soft-delete, уникальное имя среди активных) и `cashbox_operations` (неизменяемые строки; DB-триггеры запрещают UPDATE/DELETE — в репо прецедента триггеров нет, ставятся миграцией); `payments.cashbox_id` (FK, nullable для наследия), колонка `payments.method` удаляется. Миграция от головы `b7e8a2c4d6f8`: три встроенные кассы с фиксированными UUID, backfill оплат и исходных проводок, предварительная проверка цепочки до услуги, идемпотентные повторы (`ON CONFLICT DO NOTHING`, guard `WHERE cashbox_id IS NULL`).
- **Домен/сервис**: posting-движок `backend/src/services/cashbox_posting.py` — чистые целочисленные функции комиссии (`ROUND_HALF_UP` до копейки, без float), построители строк `receipt/commission/reversal_*`, счётчик `posting_revision` из истории; вертикаль касс repository/service/router по канону «таблица → endpoint/service/repo».
- **API**: `/api/v1/cashboxes` (админ), `/active` (админ+мастер), `/{id}/operations` GET/POST (админ); оплаты принимают `cashbox_id`, `method` — адаптер из `legacy_code`; глобальный обработчик занятой SQLite → 503 `DB_BUSY`; баланс = `SUM(amount_kopecks)`.
- **Фронт**: `@memo/api-client` — схемы и эндпоинты касс + расширение платёжных схем; админка — справочник «Кассы», история кассы, ручные операции, форма оплаты с выбором кассы и метками наследия; web-кабинет — название кассы в «Мои платежи».
- **Аудит**: новые entity `cashboxes`/`cashbox_operations`; человеческие подписи платежей переводятся с `method` на кассу (`src/events/audit.py`, `src/domain/deletion.py`).

## Tech Stack

Backend: FastAPI, Pydantic, SQLAlchemy async, alembic (только raw SQL, без импорта моделей приложения), SQLite/WAL, pytest. Frontend: TypeScript, zod (`@memo/api-client`), Next.js/React, TanStack Query, Vitest, Playwright. Новых зависимостей нет.

## Соответствие сценариев спеки и проверок

| Сценарий (User Scenarios спеки) | Задачи | E2E-спек (Task 11) |
|---|---|---|
| US-1 справочник и история касс | 1, 2, 3, 7, 8 | `cashboxes-directory-list` |
| US-2 создание, архивирование, восстановление | 2, 7 | `cashboxes-create-and-archive` |
| US-3 оплата с выбором кассы | 4, 9 | `record-payment-cashbox` |
| US-4 исправление и удаление платежа | 4, 5 | `cashbox-payment-correction` |
| US-5 ручные операции, 403 мастера | 3, 8 | `cashbox-manual-operations` |
| US-6 метка кассы в кабинете | 6, 10 | `cabinet-cashbox-label` |
| US-7 пустой список активных касс | 2, 4, 9 | `cashboxes-empty-active-list` |

Браузерные E2E пишутся в Task 11 (RED-GREEN-REFACTOR); до этого каждый сценарий закрывается pytest/vitest-проверками своей задачи (матрица Tests спеки распределена по задачам ниже).

## Task 1: Модели, миграция с backfill, сиды и e2e-канон

### Classification: standard

### Dispatch:

1. Модели `backend/src/models/cashbox.py` (`Cashbox(AbstractModelSoftDelete)`: `name`, `legacy_code` nullable unique, `commission_kind` (`percent|fixed`), `commission_basis_points` 0…10000, `commission_fixed_kopecks`, база `backend/src/models/abstract.py:32-38`) и `backend/src/models/cashbox_operation.py` (`CashboxOperation(AbstractModel)`: `cashbox_id`, `amount_kopecks`, `operation_type` (`payment|commission|reversal|withdrawal|adjustment`), `slot` (`receipt|commission|reversal_receipt|reversal_commission|manual`; у ручных строк `posting_revision` NULL — NULL в уникальном индексе SQLite различимы, поэтому индекс их не ограничивает, а `slot='manual'` — общая конвенция колонки), `payment_source_id` (строка-UUID, без FK), `posting_revision`, снимки `service_id`/`service_name`/`cashbox_name`, `reason`, `actor_id` (без FK), `payment_at`, `posted_at`) + экспорт в `models/__init__.py`; `backend/src/models/payment.py`: колонка `method` удаляется, добавляется `cashbox_id` (FK `cashboxes.id`, nullable); enum `PaymentMethod` в `backend/src/models/enums.py:31-34` остаётся для адаптера API — @backend-coder — pytest: модели создаются таблицы на свежей БД (`tests/conftest.py:79-106` поднимает `alembic upgrade head`).
2. Миграция `backend/alembic/versions/` (rev после `b7e8a2c4d6f8`, только `op` + `sa.text`, без импортов `src.*`): CREATE TABLE обеих таблиц; частичный уникальный индекс активного имени `CREATE UNIQUE INDEX ux_cashboxes_active_lower_name ON cashboxes (lower(trim(name))) WHERE is_active = 1` (образец `ux_specialties_lower_title`, `backend/src/models/specialty.py:65`); уникальный индекс проводок `uq_cashbox_operations_posting (payment_source_id, posting_revision, slot)` (образец частичного индекса `b7e8a2c4d6f8:136-142`); триггеры `cashbox_operations_no_update`/`cashbox_operations_no_delete` (`BEFORE UPDATE/DELETE → SELECT RAISE(ABORT, 'cashbox_operations immutable')`); INSERT трёх встроенных касс с фиксированными UUID из таблицы «Миграция и совместимость» спеки (cash `b86e9bfe-1e0b-580b-a7d4-286a2e47f625`, card `fee1289b-d6b8-5e88-8761-68a098e0d315`, transfer `e061c273-a91e-50ad-8145-d6a7724ad3b1`, `commission_basis_points=0`) c `ON CONFLICT DO NOTHING` (идиома `b7e8a2c4d6f8:60-65`); предварительная проверка цепочки платеж→запись→занятие→услуга для всех `method IS NOT NULL` — при нарушении исключение с числом проблемных строк, транзакция миграции прерывается целиком; backfill: `UPDATE payments SET cashbox_id = (SELECT id FROM cashboxes WHERE legacy_code = payments.method) WHERE method IS NOT NULL AND cashbox_id IS NULL` + INSERT исходных проводок `receipt` (сумма `amount*100` коп., `posting_revision=1`, снимки услуги из текущей связки, `actor_id=NULL`, `payment_at`/`posted_at` = дата исторического платежа `payments.created_at`) c guard-ами повторного запуска (`WHERE NOT EXISTS`, `ON CONFLICT DO NOTHING`); в конце `ALTER TABLE payments DROP COLUMN method`; downgrade восстанавливает колонку и удаляет триггеры/индексы/таблицы — @backend-coder — pytest из пункта 3.
3. Тест миграции `backend/tests/test_migration_cashboxes.py`: программный alembic по образцу `tests/conftest.py:79-106` (`Config` + `set_main_option("sqlalchemy.url", <tmp sqlite>)` + `command.upgrade(cfg, "b7e8a2c4d6f8")`), raw-INSERT 4 оплат 100/200/300/400 ₽ с `cash/card/transfer/null` (+ цепочка до услуг, одна с нарушенной), `command.upgrade(cfg, "head")`: UUID/названия/`legacy_code`/`basis_points=0` встроенных, остатки 10000/20000/30000 коп., четвёртая без кассы, снимки услуг, `posted_at` = дате платежа, автор «Система (миграция)» (`actor_id=NULL`); повторный прогон backfill-SQL не создаёт вторых строк; нарушение цепочки прерывает миграцию без частичного переноса — @tester — pytest `test_migration_cashboxes.py` зелёный.
4. Сиды и e2e-канон: `backend/src/seed/seed.py:895-915` (`_PAYMENT_RAW`/`_seed_payments`) — вместо `method=` вставка `cashbox_id` по трём фиксированным UUID; регенерация канона e2e: `bash backend/scripts/recreate_dev_db.sh && uv run python scripts/gen_seed_canon.py` (канон-SQL читается `frontend/admin/e2e/fixtures/seed-reset.ts:111`); фабрики `frontend/admin/e2e/fixtures/factories.ts` (`createTestRecordWithPayment:139`, `createTestPayment:475`) переводятся с `method` на `cashbox_id` — @backend-coder — recreate_dev_db.sh и gen_seed_canon.py проходят; сидовая БД содержит платежи с `cashbox_id` и без него (наследие).

### Required Docs

`docs/domain-rules/cashboxes.md`, `docs/domain-rules/payments.md` (контракт method→cashbox), `docs/domain-rules/deletion.md` (метки платежей в дереве удаления), спека «Данные и инварианты», «Миграция и совместимость».

### DoD

`cd backend && uv run pytest tests/test_migration_cashboxes.py` зелёный; полный pytest — Task 11; `recreate_dev_db.sh` + `gen_seed_canon.py` проходят, фабрики e2e создают платежи с `cashbox_id`.

## Task 2: Справочник касс — сервис и API

### Classification: standard

### Dispatch:

1. Вертикаль касс: `backend/src/repositories/cashbox.py`, `backend/src/services/cashbox.py`, `backend/src/schemas/cashbox.py`, `backend/src/api/v1/cashboxes.py` (+ регистрация в `backend/src/main.py:295`-блоке). Маршруты: `GET /api/v1/cashboxes` (только админ; `PaginationParams` `backend/src/schemas/pagination.py:31-57` — `per_page>100` даёт 422 автоматически через `MAX_LIST_IDS=100`; `ArchiveStatusParams` `backend/src/schemas/common.py:44-55`; порядок `name ASC, id ASC`; в строке: название, правило комиссии, статус, `balance_kopecks = SUM(operations)`, число операций), `GET /api/v1/cashboxes/active` (админ+мастер, только `id/name` активных, тот же порядок), `POST`, `PATCH /{id}` (только `name`, `commission_kind` и одно соответствующее поле ставки; явный null/оба поля/неверная ставка → 422), `POST /{id}/archive`, `POST /{id}/restore` (образец пары `backend/src/api/v1/services.py:416-461` + `backend/src/services/generic.py:489-556`: повторное архивирование/восстановление — 200 без изменений, неизвестный ID — 404 `CASHBOX_NOT_FOUND`) — @backend-coder — pytest: пагинация/фильтр/сортировка, 403 мастера и клиента на список/мутации, 200 активного списка мастеру.
2. Правила справочника в `services/cashbox.py`: уникальность имени среди активных после trim без учёта регистра (precheck + `IntegrityError` → доменная ошибка по образцу `backend/src/services/specialty.py:91-119`, роутер → 409 `CASHBOX_NAME_CONFLICT`, образец маппинга `backend/src/api/v1/specialties.py:85-92`); блокировка ставки после первой операции типа `payment` в кассе (даже при последующей отмене платежа; ручные `withdrawal/adjustment` не блокируют) → 409 `CASHBOX_RATE_LOCKED`; архивная касса не мешает созданию новой с тем же именем; конфликт имени при восстановлении → 409; аудит `entity=cashboxes`, `action=create|update|archive|restore` с прежним/новым правилом комиссии (автосбор `backend/src/repositories/generic.py:74-102`; archive/restore — явный экшен по образцу `generic.py:489-521`); гейты записей `require_permission` + `verify_fetch_metadata` по образцу `backend/src/api/v1/payments.py:49-52` — @backend-coder — pytest: конфликты имени (регистр/trim/архив), блокировка ставки и её отсутствие до первого платежа, аудит-строки.
3. Коды ошибок #850 одним коммитом в `backend/src/errors.py` (`ErrorCode` :14-127 + русские `ERROR_MESSAGES` :144-214): `CASHBOX_NAME_CONFLICT` 409, `CASHBOX_RATE_LOCKED` 409, `CASHBOX_STALE` 409, `CASHBOX_OPERATION_CONFLICT` 409, `PAYMENT_SERVICE_UNAVAILABLE` 409, `CASHBOX_NOT_FOUND` 404, `CASHBOX_UNAVAILABLE` 422, `CASHBOX_REQUIRED` 422, `CASHBOX_BALANCE_NEGATIVE` 422, `CASHBOX_NO_CHANGE` 422, `DB_BUSY` 503; доменные исключения в `backend/src/domain/errors.py` по образцу `SpecialtyTitleTakenError` (:88-100) — @backend-coder — pytest: подъем каждой ошибки даёт ожидаемый HTTP-код и `ErrorDetail` (контракт проверяется также в Task 6 через api-client).

### Required Docs

`docs/domain-rules/cashboxes.md`, `docs/domain-rules/service-layer.md` (вертикаль), `docs/domain-rules/audit_log.md`, спека «API и безопасность».

### DoD

`cd backend && uv run pytest tests/test_api_cashboxes.py tests/services/test_cashbox_service.py` зелёный; проверки сценариев US-1/US-2 уровня API проходят; полный pytest — Task 11.

## Task 3: Журнал операций, ручные операции API и 503 DB_BUSY

### Classification: standard

### Dispatch:

1. `GET /api/v1/cashboxes/{id}/operations` (только админ; `PaginationParams`, `PaginatedResponse`): сортировка и расчёт остатка по полному набору операций (`posted_at ASC, id ASC` — running balance), выдача страницы `posted_at DESC, id DESC`; строка: `posted_at`, тип, `amount_kopecks` со знаком, `balance_after_kopecks`, снимок услуги, ссылка на запись платежа (показывается только пока платёж существует — join по `payment_source_id`), причина, автор (`actor_id=NULL` → «Система (миграция)»); `services/cashbox.py` + `schemas/cashbox.py` + роутер — @backend-coder — pytest: пагинация, остаток на границе страниц (тест из спеки: две операции с `posted_at` и UUID в противоположном лексикографическом порядке), порядок выдачи, ссылка на удалённый платёж скрыта.
2. `POST /api/v1/cashboxes/{id}/operations` (только админ; гейты `require_permission` + `verify_fetch_metadata` по образцу `backend/src/api/v1/payments.py:49-52`): клиентский UUID `operation_id` — первичный ключ строки; `withdrawal` (положительный `amount_kopecks` + причина → отрицательная строка), `adjustment` (`expected_balance_kopecks` целое, `target_balance_kopecks` неотрицательное целое, причина; сервер проводит ненулевую разницу после повторной проверки актуального баланса); валидация 422: не-UUID, дробные копейки, отрицательная цель, пустая после trim причина, нулевая разница (`CASHBOX_NO_CHANGE`); баланс: ручная отрицательная операция только при результате ≥ 0, при уже отрицательном остатке разрешены только положительные (`CASHBOX_BALANCE_NEGATIVE`); устаревший `expected_balance_kopecks` → 409 `CASHBOX_STALE` без операции; idempotency: повтор с тем же UUID и тем же телом возвращает исходную операцию (200), то же UUID с другим payload/автором → 409 `CASHBOX_OPERATION_CONFLICT`; по архивной кассе снятие/корректировка допустимы (закрытие остатка); аудит `entity=cashbox_operations` с суммой/типом/причиной в `changes`; всё внутри `@transactional` (`backend/src/services/decorators.py:133-281`) — @backend-coder — pytest: последовательность 500/590/500/450 коп. из Tests спеки, все 422/409-ветки, idempotency и конфликт, отрицательный остаток после отмены платежа (штатно) и запрет ручного увода в минус; контракт-тест неизменяемости ручных операций (Tests спеки: «Попытка исправить или удалить ручную операцию отвергается»): у журнала нет PATCH/DELETE-маршрутов (405), прямой UPDATE/DELETE строки в БД падает по триггеру.
3. Глобальный обработчик занятой базы: в `backend/src/main.py` рядом с обработчиком `IntegrityError` (:217-228) — `sqlalchemy.exc.OperationalError` с «database is locked» → 503 `DB_BUSY`; роллбек транзакции подтверждается до ответа (гарантия `@transactional`); юнит-тест с подмонkeypatchенным возбуждением `OperationalError` в мутации кассы — @backend-coder — pytest: 503 c кодом `DB_BUSY`, состояние БД не изменилось.

### Required Docs

`docs/domain-rules/cashboxes.md` (остаток, ручные операции), `docs/domain-rules/service-layer.md`, `docs/domain-rules/audit_log.md`, спека «API и безопасность» (operations), «Сбои и восстановление».

### DoD

`cd backend && uv run pytest tests/test_api_cashbox_operations.py` зелёный; проверки сценария US-5 уровня API проходят; полный pytest — Task 11.

## Task 4: Проводки платежей — создание и изменение

### Classification: large

### Dispatch:

1. Posting-движок `backend/src/services/cashbox_posting.py` (без роутеров, чистые функции + построители строк): целочисленная комиссия `commission_kopecks = (amount_rub * 100 * basis_points + 5000) // 10000` (одно округление `ROUND_HALF_UP`, без float; `basis_points=250` = 2,50%; нулевая комиссия строки не создаёт), фиксированная комиссия — проверка `≤ суммы платежа` на каждой ревизии; построители строк `receipt`/`commission`/пар обратных `reversal_receipt`/`reversal_commission` с `payment_source_id`, снимками услуги и названия кассы; `posting_revision` = max по строкам `payment_source_id` + 1; чистое поступление = `amount_rub*100 - commission_kopecks` — @backend-coder — pytest `tests/services/test_cashbox_posting.py`: 1001 ₽ @ 2,50% → 100100/−2503/97597 коп.; 1 ₽ @ 0,50% → комиссия −1 коп.; фиксированные 30 ₽ на 100 ₽ → +10000/−3000 и +7000; 101 ₽ комиссии на 100 ₽ — отказ; повторная проводка той же ревизии нарушает уникальный индекс `(payment_source_id, posting_revision, slot)`.
2. Контракт оплат: `backend/src/schemas/payment.py` — `PaymentBase/Create/Update/Patch` добавляют `cashbox_id` (UUID | None); `method` остаётся в схемах (адаптер); POST: ровно одно из `cashbox_id`/`method` (нет обоих → 422, оба сразу → 422); PATCH/PUT: оба могут отсутствовать, оба сразу — нельзя, явный `cashbox_id: null` у платежа с кассой → 422 `CASHBOX_REQUIRED`; `PaymentResponse` добавляет `cashbox_id`/`cashbox_name` (nullable у наследия), `method` — адаптер: `legacy_code` встроенной кассы, иначе null; `backend/src/api/v1/payments.py` (POST :173-187, PUT :190-214, PATCH :217-236) — @backend-coder — pytest: контракт полей и ошибок 422.
3. Мутации с проводками в `backend/src/services/payment.py` (`create` :175-189, update-ветки; всё в `@transactional`): резолв кассы (`method` → встроенная по `legacy_code`; неизвестный ID → 404 `CASHBOX_NOT_FOUND`, архивная → 422 `CASHBOX_UNAVAILABLE`, UI-выбор сохраняется клиентом); проверка живой связки запись→занятие→услуга при создании/назначении кассы/изменении суммы/смене записи → 409 `PAYMENT_SERVICE_UNAVAILABLE` без изменения платежа; создание платежа — поступление + (при комиссии > 0) комиссия отдельными строками в одной транзакции; идентичный текущему PATCH/PUT — no-op без строк; изменение суммы/кассы/записи — обратные строки старой ревизии + новые строки ревизии +1, новый снимок услуги; `payment_at` после создания неизменен; исправление суммы старой оплаты без кассы — по-прежнему без проводок и без требования связки; назначение кассы старой оплате создаёт проводки с текущей услугой и автором; `GET /api/v1/payments/totals` (:131-145) не меняется; `GET /my/client/payments` (`backend/src/api/v1/my_client.py:250-266`, `backend/src/services/my_reads.py:231-299`) добавляет `cashbox_id`/`cashbox_name` без комиссии/баланса — @backend-coder — pytest: два строки-операции в одной транзакции, нулевая комиссия — одна строка, ревизии и обратные строки для каждого шага матрицы «Платёж и история» спеки, no-op, `CASHBOX_*`/`PAYMENT_SERVICE_UNAVAILABLE`, мастерский scope, поля my/client, снимок переживает перенос записи и переименование/архивацию услуги.
4. Аудит платежей: в changes записывается прежний/новый `cashbox_id` (автосбор колонки + явные поля при revert-ветках), мастерские исправления видимы по автору — @backend-coder — pytest в `tests/test_audit_explicit.py` (метки-подписи платежей переводятся в Task 5, здесь — только `changes`).

### Required Docs

`docs/domain-rules/payments.md`, `docs/domain-rules/cashboxes.md`, `docs/domain-rules/service-layer.md`, спека «Данные и инварианты» (деньги, инварианты), «API и безопасность» (оплаты), Tests.

### DoD

`cd backend && uv run pytest tests/services/test_cashbox_posting.py tests/test_api_payments.py tests/test_my_payments_read_api.py tests/test_master_scope_payments.py` зелёный; проверки сценариев US-3/US-4/US-7 уровня API проходят; полный pytest — Task 11.

## Task 5: Удаление платежа, каскады записей/занятий, метки, SQLAdmin read-only

### Classification: large

### Dispatch:

1. Удаление платежа с компенсацией: DELETE-маршрут unified-контракта (`backend/src/api/v1/payments.py:239-288`, `?dry_run=true` preview и тело `{expected:{}}` — `backend/src/api/v1/_delete_family.py`, `DeleteBody` `backend/src/schemas/common.py:67-89`, лист `Payment: []` в `backend/src/domain/deletion.py:556`) — обратные строки строятся из уже сохранённых операций и снимков (повреждённая связь записи с услугой не блокирует компенсацию); повтор DELETE после успеха — 404 без строк; preview и неверное тело — без проводок; `delete_by_record`/`delete_by_record_ids` (`backend/src/services/payment.py:193-228`, сырые bulk-DELETE `backend/src/repositories/payment.py:27-50`) заменяются на проход по затронутым платежам с per-payment компенсацией перед bulk DELETE в той же транзакции (вызывают сценарии `backend/src/usecases/records.py:574` и `backend/src/usecases/activities.py:114` внутри `@transactional`); удаление старой оплаты без кассы журнал не меняет; FK-каскадное удаление платежей без компенсации запрещено (другие каскадные пути проверяются grep-ом по `payments`) — @backend-coder — pytest: `tests/usecases/test_records_delete.py`, `tests/usecases/test_activities_delete.py` (компенсации до bulk DELETE, суммы и балансы обеих касс после удаления записи/занятия), `tests/test_api_delete_family_routes.py` (удаление, повтор 404, preview без строк).
2. Человеческие подписи платежей переводятся с `method` на кассу: `backend/src/events/audit.py:171-172,395-396` (метка «Платёж 3500, card») и `backend/src/domain/deletion.py:1160-1163` (метка узла в дереве 409) — берут название/legacy-адаптер кассы; у наследия без кассы — прежний текст без метода — @backend-coder — pytest: `tests/test_audit_explicit.py` (метка создания/удаления платежа со встроенной и пользовательской кассой, у наследия — без метода), тест метки в дереве удаления.
3. SQLAdmin: `backend/src/admin/setup.py` `PaymentAdmin` (:367-376) — `can_create = can_edit = can_delete = False` (только чтение; прецедентов read-only в репо нет — это штатные атрибуты sqladmin) — @backend-coder — pytest на app-уровне недоступен (SQLAdmin монтируется отдельно), проверка: экземпляр `PaymentAdmin` несёт три `False` + ручной smoke при Task 11 e2e-стеке.

### Required Docs

`docs/domain-rules/deletion.md`, `docs/domain-rules/payments.md`, `docs/domain-rules/audit_log.md`, `docs/domain-rules/cashboxes.md`, спека «Данные и инварианты» (каскады), Tests.

### DoD

`cd backend && uv run pytest tests/usecases/test_records_delete.py tests/usecases/test_activities_delete.py tests/test_api_delete_family_routes.py tests/test_audit_explicit.py` зелёный; полный pytest — Task 11.

## Task 6: api-client

### Classification: standard

### Dispatch:

1. `packages/api-client/src/schemas.ts`: `CashboxSchema`/`CashboxCreateSchema`/`CashboxPatchSchema`/`CashboxListParamsSchema`/`CashboxOperationSchema`/`CashboxOperationCreateSchema` (дискриминированное объединение `withdrawal`/`adjustment`, `operation_id` UUID) и `CashboxActiveItemSchema`; платёжные схемы: `PaymentResponseSchema` (:844-856) + `cashbox_id`/`cashbox_name`, `PaymentCreateSchema` (:921-929)/`PaymentUpdateSchema` (:931-932; отдельного Patch-типа в пакете нет — `patchPayment` использует `PaymentUpdate`) + опциональный `cashbox_id`, `method` остаётся; `MyPaymentItemSchema` (:1534-1541) + `cashbox_id`/`cashbox_name` — @frontend-coder — zod-тесты в новом `src/cashboxes.test.ts` (образец `src/notification-deliveries.test.ts`) и дополнение `src/schemas.test.ts` (отклонение лишних полей: оба поля ставки, `method`+`cashbox_id` одновременно).
2. `packages/api-client/src/endpoints.ts`: `getCashboxes`/`getActiveCashboxes`/`createCashbox`/`patchCashbox`/`archiveCashbox`/`restoreCashbox`/`getCashboxOperations`/`createCashboxOperation` с инлайн-валидацией параметров по образцу `endpoints.ts:1483-1512`; регенерация фастфиксов бэкенда: `python3 scripts/gen_backend_fixtures.py` (реальные Pydantic-схемы → `src/__fixtures__/backend-responses.json`, грузится `schemas.test.ts:131`) — @frontend-coder — `src/endpoints.test.ts` (паритет параметров) и фастфикс-паритет зелёные.

### Required Docs

`docs/domain-rules/payments.md` (per-endpoint типы — зеркало Pydantic), `docs/domain-rules/cashboxes.md`, спека «API и безопасность».

### DoD

`pnpm --filter @memo/api-client test && pnpm --filter @memo/api-client type-check` зелёные.

## Task 7: Админка — страница «Кассы»

### Classification: large

### Dispatch:

1. Каркас раздела: пункты «Кассы» в `DIRECTORY_ITEMS` `frontend/admin/app/components/layout/Menubar.tsx:88-99` и в мобильном drawer `MobileHeader.tsx:137` (машинная подсказка Visual Compliance `a[href="/cashboxes"]` обязана быть в обеих поверхностях); общие money-хелперы `frontend/admin/app/lib/format/money.ts` — `formatKopecks` (копейки → «975,97 ₽», ru-RU, два знака; первый в репо двухзнаковый форматтер) и `parseRubToKopecks` (ввод в рублях с двумя знаками → целые копейки) с vitest-тестами — @frontend-coder — vitest money-хелперов, линк меню присутствует на десктопе и в drawer.
2. Страница `frontend/admin/app/(main)/cashboxes/`: `page.tsx` + `useCashboxesUrlState.ts` + `contexts/CashboxesContext.tsx` (образец `createPagedListContext.tsx`/`ServicesContext.tsx`), `components/CashboxesTable.tsx` (общий `DataTable`, `app/components/shared/DataTable.tsx:28`: название, комиссия («2,50%» / «30,00 ₽»), статус (`ArchiveBadge`), баланс `formatKopecks`, число операций, действия архив/восстановление через `useArchiveCashbox`/`useRestoreCashbox` по образцу services `ServicesTable.tsx:98-110`), `cashboxColumns.tsx`, фильтр активных/архивных (`StatusFiltersPicker`), пустое состояние, состояние ошибки загрузки с повтором — @frontend-coder — vitest таблицы и контекста.
3. Модаль создания/редактирования `components/CashboxModal.tsx` (образец `ServiceModal.tsx`): название, radio `commission_kind` percent/fixed; для процента ввод ставки в % с двумя знаками → `commission_basis_points` (копейки процента ×100), для фиксированной — сумма в ₽ с двумя знаками → `commission_fixed_kopecks`; неактивное поле не отправляется; валидация `useErrorReveal` (`app/components/shared/errorReveal.ts`); 409 `CASHBOX_NAME_CONFLICT` сохраняет ввод с сообщением; после первой проводки ставка заблокирована (поля disabled) — @frontend-coder — vitest модали: эксклюзивные поля, конверсии рубли↔копейки, конфликт имени, блокировка ставки.

### Required Docs

`docs/design-system.md` (компоненты, testid-канон), `docs/domain-rules/cashboxes.md`, спека «Visual Compliance Checks», US-1/US-2.

### DoD

`pnpm --filter admin exec vitest run CashboxesTable CashboxModal cashboxColumns money` зелёный; `pnpm --filter admin build` проходит; полный прогон и визуальные проверки — Task 11.

## Task 8: Админка — история кассы и ручные операции

### Classification: large

### Dispatch:

1. История: `frontend/admin/app/(main)/cashboxes/[id]/page.tsx` + `components/CashboxOperationsTable.tsx` + хук пагинации операций: колонки `posted_at`, тип (бейдж: Поступление / Комиссия / Отмена поступления / Отмена комиссии / Начальный остаток / Снятие / Корректировка), сумма со знаком (`formatKopecks`), остаток после операции, услуга, ссылка на запись платежа (только пока платёж существует), причина, автор («Система (миграция)» при `actor_id=null`); отрицательный баланс шапки — отметка «Расхождение»; пустая история — объяснимое пустое состояние; порядок строк — как отдал API — @frontend-coder — vitest таблицы (типы, знаки, пустое состояние, «Расхождение»).
2. Ручные операции: действия на странице кассы — «Начальный остаток» (только у кассы без операций; `adjustment` с целевым балансом, причина предзаполнена «Начальный остаток»), «Сверить остаток» (форма показывает текущий расчёт, ввод целевого и вычисленную разницу до проведения; ожидаемый предзаполнен актуальным), «Снять» (положительная сумма + причина); каждая отправка — через подтверждение с названием кассы, суммой до/после и причиной (образец `ArchiveStaffDialog.tsx:28`) — @frontend-coder — vitest модалок: валидации, расчёт разницы в сверке, подтверждения.
3. Ошибки ручных операций и состояния страницы: 409 `CASHBOX_STALE` → предложение обновить данные, 409 `CASHBOX_OPERATION_CONFLICT`, 422 `CASHBOX_BALANCE_NEGATIVE`/`CASHBOX_NO_CHANGE` — сообщениями без изменения состояния формы; ошибка загрузки истории — повтор, уже показанные страницы не скрываются — @frontend-coder — vitest всех кодов ошибок и состояний загрузки.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/cashboxes.md`, спека «API и безопасность» (operations), «Сбои и восстановление», US-5.

### DoD

`pnpm --filter admin exec vitest run CashboxOperationsTable CashboxManualOps` зелёный; проверки сценария US-5 уровня UI проходят; полный прогон — Task 11.

## Task 9: Админка — форма оплаты, метки наследия, пустой список активных

### Classification: standard

### Dispatch:

1. Форма оплаты: `frontend/admin/app/components/shared/record/blocks/RecordPaymentsTable.tsx` — локальные карты `METHOD_LABELS_BY_VALUE` (:108-112) и fallback `method ?? 'card'` (:74,:84) удаляются; в строках платежа отображается `cashbox_name`, у наследия — «Касса не указана» + действие назначения кассы (выбор активной → PATCH); форма добавления/исправления: селект активной кассы (новый хук `useActiveCashboxes` на `getActiveCashboxes`; `Combobox` `app/components/shared/Combobox.tsx` как кандидат), суммы без изменений; пустой активный список: админ — ссылка «Создать кассу» на `/cashboxes`, мастер — сообщение «Обратитесь к администратору» (роль из auth-контекста); ошибки сервера: 422 `CASHBOX_UNAVAILABLE`/`CASHBOX_REQUIRED` и 404 `CASHBOX_NOT_FOUND` — селект возвращается к прежнему значению, 409 `PAYMENT_SERVICE_UNAVAILABLE` — «Услуга записи недоступна — исправьте запись», форма сохраняется — @frontend-coder — vitest `RecordPaymentsTable`: выбор кассы, метки наследия и назначение, обе ветки пустого списка, все коды ошибок.
2. Остальные поверхности меток: `frontend/admin/app/(main)/records/components/RecordDetailsBody.tsx:98,103` (`methodLabels` → `cashbox_name`, «Без метода» → «Касса не указана») и `frontend/admin/app/components/modal/ActivityDetailsModal/RecordMobileView.tsx:38-42` (`PAYMENT_METHOD_LABELS` → `cashbox_name`; мобильная форма оплаты :174-181 с тем же селектом кассы) — @frontend-coder — vitest обоих компонентов; мобильная ветка проверяется e2e в Task 11.
3. Отказобезопасность формы оплаты (спека «Сбои и восстановление»): сетевой таймаут при POST оплаты — форма не повторяет запрос вслепую, список оплат записи обновляется и предлагается сверить наличие платежа; ошибка загрузки активных касс блокирует создание новой оплаты с объяснимой ошибкой и повтором, уже сохранённые платежи остаются видимы — @frontend-coder — vitest: таймаут-ветка (без повторного POST) и ветка ошибки загрузки касс.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/cashboxes.md`, спека «API и безопасность» (оплаты), US-3/US-7, «Visual Compliance Checks» (форма оплаты).

### DoD

`pnpm --filter admin exec vitest run RecordPaymentsTable RecordDetailsBody RecordMobileView` зелёный (включая таймаут-ветку и ветку ошибки загрузки касс); проверки сценариев US-3/US-7 уровня UI проходят; полный прогон — Task 11.

## Task 10: Кабинет — название кассы в «Мои платежи»

### Classification: small

### Required Docs

`docs/design-system.md`, `docs/domain-rules/cashboxes.md`, спека US-6, «API и безопасность» (my/client).

### DoD

`pnpm --filter web test` зелёный; сценарий US-6 уровня UI проверен компонентными тестами (метка кассы есть, комиссии/баланса нет; «Способ не указан» только при отсутствии и кассы, и `method`); E2E — Task 11.

Работы: `frontend/web/app/lib/mappers/to-my-payment-vm.ts:17-27` и view-model `frontend/web/app/lib/model/view/my-payments.ts` — поля `cashbox_id`/`cashbox_name`; единая карта меток `frontend/web/app/lib/model/domain/payment-method.ts:5-11` — приоритет `cashbox_name`, затем метка `method`, затем существующая `PAYMENT_METHOD_UNSET_LABEL = "Способ не указан"`; `frontend/web/app/ui/MyPaymentRow.tsx` (testid `my-payment-method` :19 сохраняется) и `app/cabinet/payments/page.tsx` — отображение; vitest-тесты маппера и строки.

## Task 11: E2E, визуальные проверки и полная верификация

### Classification: large

### Dispatch:

1. E2E админки (desktop-проект; файлы в `frontend/admin/e2e/`, фикстуры `test.ts` с автосбросом сида :4-15, auth `globalSetup.ts:40-66`, мастер-сессия `fixtures/auth-state.ts:52`): `cashboxes-directory-list.spec.ts` (US-1: меню → таблица, три встроенные, нулевые комиссии, балансы; переход в историю, пагинация, пустое состояние), `cashboxes-create-and-archive.spec.ts` (US-2: создание с процентной и фиксированной комиссией, архивирование, запрет выбора архивной при сохранении истории, восстановление при свободном имени), `cashbox-payment-correction.spec.ts` (US-4: исправление суммы и кассы, удаление — обратные операции, статус оплаты записи корректен), `cashbox-manual-operations.spec.ts` (US-5: последовательность 500/590/500/450 ₽, подтверждения, недоступность ручных операций мастеру), `cashboxes-empty-active-list.spec.ts` (US-7: архивирование всех → администратору ссылка «Создать кассу», мастеру сообщение; после создания выбор снова доступен) — @frontend-coder — каждая спека зелёная локально на e2e-стеке (`scripts/e2e-shard-start.sh`).
2. E2E оплаты и мобильная ветка: обновление `admin-manages-payments.spec.ts` (US-3: оплата с выбором кассы, в истории поступление/комиссия/услуга; `btn-add-payment`/`add-payment-amount` сохраняются) и мобильная проекция (`e2e/mobile/` или mobile-проект :160-173, viewport 390×844): выбор кассы в мобильной форме оплаты — @frontend-coder — обе спеки зелёные.
3. E2E кабинета: `frontend/web/e2e/cabinet-payments.spec.ts` (US-6: название кассы видно, комиссии/баланса нет; «Способ не указан» у наследия; OTP-вход `globalSetup.ts:92+`, код из БД `e2e/fixtures/otp-code.ts:51`) — @frontend-coder — спека зелёная (client login: OTP-лимит 20/15 мин общий на набор — переиспользовать сохранённую сессию).
4. Полная верификация и PR — @tester — всё зелёное: `cd backend && uv run pytest`; `pnpm --filter @memo/api-client test && pnpm --filter @memo/api-client type-check`; `pnpm lint`; `pnpm --filter admin test && pnpm --filter admin build`; `pnpm --filter web test && pnpm --filter web build`; `pnpm --filter admin test:e2e` (desktop + mobile проекты) и `pnpm --filter web test:e2e`; визуальные проверки спеки: `bash scripts/visual-compliance-check.sh <dev-url> docs/specs/2026-12-21-cashboxes-850-design.md /tmp/vc-850 desktop` и тот же с `mobile` — exit 0 (подсказка `a[href="/cashboxes"]` на десктопе и в мобильном drawer); все 7 E2E-сценариев User Scenarios проходят (RED-GREEN-REFACTOR); PR с `Closes #850`; мерж только по зелёному CI (`gh pr checks --watch`, без `--auto`).

### Required Docs

спека User Scenarios, Tests, Visual Compliance Checks; `docs/tests_workflow.md` (e2e-стек, сид-канон, OTP-сессии).

### DoD

Все 7 сценариев покрыты E2E и зелёные; полные наборы бэкенда и обеих фронтенд-сборок зелёные; визуальные проверки exit 0 на обеих поверхностях.

## Порядок и зависимости

Task 1 → 2 → 3 → 4 → 5 (бэкенд-цепочка; обработчик `DB_BUSY` из Task 3 нужен мутациям Task 4/5) → Task 6 (после стабилизации контракта Task 4) → Tasks 7–10 (после Task 6, между собой независимы) → Task 11 последним. Один PR из ветки `zcode/cashboxes-850`; CI запускается PR-событием; мерж по зелёному CI без `--auto`.
