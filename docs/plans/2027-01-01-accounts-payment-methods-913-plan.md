# План: счета, методы оплаты и меню «Финансы» (#913)

## Goal

Реализовать спеку `docs/specs/2027-01-01-accounts-payment-methods-913-design.md`: разделить кассы #850 на счета (баланс, журнал операций, ручные операции) и методы оплаты (счёт поступления, локации, периоды комиссии, видимость клиенту); перевод оплат на метод с проверкой локации; общий журнал платежей; раздел «Финансы» (Платежи, Методы оплаты, Счета), раздел «Сообщения», группа «Сотрудники» в меню админки; удаление слова «касса» из интерфейса и кода. Доменные правила: `docs/domain-rules/accounts.md`.

## Architecture

Снизу вверх:

- **БД**: одна миграция от головы `f91905a4b032`: `cashboxes` → `accounts` (без комиссии), новые `payment_methods` (UUID = UUID бывшей кассы, `legacy_code`, `account_id`, `show_to_client`, `client_description`), `payment_method_locations`, `payment_method_commissions`; `cashbox_operations` → `account_operations` (+ снимки метода и ставки, триггеры пересоздаются); `payments.cashbox_id` → `payment_method_id`; `locations.quick_record_cashbox_ids` → `default_payment_method_id`; у попыток оплаты магазина `account_id`. Только `op` + `sa.text`, без импорта моделей приложения.
- **Домен/сервис**: вертикали `accounts`, `payment_methods`, `payment_method_commissions` по канону «таблица → endpoint/service/repo»; движок проводок `backend/src/services/cashbox_posting.py` → `account_posting.py` получает ставку периода на дату платежа (пояс бизнеса, `backend/src/util/business_time.py`).
- **API**: `/api/v1/accounts` (админ; `/`, `/{id}/operations`), `/api/v1/payment-methods` (админ; `/active` — админ+мастер; `/{id}/commissions`), `/api/v1/payments/journal` (админ); оплаты принимают `payment_method_id`, `method` — адаптер по `legacy_code` метода; `cashbox_id` удаляется.
- **Фронт**: `@memo/api-client` — переименование `cashbox*` → `account*` + `paymentMethod*`, новые эндпоинты; админка — справочники, журнал платежей, меню; web-кабинет — название метода.
- **Магазин**: метод онлайн-оплаты — настройка в админке (`certificate_settings.online_payment_method_id`), переменная окружения `SHOP_PAYMENT_CASHBOX_ID` удаляется.

## Tech Stack

Backend: FastAPI, Pydantic, SQLAlchemy async, alembic (raw SQL), SQLite/WAL, pytest. Frontend: TypeScript, zod (`@memo/api-client`), Next.js/React, TanStack Query, Vitest, Playwright. Новых зависимостей нет.

## Соответствие сценариев спеки и проверок

| Сценарий (User Scenarios спеки) | Задачи | E2E-спек (Task 13) |
|---|---|---|
| US-1 счета и история | 1, 2, 7 | `accounts-directory-and-history` |
| US-2 два метода — один счёт | 3, 4, 8 | `payment-methods-two-methods-one-account` |
| US-3 комиссия с даты | 3, 4, 8 | `commission-schedule` |
| US-4 быстрая запись, метод по умолчанию | 3, 10 | `quick-record-default-method` |
| US-5 метод по локации при оплате | 3, 4, 10 | `record-payment-method-by-location` |
| US-6 методы локации в сообщении | 5 | `client-sees-payment-methods` |
| US-7а метод онлайн-оплаты магазина | 3, 4, 8, 13 | `shop-online-method-setting` |
| US-7 страница «Платежи» | 5, 6, 9 | `payments-journal-page` |
| US-8 меню «Финансы» и «Сообщения» | 10 | `finance-menu-structure` |

Решение по замечанию ревьюера плана: клик по мастеру открывает его настройки (Task 10.1, 10.3), не «Записи»; строка «Не входит» спеки поправлена.
| US-9 группа «Сотрудники» | 10 | `staff-menu-group` |

Браузерные E2E пишутся в Task 13 (RED-GREEN-REFACTOR); до этого сценарий закрывается pytest/vitest-проверками своей задачи.

## Task 1: Модели и миграция с переносом данных

### Classification: large

### Dispatch:

1. Модели: `backend/src/models/account.py` (`Account(AbstractModelSoftDelete)`: `name` + частичный уникальный индекс активного имени), `account_operation.py` (`account_id`, снимки `account_name`, `payment_method_id`, `payment_method_name`, `commission_rate`), `payment_method.py` (`PaymentMethod(AbstractModelSoftDelete)`: `account_id` FK, `name`, `legacy_code`, `show_to_client`, `client_description`), `payment_method_location.py`, `payment_method_commission.py`; `Payment.cashbox_id` → `payment_method_id`; `Location.quick_record_cashbox_ids` → `default_payment_method_id`; попытка оплаты магазина получает `account_id`; `CertificateSettings` (`backend/src/models/shop.py`) получает `online_payment_method_id`; `models/__init__.py`, `enums.py` — @backend-coder — create_all-БД (сид, e2e) несёт ту же схему.
2. Миграция `backend/alembic/versions/` (rev после `f91905a4b032`) по шести шагам спеки «Миграция и совместимость»: предварительная проверка сиротских `cashbox_id` (прервать с числом строк), переименования, создание методов и периодов, перенос локаций по явному правилу спеки «Миграция» шаг 5 (для каждой локации L former-список быстрой записи `S_L`; метод X исключён в локациях, где `S_L` непуст и не содержит X; нет исключений → список локаций пуст (= все); иначе список = все активные локации минус исключения; `default_payment_method_id` L = первый элемент `S_L` или NULL), удаление старых колонок, пересоздание триггеров и индексов; каждый шаг защищён проверкой «уже выполнено» — @backend-coder — pytest.
3. Тест миграции `backend/tests/test_migration_accounts_913.py` по образцу `tests/test_migration_cashboxes.py`: данные и ожидания из Tests спеки «Миграция» (3 кассы, «Карта» 2,50 %, 4 платежа, 2 ручные операции, локации A и B) плюс повторный запуск и база с нарушенной ссылкой — @backend-coder — `uv run pytest tests/test_migration_accounts_913.py`.
4. Сиды `backend/src/seed/seed.py`: методы, счета, периоды и платежи через `payment_method_id`; канон e2e — `bash backend/scripts/recreate_dev_db.sh && uv run python scripts/gen_seed_canon.py` — @backend-coder — скрипты проходят, в сидовой БД у каждого платежа с методом есть период.

### Required Docs

`docs/domain-rules/accounts.md`, `docs/domain-rules/payments.md`, спека «Данные и инварианты», «Миграция и совместимость».

### DoD

`cd backend && uv run pytest tests/test_migration_accounts_913.py` зелёный; сид и канон пересобраны; полный pytest — Task 13.

## Task 2: Счета — вертикаль и журнал операций

### Classification: standard

### Dispatch:

1. Переименование вертикали касс в счета: `repositories/cashbox.py` → `account.py`, `services/cashbox.py` → `services/account.py`, `schemas/cashbox.py` → `account.py`, `api/v1/cashboxes.py` → `accounts.py`, регистрация в `main.py`; маршруты `/api/v1/accounts` (список, создание, PATCH только `name`, archive/restore), `/{id}/operations` GET/POST с новыми полями ответа `payment_method_id/payment_method_name/commission_rate`; `/active` у счетов удаляется — @backend-coder — pytest `tests/test_api_accounts.py`: пагинация, порядок, 403 мастеру и клиенту, аудит.
2. Коды ошибок `backend/src/errors.py` + `domain/errors.py`: `CASHBOX_*` → `ACCOUNT_*` (`ACCOUNT_NAME_CONFLICT`, `ACCOUNT_STALE`, `ACCOUNT_OPERATION_CONFLICT`, `ACCOUNT_NOT_FOUND`, `ACCOUNT_UNAVAILABLE`, `ACCOUNT_BALANCE_NEGATIVE`, `ACCOUNT_NO_CHANGE`), удаление `CASHBOX_RATE_LOCKED`; обработчик в `main.py` — @backend-coder — pytest: каждый код даёт свой HTTP-статус.
3. Ручные операции и история — правила #850 без изменений: `withdrawal`, `adjustment`, сверка, отрицательный остаток, подтверждение в UI; повтор по `operation_id` — @backend-coder — pytest `tests/services/test_account_service.py` (числа из Tests #850 переносятся).

### Required Docs

`docs/domain-rules/accounts.md`, `docs/domain-rules/service-layer.md`, `docs/domain-rules/audit_log.md`, спека «API и безопасность» (счета).

### DoD

`uv run pytest tests/test_api_accounts.py tests/services/test_account_service.py` зелёный; US-1 на уровне API.

## Task 3: Методы оплаты — вертикаль, локации и периоды комиссии

### Classification: large

### Dispatch:

1. Вертикаль методов: `repositories/payment_method.py`, `services/payment_method.py`, `schemas/payment_method.py`, `api/v1/payment_methods.py`; маршруты `GET /`, `GET /{id}`, `GET /active?location_id=`, `POST /`, `PATCH /{id}`, `POST /{id}/archive`, `POST /{id}/restore`; `location_ids` — полная замена связей; список отдаёт действующую сегодня комиссию и признак «все локации» — @backend-coder — pytest `tests/test_api_payment_methods.py`: контракты, 403 мастеру на всё кроме `/active`, порядок.
2. Периоды комиссии `/{id}/commissions` GET/POST, `/{commission_id}` PATCH/DELETE: действующий период на дату (`max(effective_from) ≤ дата`, пояс бизнеса), блокировка использованного периода (409 `COMMISSION_PERIOD_LOCKED`), запрет удалить последний, прошедшая дата (422 `COMMISSION_PERIOD_DATE_PAST`), дубль даты (409 `COMMISSION_PERIOD_CONFLICT`), первый период при создании метода — @backend-coder — pytest `tests/services/test_payment_method_commissions.py` с числами из Tests «Комиссия по датам», включая границу суток.
3. Правила справочника и локаций: уникальное имя среди активных (trim, без регистра) → 409 `PAYMENT_METHOD_NAME_CONFLICT`; метод с архивным счётом создать/переключить нельзя (422 `ACCOUNT_UNAVAILABLE`); восстановление метода с архивным счётом разрешено; архивирование локации удаляет связи; `Location.default_payment_method_id` — при сохранении только доступный в локации метод (422 `DEFAULT_METHOD_UNAVAILABLE`), `schemas/location.py`, `services/location.py`; аудит `entity=payment_methods|payment_method_commissions`; настройка магазина `online_payment_method_id`: `PATCH /api/v1/certificates/settings` (`api/v1/certificates.py`, `services/shop.py`) принимает активный метод или null (иначе 422 `ACCOUNT_UNAVAILABLE`); архивирование метода, выбранного для онлайн-оплаты, → 409 `PAYMENT_METHOD_IN_USE` (`PAYMENT_METHOD_IN_USE` в `errors.py`); на всех мутирующих маршрутах счетов, методов, периодов и настроек — `require_permission` + `verify_fetch_metadata`, аудит `entity=accounts|account_operations|payment_methods|payment_method_commissions`; — @backend-coder — pytest: каждая ошибка без изменения состояния.
4. Коды ошибок: `PAYMENT_METHOD_NOT_FOUND` 404, `PAYMENT_METHOD_UNAVAILABLE` 422, `PAYMENT_METHOD_REQUIRED` 422, `PAYMENT_METHOD_NOT_IN_LOCATION` 422, `DEFAULT_METHOD_UNAVAILABLE` 422 и коды периодов — одним коммитом в `errors.py` — @backend-coder — pytest контрактов кодов.

### Required Docs

`docs/domain-rules/accounts.md`, `docs/domain-rules/locations.md`, `docs/domain-rules/service-layer.md`, `docs/domain-rules/audit_log.md`, спека «API и безопасность» (методы).

### DoD

`uv run pytest tests/test_api_payment_methods.py tests/services/test_payment_method_commissions.py` зелёный; US-3 на уровне API.

## Task 4: Оплаты на методах, проводки и магазин

### Classification: large

### Dispatch:

1. Движок проводок `services/cashbox_posting.py` → `services/account_posting.py`: ставка = период на дату платежа, `commission_rate` снимок («2,50 %» / «30,00 ₽»), снимки `payment_method_id/name`, счёт проведения = счёт метода; формулы и ревизии #850 без изменений — @backend-coder — pytest `tests/services/test_account_posting.py`.
2. `services/payment.py`, `schemas/payment.py`, `api/v1/payments.py`, `usecases/records.py`, `usecases/activities.py`: `payment_method_id` вместо `cashbox_id`, адаптер `method` по `legacy_code` метода, ответ с `payment_method_id/payment_method_name/account_id/account_name`; проверка при назначении метода (создание, смена): метод активен, счёт активен, метод доступен в локации записи; исправление суммы и удаление старого платежа с недоступным методом разрешены; смена метода на метод другого счёта — обратные на прежнем счёте — @backend-coder — pytest `tests/test_api_payments.py`, `tests/services/test_payment_service.py`: числа из Tests «Два метода — один счёт», «Локации», все каскадные удаления записей и занятий.
3. Магазин (#922): `services/shop_payments.py` читает метод из `certificate_settings.online_payment_method_id` вместо `settings.SHOP_PAYMENT_CASHBOX_ID`; переменная удаляется из `core/config.py`, `.env.example`, `tests/test_shop.py` (тесты задают настройку в БД); метод не выбран, архивен или на архивном счёте → статус «disabled» без попытки; попытка фиксирует метод и `account_id`, проверка локации не выполняется, комиссия по ставке на дату платежа — @backend-coder — pytest `tests/test_shop.py` (случаи из Tests спеки «Магазин»).
4. `services/my_reads.py`, `schemas/my.py`, `api/v1/my_master_data.py`, `schemas/my_master.py`, `domain/deletion.py`, `events/audit.py`, `events/entities.py`, `admin/setup.py` (SQLAdmin только чтение): переименование полей и подписей — @backend-coder — pytest `tests/test_my_reads.py`, аудит платежа хранит прежний/новый `payment_method_id`.

### Required Docs

`docs/domain-rules/payments.md`, `docs/domain-rules/accounts.md`, `docs/domain-rules/certificates.md` (раздел #922), `docs/domain-rules/deletion.md`, спека «Данные и инварианты».

### DoD

`uv run pytest tests/test_api_payments.py tests/services/test_payment_service.py tests/services/test_account_posting.py tests/test_shop.py tests/test_my_reads.py` зелёный; US-2, US-5 на уровне API.

## Task 5: Журнал платежей и переменная шаблона

### Classification: standard

### Dispatch:

1. `GET /api/v1/payments/journal` (только админ; объявлен в роутере до `/{payment_id}`): `services/payment.py` — запрос с живыми именами через запись → занятие и через заказ, ровно одна цель `record_id|sale_id`, фильтры `date_from/date_to/location_id/master_id/payment_method_id/account_id/record_id`, `per_page > 100` → 422, порядок `created_at DESC, id DESC`, сумма по фильтру в заголовке `X-Total-Sum-Rub` — @backend-coder — pytest `tests/test_api_payments_journal.py`: 101 платеж, границы `per_page`, каждый фильтр, платеж заказа в выдаче и в итоге, 403.
2. Переменная `location.payment_methods` в `notification/assembly.py` (белый список `_PATHS`), `usecases/record_snapshots.py` (снапшот записи): только активные методы на активном счёте, доступные в локации записи, `show_to_client`; строка «Название — описание», разделитель один перевод строки, порядок по названию, переводы строк в описании → пробел; предпросмотр шаблона в `PREVIEW_SNAPSHOT` — @backend-coder — pytest `tests/test_notification_assembly.py`, `tests/test_record_snapshots.py`: строки из Tests «Шаблоны», второй цикл по-прежнему отвергается.
3. Права: `require_permission("payments:read")` + роль администратора на журнале; мастерский scope не расширяется — @tester — pytest 403.

### Required Docs

`docs/domain-rules/payments.md`, `docs/domain-rules/notification.md`, спека «API и безопасность» (журнал, шаблоны).

### DoD

`uv run pytest tests/test_api_payments_journal.py tests/test_notification_assembly.py tests/test_record_snapshots.py` зелёный; US-6, US-7 на уровне API.

## Task 6: `@memo/api-client`

### Classification: standard

### Dispatch:

1. `packages/api-client/src/schemas.ts`, `endpoints.ts`: `cashbox*` → `account*`, `paymentMethod*`; `cashboxes.test.ts` → `accounts.test.ts` + `payment-methods.test.ts`; `__fixtures__/backend-responses.json` — @frontend-coder — `pnpm vitest run` в пакете.
2. Схемы оплат: `payment_method_id`, `payment_method_name`, `account_id`, `account_name`, адаптер `method`; журнал `paymentsJournal(params)`; схемы локации `default_payment_method_id`; `MyPaymentItem` — @frontend-coder — `schemas.test.ts`, `endpoints.test.ts`, enum-parity тест.
3. Русские подписи ошибок в `frontend/admin/app/lib/api/parseApiError.ts` под новые коды — @frontend-coder — vitest.

### Required Docs

`docs/domain-rules/payments.md`, `docs/domain-rules/accounts.md`, спека «API и безопасность».

### DoD

`pnpm vitest run` в `packages/api-client` зелёный; в пакете нет `cashbox`.

## Task 7: Админка — счета и тексты без «кассы»

### Classification: standard

### Dispatch:

1. Переименование каталогов и хуков: `app/(main)/cashboxes` → `accounts`, `contexts/CashboxesContext.tsx` → `AccountsContext.tsx`, `hooks/useCashboxesMutations.ts` → `useAccountsMutations.ts`, `useCashboxOperations.ts` → `useAccountOperations.ts`, `lib/queryKeys.ts`, `useCashboxesUrlState.ts` → `useAccountsUrlState.ts`; форма счёта — только название и статус (поля комиссии уходят), история `/accounts/[id]` показывает метод и снимок ставки у строк комиссии — @frontend-coder — vitest переименованных тестов.
2. Все пользовательские тексты «Касса/касс/кассы» → «Счёт/счетов/счета» в `CashboxesTable`, `CashboxModal`, `CashboxManualOps`, `ArchiveBadge` (`parts={['касса']}`), тосты, пустые состояния — @frontend-coder — vitest; grep `касс` по `frontend/admin/app` без тестов даёт 0 строк.
3. Тексты способов оплаты: `RecordPaymentsTable.tsx`, `QuickRecordForm.tsx`, `RecordMobileView.tsx`, `RecordDetailsBody.tsx`, `MasterRecordCard.tsx`, `ActivityDetailsModal.tsx` — «Касса» → «Метод оплаты», «Нет касс» → «Нет доступных методов оплаты» — @frontend-coder — vitest затронутых компонентов.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/accounts.md`, спека «Behavioral Delta», US-1.

### DoD

`pnpm vitest run` в `frontend/admin` зелёный по затронутым файлам; `pnpm tsc --noEmit` зелёный.

## Task 8: Админка — справочник «Методы оплаты»

### Classification: large

### Dispatch:

1. Страница `app/(main)/payment-methods/page.tsx`: таблица (название, счёт, локации — «Все» или число, действующая комиссия, показ клиенту, статус, архив), сортировка по имени, пустое/загрузка/ошибка с повтором, `PaymentMethodsContext`, `usePaymentMethods`, `usePaymentMethodsMutations`, `queryKeys` — @frontend-coder — vitest таблицы и хуков.
2. Форма метода `PaymentMethodModal`: название, счёт (активные счета), локации (мультиселект, пустой = «Во всех локациях»), «Показывать клиентам», «Описание для клиентов», предупреждение при архивном счёте; конфликты имени показываются в форме без потери ввода — @frontend-coder — vitest формы.
3. Раздел «Комиссии» в форме метода: таблица периодов (действует с, тип, значение, состояние — «используется»/«можно изменить»), добавление периода с сегодняшней или будущей датой, изменение и удаление неиспользованных, сообщения 409/422 по кодам; для нового метода — первый период обязателен — @frontend-coder — vitest: заблокированный период без кнопок, ошибки на месте.
4. Настройка магазина: на странице `app/(main)/certificates/page.tsx` рядом со сроком действия — поле «Метод оплаты онлайн-заказов» (активные методы, `packages/api-client/src/certificates.ts` `updateCertificateSettings`), ошибка 422 на месте; в таблице методов у выбранного — метка «Онлайн-оплата магазина»; из строки метода — ссылка в историю счёта — @frontend-coder — vitest поля и таблицы.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/accounts.md`, спека «API и безопасность» (методы), US-2, US-3, «Visual Compliance Checks».

### DoD

`pnpm vitest run` в `frontend/admin` зелёный по новым файлам; `pnpm tsc --noEmit` зелёный; US-2, US-3 закрыты на уровне компонентов.

## Task 9: Админка — страница «Платежи»

### Classification: standard

### Dispatch:

1. Страница `app/(main)/payments/page.tsx`: серверная пагинация, колонки дата, клиент, мастер, услуга/«Сертификаты», локация, сумма, метод, счёт; итог по фильтру из `X-Total-Sum-Rub` над таблицей; состояния загрузка/пусто/ошибка с повтором — @frontend-coder — vitest таблицы.
2. Фильтры периода, локации, мастера, метода, счета в состоянии адреса (`usePaymentsUrlState.ts` по образцу `useRecordsUrlState.ts`) — @frontend-coder — vitest: чтение и запись адреса.
3. Навигация: строка с записью → `/records/[id]`, заказа → `/certificates`, без связи не кликабельна; страница только для администратора (мастер получает 403-экран по существующему паттерну) — @frontend-coder — vitest.

### Required Docs

`docs/design-system.md`, `docs/domain-rules/payments.md`, US-7.

### DoD

`pnpm vitest run` в `frontend/admin` зелёный по новым файлам; `pnpm tsc --noEmit` зелёный.

## Task 10: Админка — меню, форма оплаты, локация, быстрая запись

### Classification: large

### Dispatch:

1. `components/layout/Menubar.tsx`, `MobileHeader.tsx`: раздел «Финансы» (Платежи `/payments`, Методы оплаты `/payment-methods`, Счета `/accounts`), раздел «Сообщения» (Уведомления `/notifications/deliveries`, Шаблоны `/notifications/templates`), удаление «Кассы» и «Сотрудники» из `DIRECTORY_ITEMS`, группа «Сотрудники» (ссылка «Все сотрудники» `/staff`, мастера с цветными точками, подгруппа «Другие»); клик по имени → `/staff?focus=<id>`; общий источник для компьютерного меню и мобильной панели, сворачиваемые секции с `aria-expanded` — @frontend-coder — vitest `Menubar.test.tsx`, `MobileHeader.test.tsx`.
2. Группа «Другие» (загружается при первом раскрытии): `hooks/useStaffMenu.ts` — `GET /api/v1/staff` (активные, `per_page=100`), отбор `master = null` на клиенте, первые 20 + ссылка «Все сотрудники», свыше 100 — только ссылка, загрузка при первом раскрытии, ошибка с повтором — @frontend-coder — vitest хука и группы.
3. Параметр `focus` страницы сотрудников: `app/(main)/staff/useStaffUrlState.ts`, `page.tsx` — при наличии идентификатора открыть `StaffModal` редактирования, неизвестный/архивный игнорируется, очистка после закрытия — @frontend-coder — vitest.
4. Форма оплаты `RecordPaymentsTable.tsx`, `RecordMobileView.tsx`: `useActivePaymentMethods(locationId)` — `/api/v1/payment-methods/active?location_id=`; только методы локации записи; подпись «Метод оплаты»; пустой список — блокировка формы, администратору ссылка «Создать метод оплаты», мастеру просьба обратиться к администратору — @frontend-coder — vitest (заменяет `useActiveCashboxes.test.tsx`).
5. Быстрая запись `QuickRecordForm.tsx`: методы локации, по умолчанию `default_payment_method_id` локации, недоступный → первый по алфавиту с подсказкой; форма локации `locations/components/LocationModal.tsx`, `LocationsTable.tsx`: вместо «Кассы для быстрой записи» поле «Метод оплаты по умолчанию» (только методы, доступные в локации), ошибка 422 `DEFAULT_METHOD_UNAVAILABLE` на месте — @frontend-coder — vitest `LocationModal.test.tsx`.

### Required Docs

`docs/design-system.md` (Menubar, мобильная панель, мультиселект), `docs/domain-rules/accounts.md`, `docs/domain-rules/staff.md`, US-4, US-5, US-8, US-9.

### DoD

`pnpm vitest run` в `frontend/admin` зелёный по затронутым файлам; `pnpm tsc --noEmit` и `pnpm eslint` зелёные.

## Task 11: Web-кабинет — название метода

### Classification: small

- `frontend/web/app/lib/mappers/to-my-payment-vm.ts`, `model/view/my-payments.ts`, `ui/MyPaymentRow.tsx`: `cashboxName` → `paymentMethodName`, «Способ не указан» когда нет ни метода, ни `method`; тесты маппера, строки и фикстуры `__tests__/fixtures/cabinet.tsx` — vitest.

### Required Docs

`docs/domain-rules/payments.md`, спека «API и безопасность» (`/my/client/payments`).

### DoD

`pnpm vitest run` в `frontend/web` зелёный по затронутым файлам; `pnpm tsc --noEmit` зелёный.

## Task 12: Документы, конфигурация, приборка

### Classification: small

- `docs/domain-rules/`: `locations.md` (метод по умолчанию, связи методов), `staff.md` (параметр `focus`), `_overview.md` (термины «Счёт», «Метод оплаты»), `payments.md` (раздел «Проектируемый контракт #913» → действующий, раздел #850 → история), `accounts.md` (убрать абзац «до IMPL»); `docs/design-system.md` — состав меню; `backend/.env.example` — удалить `SHOP_PAYMENT_CASHBOX_ID`, `docs/domain-rules/certificates.md` и `shop.md` — метод онлайн-оплаты как настройка; grep по репозиторию (без `docs/plans`, `docs/specs`): `cashbox` и «касс» в коде и текстах интерфейса — 0 (кроме пользовательских данных и сидов-названий) — @docser.

### Required Docs

Все перечисленные файлы — этот task их и правит; форма — по соседним разделам тех же файлов.

### DoD

Ссылки в `docs/domain-rules` не ведут на `cashboxes.md`; grep чистый.

## Task 13: E2E, полный прогон, базлайны

### Classification: large

### Dispatch:

1. Обновление существующих E2E под новые адреса и тексты: `cashboxes-*.spec.ts` (4 файла), `cashbox-manual-operations`, `cashbox-payment-correction`, `mobile/record-payment-cashbox`, `admin-manages-payments`, `activity-details-modal`, `records-view`, `admin-certificates`, `art-points-865`; фабрики `e2e/fixtures/factories.ts` и `seed-reset.ts` — методы вместо касс — @frontend-coder — затронутые спеки зелёные.
2. Новые E2E по US-1…US-9 (`accounts-directory-and-history`, `payment-methods-two-methods-one-account`, `commission-schedule`, `quick-record-default-method`, `record-payment-method-by-location`, `client-sees-payment-methods`, `shop-online-method-setting`, `payments-journal-page`, `finance-menu-structure`, `staff-menu-group`), RED-GREEN-REFACTOR; `finance-menu-structure` и `staff-menu-group` — и компьютерное меню, и мобильная панель — @frontend-coder — 10 спеков зелёные.
3. Web: `frontend/web/e2e/cabinet-payments.spec.ts` под название метода — @frontend-coder — спек зелёный.
4. Полный прогон: `cd backend && uv run pytest`; `pnpm vitest run`, `pnpm tsc --noEmit`, `pnpm eslint`, `pnpm playwright test` в `frontend/admin`, `frontend/web`, `packages/api-client`; базлайны Playwright при расхождении — только через workflow `update-snapshots.yml` до CI — @tester — все наборы зелёные.

### Required Docs

`docs/domain-rules/accounts.md`, спека «User Scenarios», «Tests», «Visual Compliance Checks».

### DoD

E2E для сценариев 1–9 и 7а проходят (RED-GREEN-REFACTOR); полный pytest, vitest, tsc, eslint и оба e2e-набора зелёные; `bash scripts/visual-compliance-check.sh <url> docs/specs/2027-01-01-accounts-payment-methods-913-design.md /tmp/vc-out mobile` — exit 0.
