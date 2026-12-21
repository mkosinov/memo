# #817 — план получателей оповещений (клиент / мастер / администратор)

**Goal:** разворачивать событие `new_record` в доставку каждому получателю по матрице владельца: клиент (онлайн-запись всегда, запись сотрудником — по галочке; телефон и согласие), мастер записи (телефон его учётной записи), администраторы (только при онлайн-записи, телефон учётной записи с ролью admin); получатель виден в журнале, подписи пропусков совпадают с бэкендом, шаблоны — по одному на роль.

**Architecture:** обработчик `handle_new_record` становится атомарным веером в одной транзакции (шаблоны всех кодов до вставок, постановка в очередь после общего коммита); коды задач `new_record_client/master/admin`, авторитетный признак получателя — `recipient_type` (+ `staff_id`). Адрес замораживается по ADR 014, дедупликация — функциональный уникальный индекс `UNIQUE(event_id, scenario, COALESCE(staff_id,''))` с зеркальной проверкой в коде и совпадением со старым кодом `new_record`. Поиск шаблона — 4 яруса (скоупленный дефолт + глобальная страховка для `manual_send` в цепочке каналов). Ручной повтор наследует получателя источника и переразрешает адрес живо. Воркер, контракт канала, квитанции #591 и лимиты не меняются; payload воркера не расширяется.

**Tech Stack:** Python/FastAPI, SQLAlchemy, Alembic, pytest; Next.js/React, TanStack Query, `packages/api-client`/Zod, Playwright. Обязательные документы: [спецификация #817](../specs/2026-12-21-notification-recipients-817-design.md), [правила уведомлений](../domain-rules/notification.md), [правила записей](../domain-rules/records.md).

**Граница:** новых флагов и переменных нет; `/send`, контракт `Channel`, статусы и квитанции не меняются; новые доменные события и согласия сотрудников не вводятся. Доменные правила `records.md`/`notification.md` обновлены и запушены вместе со спецификацией (ревизия 2, коммит `1c4e89f5`) — отдельных задач на них в плане нет.

## Task 1: Миграция получателя и шаблонов

- **Класс:** standard. **User Scenarios:** база для US-1–US-7.
- **Required Docs:** спецификация #817: «Данные и миграция», «Шаблоны»; `backend/src/notification/models.py`; `backend/alembic/versions/` (миграция #580 с текущим индексом корней, переименование #591); `backend/src/models/enums.py`; `backend/tests/test_notification_models.py` (или ближайший тест моделей).
- Новая ревизия Alembic: `notification_tasks` — колонка `recipient_type String(20) NOT NULL` с `server_default='client'` и CHECK-ограничением на три значения (`client|master|admin`; batch_alter_table пересоздаёт таблицу и заполняет старые строки), колонка `staff_id String(36) NULL, FK → staff.id ON DELETE SET NULL`; старый частичный индекс корней `(event_id, scenario)` удаляется, создаётся рукописный функциональный `UNIQUE(event_id, scenario, COALESCE(staff_id,'')) WHERE parent_task_id IS NULL AND scenario <> 'manual_send'` (SQLite-прецедент рукописных индексов — `ix_records_activity_id_status`).
- В той же ревизии `notification_templates`: вставка 3 дефолтных строк (`event_type` = `new_record_client|new_record_master|new_record_admin`, `channel=NULL`, `is_default=1`) с текстами из спецификации §Шаблоны; копирование существующих недефолтных строк `new_record` (канальные и универсальные) в эквивалентные строки `new_record_client` с сохранением `channel`/`title`/`body` и `is_default=0`. Строки старого кода `new_record` остаются.
- В коде: StrEnum получателя в `enums.py`, поля `recipient_type`/`staff_id` на модели `NotificationTask` (уровень ORM; значения по умолчанию не ломают существующие конструкторы задач).
- Проверка миграции: подъём на копии дев-базы (`recreate_dev_db.sh` → `seed.py` — рецепт [memo-db-seed-pipeline]), обратный downgrade без потерь, старые строки получают `recipient_type='client'`.
- **Готово:** миграция вверх/вниз зелёная на копии дев-базы; CHECK и функциональный индекс видны в схеме; 4 дефолтные строки существуют, настроенные тексты клиента дублируются под новый код; ORM-модель принимает новые поля, существующие тесты моделей зелёные.

## Task 2: Атомарный веер обработчика и 4-ярусный поиск шаблона

- **Класс:** standard. **User Scenarios:** US-1, US-2, US-3, US-4, US-5 (серверная механика; E2E сценариев — Task 6).
- **Required Docs:** спецификация #817: «Матрица получателей», «Сценарная механика», «Шаблоны»; `backend/src/notification/scenarios.py`; `backend/src/notification/render.py`; `backend/src/models/{record,staff,master,activity,user}.py`; `backend/tests/test_notification_scenarios.py`; [правила уведомлений](../domain-rules/notification.md) «Сценарий «новая запись» — получатели».
- Переписать `handle_new_record` веером: разрешение записи (удалена до обработки — событие без задач, как сегодня) → клиентская задача (шлюз `notify_off` только для `source=staff`, далее `no_recipient` → `no_consent` → `past_event`) → мастерская (`activity.master_id` → `staff` → учётка: неактивна/нет учётки/пустой телефон — `no_recipient`, далее `past_event`) → административные при `record.source == RecordSource.SITE` (запрос активных карточек с ролью `admin` у учётки: задача на каждую карточку — в очередь или `no_recipient` на неё; карточек нет — один пропуск без привязки). Пропуск-задачи несут `recipient_type`, `client_id` записи и известный `staff_id`.
- Атомарность: шаблоны всех кодов ищутся до вставок; `RenderError` до любых вставок откатывает веер целиком (гроссбух попыток события владеет ошибкой, как сегодня); все задачи — одна транзакция; `enqueue_task` по каждой `queued`-задаче после общего коммита.
- Идемпотентность: перед каждой вставкой проверка существования по `(event_id, код сценария, COALESCE(staff_id,''))`; клиентская ветка дополнительно совпадает с корнями старого кода `new_record`.
- `find_template` — 4 яруса: `(event_type, channel)` → `(event_type, NULL)` → `(event_type, is_default)` → глобальный `is_default` (детерминизм `(created_at, id)` внутри яруса сохраняется).
- Юнит-матрица: обе ветки источника для клиента (галочка вкл/выкл, сайт-обход, нет телефона, нет согласия, прошедшее); мастер (есть/нет учётки/телефона, неактивен, активности нет); админ (`site`/`staff`, несколько карточек, ни одной, карточка без телефона); прошедшее событие у всех ролей; откат веера при нехватке шаблона одного из кодов; идемпотентность повторной выдачи, включая событие со старым кодом; постановка в очередь строго после коммита.
- **Готово:** юнит-матрица матрицы получателей зелёная; поведение задач и пропусков соответствует таблице спецификации; дубль не создаётся ни повторной выдачей, ни границей развёртывания; сбой шаблона не оставляет частичного веера; E2E сценариев 1–5 (Task 6) проходят (RED-GREEN-REFACTOR).

## Task 3: Ручной повтор по получателю

- **Класс:** small. **User Scenarios:** US-7 (серверная механика; E2E — Task 6).
- **Required Docs:** спецификация #817: «Журнал доставок, API и ручной повтор»; `backend/src/notification/scenarios.py` (`_create_manual_root`, `_new_queued_task`); `backend/tests/test_notification_manual_resend.py`; [правила уведомлений](../domain-rules/notification.md) «Ручная повторная отправка».
- Переработать `_new_queued_task` в по-лучательскую: корень-повтор наследует `recipient_type`/`client_id`/`staff_id` источника; адрес переразрешается живо по типу (клиент — телефон клиента; мастер/администратор — телефон пользователя карточки; исчез — `NOTIFICATION_RESEND_NO_RECIPIENT`); шаблон ищется по коду сценария источника; сценарий корня остаётся `manual_send` (вне индекса).
- Юнит-проверки: повтор клиентской/мастерской/административной доставки; повтор источника старого кода `new_record` (шаблон ищется по старому коду); исчезнувший получатель каждого типа; правила «пропуск и цепочка в работе повтору не подлежат» не смягчаются.
- **Готово:** повтор каждой роли уходит её получателю по текущему телефону; коды ошибок #486 сохранены; E2E сценария 7 (Task 6) проходит (RED-GREEN-REFACTOR).

## Task 4: Получатель в журнале и API

- **Класс:** standard. **User Scenarios:** US-6 (E2E — Task 6). Затрагивает >5 файлов.
- **Required Docs:** спецификация #817: «Журнал доставок, API и ручной повтор», «Visual Compliance Checks»; `backend/src/notification/deliveries.py`; `backend/src/api/v1/notifications.py`; `backend/src/schemas/notification.py` (или ближайшая схема ответов); `packages/api-client/src/schemas.ts`; `frontend/admin/app/(main)/notifications/deliveries/page.tsx`; `backend/tests/test_notification_486_api.py`; [правила уведомлений](../domain-rules/notification.md).
- Бэкенд: выборки журнала дополняются присоединением `staff` по `staff_id`; каждая строка несёт `recipient: {type, name}` — `client` + имя клиента, `master`/`admin` + «Фамилия Имя» карточки (композит как в снимке), у пропусков без карточки имя пустое; существующее поле `client` остаётся контекстом записи. Схема ответа `backend/src/schemas/notification_delivery.py` и api-client (Zod-схемы, типы) расширяются полем `recipient`; старые строки (`recipient_type='client'`) читаются без изменений.
- Экран: колонка «Получатель» (тип + имя) в таблице доставок с русской картой типов — `client` «Клиент», `master` «Мастер», `admin` «Администратор»; карта подписей причин пропуска переводится на фактические значения бэкенда: `notify_off` «Оповещения выключены», `no_recipient` «Нет получателя», `no_consent` «Нет согласия», `past_event` «Событие в прошлом» (сейчас ключи `consent_disabled`/`record_disabled`/`no_address`/`disabled`/`template_missing` не совпадают ни с одним значением).
- Проверки: юнит проекции (все три роли + пропуски), контрактный тест API (поле в списке и деталях, старые строки), тест Zod-схем, компонентный тест колонки и подписей.
- **Готово:** в списке и деталях виден получатель каждой доставки; подписи пропусков совпадают со значениями бэкенда; старые строки читаются без регрессии; E2E сценария 6 (Task 6) проходит (RED-GREEN-REFACTOR).

### Dispatch:

1. `@executor backend`: присоединение `staff`, `recipient` в проекции, схеме ответа и контрастные тесты.
2. `@executor frontend`: Zod-схемы/типы api-client и колонка «Получатель» с картой подписей на экране; согласовать форму поля с первым исполнителем.
3. `@tester`: контрактная матрица API, компонентные тесты, регрессия старых строк.

## Task 5: Шаблоны — контракт и экран четырёх кодов событий

- **Класс:** standard. **User Scenarios:** US-6 (частично; E2E — Task 6). Затрагивает >5 файлов.
- **Required Docs:** спецификация #817: «Шаблоны», «Visual Compliance Checks»; `backend/src/schemas/notification_template.py`; `backend/src/api/v1/notifications.py`; `frontend/admin/app/(main)/notifications/templates/page.tsx`; `packages/api-client/src/schemas.ts`; `packages/api-client/src/notification-templates.test.ts`; `backend/tests/test_notification_592_templates.py`.
- Бэкенд-контракт: `Literal["new_record"]` в `backend/src/schemas/notification_template.py` расширяется до 4 кодов в обеих точках — параметр фильтра `event` и поле `event_type` шаблона (без этого создание/превью/фильтр новых кодов дают 422); API и превью работают по выбранному коду без прочих изменений.
- Экран и клиент: селектор события в форме, фильтр события и подпись в строке таблицы переводятся на карту 4 кодов: `new_record` «Новая запись», `new_record_client` «Новая запись — клиенту», `new_record_master` «Новая запись — мастеру», `new_record_admin` «Новая запись — администратору» (сейчас подпись захардкожена); Literal `event_type` в Zod-схемах расширяется до 4 значений; защита дефолтов работает без изменений.
- **Готово:** бэкенд принимает 4 кода на создание/превью/фильтр, фильтр, форма и таблица показывают 4 варианта с русскими подписями; тесты схем обеих сторон зелёные; существующие проверки шаблонного экрана не регрессируют; E2E сценария 6 (Task 6) проходит (RED-GREEN-REFACTOR).

### Dispatch:

1. `@executor backend`: расширение Literal в схемах шаблонов и контрактные тесты API (создание/превью/фильтр всех 4 кодов).
2. `@executor frontend`: Zod-схемы и экран (форма/фильтр/подпись из карты кодов); согласовать перечень кодов с первым исполнителем.
3. `@tester`: контрактная матрица API и компонентные тесты экрана.

## Task 6: E2E сценарии и подготовка IMPL PR

- **Класс:** large. **User Scenarios:** US-1–US-7. Полная верификация.
- **Required Docs:** спецификация #817: «User Scenarios», «Visual Compliance Checks», «Риски»; `frontend/admin/e2e/notification-486-deliveries.spec.ts`; `frontend/admin/e2e/notification-s6-mock-delivery.spec.ts`; `frontend/admin/e2e/notification-s1-enabled-stack.spec.ts`; `scripts/e2e-shard-start.sh`; `.agents/skills/impl-phase/SKILL.md`.
- Именованные E2E: `recipients-site-booking` (US-1: три доставки с типами получателей), `recipients-staff-with-flag` (US-2), `recipients-staff-without-flag` (US-3), `recipients-master-no-address` (US-4), `recipients-client-consent-off` (US-5), `recipients-journal-recipient-and-skip-labels` (US-6), `recipients-manual-resend-per-recipient` (US-7). Сидирование записей/сотрудников/учёток управляемыми данными; конвейер через mock-канал (приоритет CI), реальные отправки исключены; журнал проверяется через API/БД и экран; desktop и mobile для визуальных проверок; парсер визуального чек-листа; регрессия #486/#592.
- PR содержит только #817 и ссылается на утверждённые спеку/план; полный suite/e2e выполняется CI по PR; красный CI диагностируется до зелёного. Merge — только после exit 0 `gh pr checks --watch`, затем `gh pr merge <PR> --squash --delete-branch`.
- **Готово:** 7 E2E и целевые регрессии воспроизводимы, визуальные проверки прошли, PR/CI зелёные, только после этого issue/board отражают результат IMPL.

### Dispatch:

1. `@tester`: E2E US-1–US-3 (веер по веткам источника) и US-4–US-5 (пропуски) с сидами и mock-каналом.
2. `@tester`: E2E US-6–US-7 (колонка получателя, подписи, повтор) + desktop/mobile визуальные проверки и парсер чек-листа.
3. `@tester`: полный suite/e2e — владелец подтверждения зелёного CI по PR и диагностики красных проверок до зелёного результата.
4. `@executor`: интеграция результатов, регрессии #486/#592, область PR и подготовка.
5. `@impl-host`: по скиллу impl-phase — в zcode-сессии `.zcode/skills/impl-phase/SKILL.md`, в Codex-задаче `.agents/skills/impl-phase/SKILL.md` — после подтверждения `@tester` о зелёном CI выполнить merge gate (`gh pr checks --watch` → exit 0 → squash). Контейнерный `@manager` в этой host-задаче не участвует.
