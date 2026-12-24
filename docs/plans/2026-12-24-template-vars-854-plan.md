# План: переменные шаблона подтверждения записи (#854)

## Goal

Реализовать спеку `docs/specs/2026-12-24-template-vars-854-design.md`: новое nullable-поле `payment` у локации (модель, миграция, схемы бэкенда и апи-клиента, форма в админке); снапшот `new_record` пополняется `seats`, `activity.date_line` («СЕГОДНЯ/ЗАВТРА, Четверг, 19 ноября» — считается при сборке снапшота), `service.tariffs` (активные тарифы услуги) и `location.payment`; фильтр `fmt_time`; белый список валидатора расширяется ровно на эти пути (цикл учится ходить по `service.tariffs`); лимит тела шаблона 16384 во всей цепочке; динамический снапшот предпросмотра; статичный блок-подсказка переменных у редактора шаблонов; починка скролла центральной колонки каркаса с автоскроллом к результату «Пробный рендер».

## Architecture

- **БД**: одна миграция Alembic — колонка `locations.payment` (Text, nullable, без server_default; прецедент `c1d3e5f7a9b1_add_is_public_to_locations.py`). Других схемных изменений нет: `seats` уже в `records`, тарифы уже связаны с услугой.
- **Снапшот/сборка**: `backend/src/usecases/record_snapshots.py` — новые поля + помощник русской даты (массивы-константы в том же модуле); `backend/src/notification/assembly.py` — белый список, правило цикла, фильтр `fmt_time`, `PREVIEW_SNAPSHOT` становится функцией с динамическим образцом («завтра 15:00»); лимит 16384 в `backend/src/schemas/notification_template.py`. Контракт повторной отправки не меняется (снапшот уже пересобирается в сценарии ручной отправки) — фиксируется тестом.
- **Контракты**: `backend/src/schemas/location.py` (поле в `LocationBase`, отдельно в `LocationPatch`), `packages/api-client/src/schemas.ts` (create/update/response); публичный сайт не трогается — публичный роут отвечает собственной минимальной `LocationPublicResponse`.
- **Фронт**: `app/(main)/layout.tsx` — вложенная обёртка контента с прокруткой (`flex-1 min-h-0 overflow-y-auto`; мобильная шапка остаётся снаружи обёртки); `templates/page.tsx` — подсказка (константа + указатель на валидатор), `maxLength` 16384, автоскролл к `notification-template-preview`; `locationFields.tsx` — запись «Оплата» (textarea, `testId="location-payment-input"`, после адреса).

## Tech Stack

Backend: FastAPI, Pydantic, SQLAlchemy async, Alembic, pytest. Frontend: TypeScript, zod (`@memo/api-client`), Next.js/React, TanStack Query, Playwright. Новых зависимостей нет.

## Соответствие сценариев спеки и задач

| Сценарий (User Scenarios спеки) | Задача | Проверка |
|---|---|---|
| US-1 полный шаблон сохраняется | 2, 3 | E2E `template-preview-save` (расширение) |
| US-2 автоскролл к результату | 3 | E2E `template-preview-save` |
| US-3 подсказка переменных | 3 | E2E `template-vars-hint` |
| US-4 оплата локации | 1 | E2E формы локации (новый спек) |
| US-5 клиент получает текст с новыми полями | 2 | pytest: снапшот, сборка, воркер |
| US-6 повторная отправка старой записи | 2 | pytest: сценарий ручной отправки |

## Task 1: Поле payment — вертикаль локации (бэкенд + апи-клиент + админка + E2E US-4)

### Classification: standard

### Dispatch:

1. Модель и миграция: `backend/src/models/location.py` — `payment: str | None`, `Text`, nullable (рядом с `address`/`description`); миграция Alembic одной колонкой (образец `backend/alembic/versions/c1d3e5f7a9b1_add_is_public_to_locations.py`, внизгрейд — удаление колонки); сид не меняется (поле остаётся NULL); тест миграции по образцу `backend/tests/test_migration_location_short_title.py` — @backend-coder — pytest: миграция вверх/вниз, колонка nullable.
2. Схемы и тесты: `backend/src/schemas/location.py` — `payment` в `LocationBase` (наследуют `LocationCreate`/`LocationUpdate`/`LocationResponse`) и явно в `LocationPatch` (`extra="forbid"`); тесты `backend/tests/test_schemas_location.py`, `backend/tests/test_api_locations.py`: roundtrip create/update/patch/response, очистка поля пустой строкой сохраняется как пустая строка (не NULL) — @backend-coder — pytest: оба файла зелёные.
3. Контракт фронтенда и форма: `packages/api-client/src/schemas.ts` — `payment` в `LocationCreateSchema`/`LocationUpdateSchema`/`LocationResponseSchema`; `frontend/admin/app/(main)/locations/components/locationFields.tsx` — запись textarea с меткой «Оплата», `testId="location-payment-input"`, позиция после «Адреса» (FieldRenderer не меняется) — @frontend-coder — vitest/tsc админки зелёные.
4. E2E сценария 4: `frontend/admin/e2e/locations-payment.spec.ts` (новый): открыть карточку локации, заполнить «Оплата», сохранить, переоткрыть — значение на месте; очистить, сохранить, переоткрыть — пусто; мобильный прогон не требуется (модалка desktop) — @tester — pytest/vitest пунктов 1–3 зелёные; E2E сценария 4 зелёный.

### Required Docs

`docs/domain-rules/locations.md` (строка про `payment`: текст оплаты для уведомлений, не публикуется на сайт), спека §«Локация payment».

### DoD

E2E test for scenario 4 passes (RED-GREEN-REFACTOR); pytest схем/API/миграции и vitest/tsc админки зелёные.

## Task 2: Снапшот, дата словами, fmt_time, белый список, лимит (US-5, US-6)

### Classification: standard

### Dispatch:

1. Снапшот и дата словами: `backend/src/usecases/record_snapshots.py` — помощник `date_line` (русские дни недели/месяцы массивами-константами в модуле; правила спеки: точка отсчёта — бизнес-дата сборки, сравнение по календарной дате `activity.start`, `start` отсутствует → `None`, прошедшая дата без префикса); новые поля: корневой `seats` (`Record.seats`), `activity.date_line`, `service.tariffs` (только `{title, price}` по `is_active.is_(True)`, `order_by(Tariff.created_at, Tariff.id)`), `location.payment`; тесты `backend/tests/usecases/test_record_snapshots.py`: все новые поля, только активные тарифы и порядок, СЕГОДНЯ/ЗАВТРА/обычная/None (текущее время фиксируется monkeypatch источника «сейчас») — @backend-coder — pytest: файл зелёный.
2. Валидатор и предпросмотр: `backend/src/notification/assembly.py` — `_PATHS`: `service`+`tariffs`, `location`+`payment`, `activity`+`date_line`; `_SCALARS`+`seats`; правило `For`: итератор — `tariffs` или `service.tariffs` (лимит 1 цикл, локальные `title`/`price` — как были); фильтр `fmt_time` (`%H:%M`, без аргументов) рядом с `fmt_dt`/`money` с регистрацией в `_build_environment`; `PREVIEW_SNAPSHOT` → функция динамического образца (занятие «завтра 15:00» бизнес-времени, `date_line` тем же помощником с «ЗАВТРА», `seats: 1`, две строки `service.tariffs`, `location.payment`); `backend/src/schemas/notification_template.py` — `max_length` 4096 → 16384 у превью-запроса и записи; тесты `backend/tests/test_notification_assembly.py`, `backend/tests/test_notification_592_templates.py`: новые пути пропускаются, старые запреты держатся (аргументы фильтров, `elif`, второй цикл, чужие корни), цикл по `service.tariffs`, пустой список тарифов не печатает строк, `{% if service.tariffs %}` работает, `fmt_time` и его ошибка на непарсимом, обращение к вложенному пути при отсутствующем объекте (`location.payment`/`service.tariffs` при `location`/`service` = `None`) — ошибка сборки, «None» не печатается для пустой оплаты с `{% if %}` — @backend-coder — pytest: оба файла зелёные.
3. Сквозные проверки: `backend/tests/test_notification_worker.py`/`test_notification_delivery.py` — сборка полного текста подтверждения на новом снапшоте (US-5: дата словами, число гостей, строки прайс-листа, оплата); `backend/tests/test_notification_scenarios.py` — тест ручной повторной отправки (US-6): снапшот пересобирается, `date_line` свежая (фиксируется источник «сейчас»), новые поля в тексте — @tester — pytest: перечисленные файлы + вся семья уведомлений зелёные.

### Required Docs

`docs/domain-rules/notification.md` (строка-указатель: перечень переменных — в валидаторе `src/notification/assembly.py` и спеке #854; список в доменных правилах не дублируется), спека §«Белый список и грамматика», §«Снапшот».

### DoD

Backend-тесты сценариев 5 и 6 проходят (RED-GREEN-REFACTOR); семья уведомлений pytest зелёная.

## Task 3: Страница шаблонов и каркас — подсказка, скролл, лимит (US-1, US-2, US-3) — после Task 2

### Classification: standard

### Dispatch:

1. Каркас и страница: `frontend/admin/app/(main)/layout.tsx` — вложенная обёртка вокруг контента центральной колонки `flex-1 min-h-0 overflow-y-auto` (MobileHeader и Menubar снаружи обёртки; десктопная вёрстка не меняется); `frontend/admin/app/(main)/notifications/templates/page.tsx` — блок-подсказка под textarea (`data-testid="notification-template-vars"`; содержимое — константа из спеки §«Подсказка»: все переменные, фильтры, строка про `<b>`-разметку; комментарий-указатель на валидатор), `maxLength` textarea → 16384, `ref` на блок предпросмотра + `scrollIntoView` после успешного «Пробный рендер» — @frontend-coder — vitest/tsc админки зелёные.
2. E2E: `frontend/admin/e2e/notification-592-templates.spec.ts` — расширить `template-preview-save`: сохранить телеграм-шаблон с целевым текстом из спеки (утверждения по подстрокам результата: дата словами, строка прайс-листа, оплата — US-1); после клика «Пробный рендер» блок предпросмотра в видимой области и шапка на месте (US-2); новый тест `template-vars-hint`: открыть форму — подсказка видна, содержит `client.name` и `fmt_time` (US-3); мобильный спек `e2e/mobile/notification-592-templates.spec.ts` остаётся зелёным — @tester — E2E-прогон обоих спеков зелёный; визуальный чек-лист спеки (6 пунктов) выполним.

### Required Docs

Спека §«Подсказка переменных», §«Фикс скролла», §«Visual Compliance Checks»; дизайн-паттерн страницы шаблонов (страница — Tailwind-исключение админки, блок в её стиле).

### DoD

E2E tests for scenarios 1–3 pass (RED-GREEN-REFACTOR); полный набор E2E админки — зелёный щит на PR (каркас затрагивает все страницы).
