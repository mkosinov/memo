# План: #611 — одна учётка, две персоны (инверсия связей + аудитория в сессиях)

## Goal

Сотрудник подтверждает свой телефон в клиентском приложении и получает кабинет клиента без второй учётки: одна User-строка с уникальным телефоном несёт карточку Staff и карточку Client, каждая сессия хранит обязательную аудиторию (`staff`/`client`), гарды проверяют токен на совпадение аудитории, клиентская сторона перестаёт определяться `User.role=client`. Спека: `docs/specs/2026-11-19-shared-account-personas-611-design.md` (поведение, инварианты, миграция — там; план поведение не пересказывает).

## Architecture

Правки только в `backend`. Модель: ссылки на учётку переезжают с User на карточки (`staff.user_id`, `clients.user_id` — nullable unique FK restrict/no-action), `User.role` — nullable staff-роль (admin/master/NULL, значение client удаляется из `UserRole`), `sessions.audience` — обязательная колонка. Резолвер сессии принимает ожидаемую аудиторию от гарда и проверяет совпадение до любых записей (продление idle-окна, аудит-актор). Точки выдачи сессии (`AuthService.login`, финализатор клиентского входа OTP/звонка) передают аудиторию параметром. Миграция — серия Alembic-ревизий (preflight → expand+backfill → contract) под SQLite: шаги с NOT NULL/CHECK через batch_alter_table (batch-режим в `backend/alembic/env.py` уже включён), именованные ограничения таблиц users/staff/clients/sessions перед batch-пересозданием перечислить и восстановить. Конкурентная привязка карточки — существующий `begin_nested`-путь с перечитыванием после фиксации победителя.

## Tech Stack

Python 3.12 + FastAPI + SQLAlchemy (async, aiosqlite — SQLite), Alembic (render_as_batch), pytest (+asyncio), SQLAdmin. Тесты: pytest-интеграция (API-контракт), миграционные тесты на копии БД.

---

## Task 1: миграция и модели — user_id на карточках, audience, nullable role

### Classification: large

Файлы: `backend/src/models/user.py`, `backend/src/models/staff.py`, `backend/src/models/client.py`, `backend/src/models/enums.py`, `backend/src/auth/session.py`, `backend/src/models/__init__.py`, новая серия ревизий в `backend/alembic/versions/`, `backend/src/seed/seed.py`, тесты миграций (новый файл рядом с существующими миграционными тестами).

**Schema change:**

- `User`: удалить колонки `staff_id`, `client_id`; `role: Mapped[str | None]` (NULL = client-only). Телефон остаётся уникальным.
- `Staff.user_id: Mapped[str | None]` — nullable unique FK → `users.id`, ondelete restrict/no-action.
- `Client.user_id: Mapped[str | None]` — nullable unique FK → `users.id`, ondelete restrict/no-action.
- `Session.audience: Mapped[str]` — NOT NULL, CHECK `audience IN ('staff','client')`.
- `UserRole`: удалить `CLIENT` (остаются ADMIN/MASTER); role в БД — varchar, пересборки типа нет.
- Seed: все client-учётки создаются с role=NULL и клиентской связью через `clients.user_id`; staff-учётки — как сейчас + обратная связь на карточке.

**Ревизии (по одной на шаг, каждая с рабочим downgrade):**

1. Preflight-ревизия: остановка с диагностикой затронутых id, если встречены NULL/неизвестная `users.role`, дубли `users.staff_id`/`users.client_id`, непредставимые сочетания (role=client при заполненном users.staff_id). Миграция ничего не меняет до чистого preflight.
2. Expand: добавить nullable `sessions.audience`, `staff.user_id`, `clients.user_id` (FK + уникальные индексы) — обычными add-column, без batch.
3. Backfill: перенести `users.staff_id → staff.user_id`, `users.client_id → clients.user_id`; заполнить `sessions.audience` по роли User (client → 'client'; admin/master → 'staff').
4. Contract: batch-ревизии — `sessions.audience` NOT NULL + CHECK; `users.role` client → NULL и nullable; удаление `users.staff_id`/`users.client_id`. Перед каждым batch-пересозданием выписать именованные CHECK/UNIQUE пересоздаваемой таблицы и включить их в новый DDL.
5. Downgrade-граница: восстановление `users.staff_id`/`client_id` из обратных связей и role=client для User без staff-роли (только при сохранённой Client-связи); остановка с диагностикой при role=NULL без Client-связи или Staff-связи без staff-роли; удаление `sessions.audience`.

**Шаги:**

1. Записать RED-тесты миграций: upgrade на копии дев-БД (связи переехали, аудитории классифицированы, role=NULL у client-only, уникальности соблюдены); preflight останавливает каждое из 4 нарушений с диагностикой; downgrade до появления shared-account данных возвращает исходную схему.
2. Реализовать ревизии 1–5; прогнать upgrade/downgrade/upgrade на копии БД.
3. Обновить модели и enums; `python -m mypy backend/src/models` зелёный.
4. Обновить seed; `bash backend/scripts/recreate_dev_db.sh` пересоздаёт дев-БД без ошибок, `sqlite3` — новые колонки и уникальные индексы на месте.
5. GREEN миграционных тестов; коммит.

### Dispatch:

1. RED-тесты миграций (upgrade/preflight/downgrade) — @tester — RED-прогон на копии дев-БД.
2. Ревизии 1–2 (preflight + expand) — @backend-coder — preflight-тесты зелёные.
3. Ревизии 3–4 (backfill + contract/batch) — @backend-coder — upgrade-тесты зелёные.
4. Модели, enums, seed + downgrade-ревизия — @backend-coder — mypy моделей + recreate_dev_db + полный цикл upgrade/downgrade/upgrade.
5. Финальный прогон миграционных тестов и сценария 6 — @tester — GREEN.

### Required Docs

`docs/domain-rules/auth.md` (разделы «Хранение сессий», «Клиентская аутентификация»), `docs/domain-rules/clients.md` (связь с учёткой), `docs/domain-rules/staff.md` (мастер-якорь через карточку), `docs/domain-rules/_overview.md` (FK-матрица: conditional unlink/delete), спека §5.

DoD: тест сценария 6 (identity_links_and_session_audiences_migrate) зелёный (RED-GREEN-REFACTOR); upgrade/downgrade/upgrade на копии дев-БД без ошибок.

## Task 2: сессии — аудитория в выдаче, резолвере и гардах

### Classification: large

Файлы: `backend/src/auth/session.py` (`new_session`), `backend/src/auth/service.py` (`login`, `resolve`, logout/password-методы), `backend/src/auth/permissions.py` (`AuthedUser`, `require_client_session`, `require_any_session`, staff-гарды), `backend/src/usecases/client_login.py` (`finalize_client_login`), `backend/src/usecases/callcheck_login.py` (финализатор звонка), `backend/src/usecases/password_setup.py`, `backend/src/domain/deletion.py` (`archive_user`-отзыв), интеграционные тесты (новый файл матрицы сессий).

- Новый литерал аудитории `'staff' | 'client'` (enum в `auth/session.py` рядом с моделью); `new_session(user_id, audience)` — параметр обязательный; оба места выдачи передают его: парольный staff-вход — `'staff'`, финализатор клиентского входа (OTP и звонок сходятся в один) — `'client'`.
- `AuthedUser.audience` — поле принципала; `client_id`-поле принципала удаляется, клиентская принадлежность определяется связью User→Client (загружается join'ом в резолвере, без лишних запросов).
- `resolve(expected_audience)`: совпадение аудитории проверяется ДО продления idle-окна и ДО staging аудит-актора; несовпадение/чужой/неизвестный токен — None (401 AUTH_UNAUTHORIZED), без записей. Гарды передают ожидаемую аудиторию по имени cookie.
- `require_client_session`: убраны проверки `User.role == client`; требования — audience=client + активная User + связь с Client-карточкой. Staff-гарды: без изменений там, где контракту нужна staff-роль admin/master.
- Матрица отзыва (точные наборы): staff-вход — предъявленная staff-сессия; клиентский вход — ничего; logout — предъявленные токены по каждой пришедшей cookie; смена пароля — все, кроме текущей staff-сессии; установка пароля по ссылке и `archive_user` — все сессии.
- Парольный staff-вход: после удаления CLIENT из перечня ролей ветка `role == client` в `AuthService.login` мертва — предикат меняется на «User без staff-роли (role=NULL) получает AUTH_INVALID_CREDENTIALS», даже если у неё остался неожиданный password_hash.

**Шаги:**

1. RED: тесты матрицы отзыва (по операциям, обе аудитории одновременно), cross-cookie 401 без продления (проверка «idle-окно не сдвинулось» прямым чтением строки), гарды на совмещённой учётке (role=admin + client-сессия пускает в клиентский кабинет), отказ парольного входа client-only учётки с неожиданным password_hash.
2. Реализовать выдачу, резолвер, гарды; GREEN.
3. Коммит.

### Dispatch:

1. RED: матрица отзыва, cross-cookie без продления, гарды совмещённой учётки — @tester — RED-прогон.
2. Выдача сессий с аудиторией + резолвер `expected_audience` — @backend-coder — cross-cookie и продление-тесты зелёные.
3. Гарды, `AuthedUser.audience`, матрица отзыва — @backend-coder — матрица отзыва зелёная.
4. Прогон сценариев 2–3 и интеграционных тестов сессий — @tester — GREEN.

### Required Docs

`docs/domain-rules/auth.md` (жизненный цикл сессий, cookie), спека §3.2, §4 (инварианты 3–4).

DoD: e2e сценариев 2 (one_user_two_audience_sessions) и 3 (session_audience_mismatch_is_unauthorized) зелёные (RED-GREEN-REFACTOR); матрица отзыва §8 зелёная.

## Task 3: клиентский вход — повторное использование User, тихий пропуск, привязка карточек

### Classification: large

Файлы: `backend/src/usecases/otp_login.py`, `backend/src/usecases/client_login.py`, `backend/src/usecases/callcheck_login.py`, `backend/src/services/client.py`, тесты (сценарные + конкурентный).

- Тихий пропуск доставки: предикат в `otp_login` сокращается до «существующая неактивная User» — активный staff-телефон получает код; анти-энумерация (единый 202, тело/статус и время ответа для известного/неизвестного номера) покрывается тестом.
- `find_or_create_client_user`: повторное использование активной User по точному уникальному телефону (роль, password_hash, настройки, активная staff-сессия не трогаются); при отсутствии — создание role=NULL; вторая User-строка и слияние по имени/email невозможны (тест). Приоритет собственной карточки: если у повторно используемой User уже есть client-карточка, вход использует её — подбор по телефону выполняется только когда собственной карточки нет.
- Привязка карточки в `get_or_create_active_by_phone`: фильтр `user_id IS NULL` (связанные карточки не участвуют), стабильный порядок created_at ASC → id ASC, создание новой карточки при пустом подборе; связь другой User никогда не перезаписывается.
- Конкурентные подтверждения: `begin_nested`-путь расширяется на привязку карточки (не только создание User); проигравший после конфликта перечитывает Client по user_id и выпускает client-сессию на ту же карточку; код поглощает только успешная попытка. Именованный тест двух параллельных подтверждений.

**Шаги:**

1. RED: сценарии 1 (staff_phone_opens_client_persona), 4 (otp_request_has_uniform_202), 5 (active_client_only_user_can_reenter), 9 (client_card_binding_never_steals_linked_card), конкурентный тест и действующие лимиты попыток OTP (блокировка после превышения сохраняется).
2. Реализовать предикат, reuse, подбор; GREEN; коммит.

### Dispatch:

1. RED: сценарии 1/4/5/9 + именованный конкурентный тест + анти-энумерация с проверкой времени ответа — @tester — RED-прогон.
2. Тихий пропуск (только неактивные) + reuse User — @backend-coder — сценарии 4/5 зелёные.
3. Подбор карточки с фильтром связи + конкурентная привязка — @backend-coder — сценарии 1/9 и конкурентный тест зелёные.
4. Финальный прогон сценариев — @tester — GREEN.

### Required Docs

`docs/domain-rules/clients.md` (привязка, дубли телефонов карточек), `docs/domain-rules/auth.md` (анти-энумерация, тихий пропуск), спека §3.3, §4 (инварианты 1, 6–7).

DoD: e2e сценариев 1, 4, 5, 9 зелёные (RED-GREEN-REFACTOR); именованный конкурентный тест зелёный.

## Task 4: staff-учётка по телефону — повторное использование существующей User

### Classification: standard

Файлы: `backend/src/usecases/staff.py`, `backend/src/services/user.py`, тесты сценария создания.

- `create_staff_account`: при существующей User с тем же телефоном — повторное использование, если она не связана с другой Staff-карточкой: role=NULL → назначить staff-роль, password_hash не трогать, is_active и настройки не менять; существующая staff-роль сохраняется. Связь с другой Staff-карточкой → PHONE_TAKEN 422 без изменения связи и без второй User. Повторное сохранение той же связи идемпотентно. Скоуп операции не меняется (управление сотрудниками).

**Шаги:**

1. RED: reuse client-only User (роль назначена, пароль/настройки прежние), reuse staff-User (роль прежняя), PHONE_TAKEN на чужой связи, идемпотентность.
2. GREEN; коммит.

### Required Docs

`docs/domain-rules/staff.md` (создание учётки, master-якорь), спека §3.3 (последний пункт).

DoD: тесты создания staff-учётки зелёные; второй вход сотрудника в клиентское приложение после этого сценария покрыт сценарием 1 из Task 3.

## Task 5: потребители — схемы, скоуп мастера, кабинет, профиль, аудит, SQLAdmin

### Classification: standard

Файлы: `backend/src/schemas/user.py`, `backend/src/api/v1/users.py`, `backend/src/admin/setup.py`, `backend/src/auth/router.py` (otp_verify), `backend/src/api/v1/my_client.py` (клиентский кабинет), `backend/src/auth/scope.py` (master-якорь), `backend/src/services/profile.py`, `backend/src/services/audit_log.py`, `backend/src/api/v1/my_whoami.py` (только внутренняя сборка roles; контракт ответа заморожен); схемы с `User.role`: `backend/src/schemas/audit_log.py`, `backend/src/schemas/auth.py`, `backend/src/schemas/my.py`, `backend/src/schemas/staff.py`, `backend/src/schemas/user.py`.

### Dispatch:

1. Проекции ответов учёток — `@backend-coder` — `UserAccountResponse.staff_id` строится по обратной связи `Staff.user_id` (selectinload/join, без N+1); то же в `PATCH /users/{id}`; SQLAdmin `UserAdmin.column_list` — колонка карточки через relationship/projection. Проверка: тесты контракта ответов учётки.
2. Клиентский кабинет и профиль — `@backend-coder` — `my_client.py` переходит с `authed.client_id`/`users.client_id` на связь `Client.user_id` (принципал несёт аудиторию, карточка клиента ищется по user_id); `services/profile.py` читает staff-карточку через `Staff.user_id`. Проверка: тесты кабинета и профиля.
3. Master-якорь и ярлыки аудита — `@backend-coder` — `auth/scope.py` строит master-ключ через карточку Staff (`Staff.user_id` → `masters.staff_id`); `services/audit_log.py` заменяет join `User.staff_id == Staff.id` на обратную связь (обоих местах). Проверка: тесты мастер-скоупа и ярлыков автора.
4. Схемы, OTP-подстановка, /my — `@backend-coder` — 5 схем с `User.role`: nullable, только admin/master/null; `otp_verify` берёт имя через `Client.user_id`; внутренняя сборка roles в `/my` обновляется под аудиторию при замороженном контракте — регресс-тест «roles содержит client при client-сессии» на совмещённой учётке. Проверка: mypy + тесты /my.

### Required Docs

`docs/domain-rules/auth.md`, `docs/domain-rules/clients.md`, `docs/domain-rules/staff.md` (master-якорь через карточку), спека §3.1, §10 (обязательные точки изменения).

DoD: ответы учёток сохраняют внешнюю форму (staff_id в ответе не пропал), /my-контракт #584 не изменился при обновлённых внутренностях, мастер-скоуп и ярлыки аудита работают на обратных связях, mypy чист.

## Task 6: удаление и архивация — условный hard-delete, отзыв по аудиториям

### Classification: large

Файлы: `backend/src/domain/deletion.py`, `backend/src/usecases/staff.py` (архивация с archive_user), `backend/src/services/user.py`, тесты жизненного цикла карточек.

- Hard-delete Staff-карточки: снять `staff.user_id`, отозвать все staff-сессии User, снять staff-роль (клиентская связь, client-вход и client-сессии сохраняются).
- Hard-delete Client-карточки: снять `clients.user_id`; остальное — клиентские сессии сохраняются (архивация Client остаётся archive-proof).
- Hard-delete User при последней карточке — одна транзакция: очистить user_id карточки → удалить Sessions → UserProfile → UserSettings → (токены установки пароля умирают своим CASCADE; `audit_log.user_id` обнулить с сохранением записей) → User → карточка.
- `archive_user` при архивации Staff: деактивация User + отзыв всех сессий обеих аудиторий; выключенный флаг — прежний контракт. Клиентский доступ деактивированной User закрыт (гарды не резолвят неактивную; доставка кода — тихий пропуск).

**Шаги:**

1. RED: сценарий 7 (card_lifecycle_preserves_other_persona) + фрагменты матрицы (архивация/удаление при обеих связях, удаление последней карточки, archive_user на совмещённой учётке).
2. Реализовать; GREEN; коммит.

### Dispatch:

1. RED: сценарий 7 + lifecycle-фрагменты матрицы — @tester — RED-прогон.
2. Условный hard-delete Staff/Client + teardown последней карточки — @backend-coder — тесты удаления зелёные.
3. archive_user: деактивация + отзыв обеих аудиторий; отзыв staff-сессий при удалении Staff-карточки — @backend-coder — тесты архивации зелёные.
4. Финальный прогон — @tester — GREEN.

### Required Docs

`docs/domain-rules/deletion.md`, `docs/domain-rules/clients.md` (archive-proof), `docs/domain-rules/staff.md`, спека §3.4.

DoD: e2e сценария 7 зелёный (RED-GREEN-REFACTOR); проверки lifecycle §8 зелёные.

## Task 7: полная верификация backend

### Classification: standard

### Dispatch:

1. Статические гейты — `@backend-coder` — lint + mypy-ратчет на всём backend; миграционный прогон upgrade/downgrade/upgrade на свежей копии дев-БД. Проверка: обе команды exit 0.
2. Полный тестовый гон — `@tester` — pytest-сюита backend целиком (unit + интеграция + миграционные), включая новые файлы Tasks 1–6; повтор проблемных тестов не лечить таймаутами — искать корень. Проверка: полный гон зелёный.

### Required Docs

`docs/domain-rules/auth.md` (матрица отзыва — сверка), спека §8 (чек-лист проверок — пробежаться по каждому буллету: покрыт тестом или назван в отчёте).

DoD: полный гон зелёный; lint/mypy зелёные; каждый буллет §8 спеки имеет покрыющий тест.
