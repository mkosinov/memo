# Разведка по #809 «Мастерский вид» — живое состояние кода (worktree fc11/memo, merge #808)

Дата разведки: 2026-12-18. Скаут: Explore (бэкенд-зона). Сырой отчёт скаута, дословно.

## 1. Аккаунты, роли, аутентификация

- `backend/src/models/user.py` — модель `User` (таблица `users`): уникальный `phone`, nullable `password_hash` (#348: NULL = пароль ещё не задан), nullable `role` (#611: NULL = клиент-only персона; клиент — НЕ значение роли), `staff_card` — viewonly-проекция связи `staff.user_id`. Миграции: `backend/alembic/versions/b5d62c8260ba_611_persona_expand.py`, `d8a6f0c4e2b9_611_persona_contract.py`, база — `4af69d9eff31_initial_schema_with_all_base_tables.py`.
- `backend/src/models/enums.py` — `UserRole` содержит ровно два значения: `ADMIN = "admin"`, `MASTER = "master"`. **Роль master существует.**
- Привязка роли к аккаунту — строковая колонка `User.role`; пишется только сценариями сотрудников: `backend/src/services/user.py` (`create_staff_account`, `set_role_by_staff`, `clear_role`) + `resolve_account_role` (explicit role → шаблон по системным должностям `admin`>`master` → фолбэк «есть мастер-секция ⇒ master»). RBAC в БД нет.
- Как бэкенд узнаёт роль на каждом запросе: **opaque cookie-сессии, не JWT**. `backend/src/auth/session.py` — модель `Session` с `audience ∈ {staff, client}`; `backend/src/auth/service.py` — `login` (phone+password → всегда STAFF-аудience, строки 548–602: мастер-роль проходит тот же вход) и `resolve` (аудience-проверка + `_to_authed` собирает `permissions` из `ROLE_PERMISSIONS[role]`).
- `backend/src/auth/permissions.py` — матрица `ROLE_PERMISSIONS` (admin = `{"*"}`; master = большой набор read+write, включая `records:write`, `visits:write`, `payments:write`, `photos:write`, `clients:write`), guard-и `require_session` / `require_permission(perm)` / `require_admin`, `AuthedUser{ id, phone, role, staff_id, permissions, audience }`, cookie `memo_staff_session`. Вход с ролью master в админку **работает уже сегодня** (login → staff-сессия → матрица master).
- `backend/src/auth/scope.py` — серверный «скоуп мастера» #263: `ScopeContext.master_key` (admin → `None` = без фильтра; master с masters-строкой → `masters.staff_id`; master без строки → сентинел `EMPTY_SCOPE_KEY`), зависимости `get_scope` / `get_optional_scope`, `mask_phone`.

## 2. Модель сотрудников и связь занятие→мастер

- `backend/src/models/staff.py` — `Staff` (бывшая таблица `masters`, #266): карточка сотрудника, nullable unique `user_id` (обратная ссылка на учётку), M2M `positions` и `specialties`.
- `backend/src/models/master.py` — `Master` — расширение 1:0..1 («мастер-секция», сторона расписания): `staff_id` = PK и FK → `staff.id` ON DELETE CASCADE, `color`, `is_active` (флаг распределения, независим от архивa человека).
- `backend/src/models/position.py` — `Position` + `staff_positions` M2M; встроенные должности с фиксированными id `master`/`admin` (`is_system=True`), «зарплатный словарь», на доступ не влияет.
- `backend/src/models/activity.py` — занятие (`activities`) ссылается на мастера колонкой `master_id` → FK **`masters.staff_id`** (имя колонки сохранено после #266). Именно это значение возвращает `scope.master_key` — фильтры «своего» расписания — простые equality.
- Мигация реструктуризации: `backend/alembic/versions/e5f7a9c3b1d8_staff_restructuring_masters_to_staff.py`.
- **#672 (должности на чистом проде) — актуально:** миграция вставляет built-in должности ТОЛЬКО если есть строки staff (перенос данных); на пустой установке словарь остаётся пустым — данные свежего стека «принадлежат» сиду. `backend/src/seed/seed.py::_seed_masters` (строки 428–430) создаёт `Position(master/admin/smm)` при каждом сиде, а `seed_staff_users` (демо-аккаунты admin/master с паролями) guarded `ENV != production` (строки 1209–1210). Т.е. чистый прод, поднятый `alembic upgrade head` без сидa, получает пустой словарь должностей — шаблон ролей по должностям там не сработает; остаются explicit `role` в теле и фолбэк «мастер-секция ⇒ master». Валидация набора должностей: `backend/src/services/staff.py::replace_positions` → `_validate_position_ids` (неизвестный id → 422).

## 3. Существующий /my (ADR-015) — что живо в коде

- ADR: `docs/decisions/015-api-url-audience-namespaces.md` (параграфы `/my`, `/my/{role}`).
- `GET /api/v1/my` («кто я»): `backend/src/api/v1/my_whoami.py` + guard `require_any_session` в `permissions.py` (оба cookie, список ролей staff+client, пустой список → 401).
- **`/api/v1/my/master` сегодня обслуживает ТОЛЬКО профиль**: `backend/src/api/v1/my.py` — фабрика `_branch_router` монтирует ОДИН роутер на два статических префикса (`/my/master`, `/my/admin`) с guard-ами `require_master_branch` (роль master **или** наличие мастер-секции) / `require_admin_branch` (роль admin) из `permissions.py`. Роуты: `GET ""` (профиль+права+master-секция), `PUT ""`, `POST /avatar`. Расписания/записей там НЕТ.
- `/api/v1/my/client*`: `backend/src/api/v1/my_client.py` — клиентская персона: профиль, `GET /client/records` (свои записи клиента), photos, payments, создание записей.
- Настройки по веткам: `backend/src/api/v1/user_settings.py` → `/api/v1/my/{master|admin|client}/settings` (guard = branch guard). Регистрация: `backend/src/main.py` строки 287–313.
- **Вывод по #584:** ADR-015 реализован, `/my`-поверхность жива; «мастерских» данных (расписание/записи) она не отдаёт — это и есть ниша #809.

## 4. Read API расписания (activities)

- `backend/src/api/v1/activities.py`:
  - `GET /api/v1/activities` — guard `activities:read`; фильтры `ActivityListParams` (page/per_page, `id[]`, `date_from`/`date_to`, `q`, `service_id`) **плюс серверный скоуп** `scope.master_key → master_id=` (`service.list(..., master_id=scope.master_key)`); occupied считается bulk (`sum_active_seats_bulk`).
  - `GET /api/v1/activities/{id}` — `service.get_scoped(..., master_key=...)`: чужое/несуществующее → 404 `ACTIVITY_NOT_FOUND` (неразличимо).
  - Фильтра по location и по статусу в списке activities НЕТ (location есть только в фильтрах записей).
- Сервис: `backend/src/services/activity.py` — `ActivityService.list` (equality-фильтры → день-диапазон → service_id → q) и `get_scoped` (scope сворачивается в один запрос, «404-fast-path»).
- Анонимное расписание сайта: `GET /api/v1/public/activities` — `backend/src/api/v1/public.py` (отдельная схема `ActivityPublicResponse`, ADR-015).

## 5. Read API записей (bookings)

- `backend/src/api/v1/records.py` — guard `records:read`:
  - `GET /api/v1/records` — `RecordService.list(params, master_key=scope.master_key)` (scope через `get_scope`);
  - `GET /api/v1/records/view` — табличный композит `list_records_view` (свободная функция, ADR 007), тот же scope;
  - `GET /api/v1/records/{id}` — `get_scoped`, чужая запись → 404.
- Параметры: `backend/src/schemas/record.py::RecordListParams` — `id[]`, `client_id`, `activity_id`, `date_from`/`date_to`, `location_id`, `service_id`, `master_id`, `status` (VisitStatus), sort/pagination. Т.е. **«записи по занятию» и «по мастеру» и «по диапазону» уже фильтруются**, включая per-event листинг через `?activity_id=`.
- Скоуп: `backend/src/services/record.py::_build_list_stmt` — JOIN на `activities` и `Activity.master_id == master_key` конъюнктивно с клиентским `params.master_id` (чужой фильтр ⇒ пустой результат, не чужие строки); строки 417–430 — тот же fold в view-сборщике. Репозиторий (`backend/src/repositories/record.py`) — только bulk-команды тегов/удалений, выборки живут в сервисе.

## 6. Мутации и где жить «мастер не может редактировать»

- Занятия: `POST/PUT/PATCH/DELETE /api/v1/activities*` + `POST /copy-week` — guard `activities:write` + `verify_fetch_metadata`; **`activities:write` в матрице master отсутствует ⇒ мастер уже сегодня получает 403** на любое редактирование занятия (`backend/src/auth/permissions.py`).
- Записи: `POST/PUT/PATCH/DELETE /api/v1/records*` — guard `records:write`, а он **у master ЕСТЬ** (наследие #263): мастер сегодня может создавать записи на СВОИХ занятиях (`_activity_scoped_or_404` в `records.py`, строки 154–176) и править/удалять только свои (scope 404). Аналогично visits/visitors/payments/photos — write-токены с серверным сужением.
- Прецедент «запретить ролью поверх токена»: `require_admin` поверх `clients:write` в `backend/src/api/v1/clients.py` (строки 64–73) и router-level `require_admin` в `users.py`.
- Слоистая вертикаль (endpoint → service → repo, «разный контракт = разный эндпоинт» — правило из `docs/specs/2026-10-22-web-client-cabinet-read-design.md`, строка 23): «нельзя редактировать» естественнее всего живёт (а) в матрице `ROLE_PERMISSIONS` (канон: docs/domain-rules/auth.md — «Adding a role or permission = editing that one file»), либо (б) как `require_admin`-пины на мутационных роутах; scope-сужение — уже в `auth/scope.py` + `get_scoped` сервисов.

## 7. Создание мастер-аккаунта администратором (переиспользовать, не перепроектировать)

- `POST /api/v1/staff` (guard `staff:write`): `backend/src/api/v1/staff.py`; тело — `StaffCreate` с create-only блоком `create_user: {phone, role?}` (`backend/src/schemas/staff.py`, `CreateUserSection`) и опциональной master-секцией + `position_ids`.
- Сценарий: `backend/src/usecases/staff.py::create_staff` (строки ~190–260): карточка → мастер-секция → должности → `resolve_account_role` + `UserService.create_staff_account` (парольLESS-аккаунт или переиспользование User с тем же телефоном, #611) → запись `staff.user_id` → `UserSettings` defaults.
- Пароль: одноразовая ссылка #348 — `POST /api/v1/users/{id}/password-link` (admin-only, `backend/src/api/v1/users.py`) + публичный `POST /api/v1/auth/password-setup` (`backend/src/auth/router.py`, строка 338); токены — `backend/src/auth/password_setup.py`. Блок аккаунта в ответе карточки: `StaffResponse.account` (`StaffAccountView` с `password_is_set`, `link_expires_at`).

## 8. Тесты ролевого доступа и аутентификации

Backend (`backend/tests/`):
- `test_auth_permissions.py` — юнит матрицы `ROLE_PERMISSIONS`, `has_permission`, `AuthedUser`, fetch-metadata, PUBLIC_ROUTES.
- `test_auth_guards.py` — матрица guard-ов по всем роутерам: аноним 401 / admin 2xx / master 2xx-или-403.
- `test_auth_contract.py` — default-deny контракт: каждый `/api/v1` роут несёт auth-зависимость или в `PUBLIC_ROUTES` (обход `app.routes` со staleness-проверкой).
- `test_auth_scope.py` — юнит `ScopeContext`/`mask_phone` (в т.ч. пустой скоуп и архивная masters-строка).
- `test_master_scope_read.py` — e2e скоупа чтения activities/records/visits/visitors: «чужое → 404», конъюнктивность фильтров, admin без скоупа; фабрика `make_master` — `conftest.py:1350`.
- `test_master_scope_contract.py` — контракт покрытия: каждый master-читаемый роут либо scope-wired, либо в staleness-allowlist (`SCOPE_WIRED_ROUTERS` / `ALLOWED_UNSCOPED`).
- `test_master_scope_clients.py` / `_payments.py` / `_photos.py` — пер-сущностные скоупы + маска.
- `test_api_my_staff_branches.py`, `test_api_my_whoami.py`, `test_api_my_settings_branches.py` — ветки /my (401/403-матрица).
- `test_api_staff_account.py`, `test_api_users.py`, `test_auth_password_setup_api.py`, `test_staff_archive_user.py`, `test_schemas_user_role.py` — учётки/роль/ссылка пароля.

Frontend e2e (`frontend/admin/e2e/`): `auth-roles.spec.ts` (роль-меню, мастер 403 на клиентские мутации), `master-role-schedule.spec.ts`, `master-role-api.spec.ts`, `master-role-menu.spec.ts`, `master-role-record-create.spec.ts`, `master-role-payments/photos/smoke/admin-regression`, `auth-login.spec.ts`, `auth-session.spec.ts`, `account-management.spec.ts`.

## 9. Документы vs код (проверено)

- `docs/domain-rules/auth.md` — матрица ролей и «Per-master data scoping (#263)» **соответствуют живому коду** (permissions.py/scope.py). Чужое → 404 (не 403) — закреплено и в правиле, и в тестах.
- `docs/domain-rules/staff.md` — создание учётки через `POST /staff` + флаги, таблица доступа `/my/{admin|master}` — соответствует.
- ADR-015 — реализован (см. п.3).
- #808: `docs/specs/2026-12-15-mobile-admin-pwa-design.md` + `docs/plans/2026-12-15-mobile-admin-pwa-plan.md`; в коде — единый источник меню `getMenuItems(isAdmin)` и мобильный drawer в `frontend/admin/app/components/layout/Menubar.tsx` (NAV_ITEMS: Расписание, Записи, Клиенты; `ADMIN_ONLY_SECTIONS` — Клиенты/Локации/Теги/Сотрудники/Должности/Журнал). Сегодня мастер в меню видит **«Расписание» + «Записи» + «Услуги»** (нужно «только Расписание»). Клик по занятию открывает `ActivityDetailsModal` с вкладками редактирования (`frontend/admin/app/components/modal/ActivityDetailsModal/` — SettingsTab, CreateActivityTab, NewRecordTab) — для мастера нужен read-only вид.

## Gaps for #809 backend

**Чего нет (нужно строить):**
1. **Узкий read-контракт «моё расписание / мои записи» не существует.** Под `/api/v1/my/master` живёт только профиль (GET/PUT/avatar) и settings; ни `my/master/activities`, ни `my/master/records` нет. По правилу «разный контракт = отдельный эндпоинт» (прецедент отказа: `docs/specs/2026-10-22-web-client-cabinet-read-design.md:23`) нужны новые адреса ветки `/my/master/*`, а не повторное использование `/activities`/`/records` с фильтром.
2. **Семантика «чужое → access denied».** Сейчас любой прямой запрос мастера к чужому занятию/записи на админских адресах отвечает **404** (неразличимо; закреплено `test_master_scope_read.py` и domain-rules). Если #809 требует явного «доступ запрещён» на новом контракте — это новый поведенческий контракт (403/404 — решить) с бэкенд-тестами.
3. **Read-only мастера.** Матрица `ROLE_PERMISSIONS` даёт мастеру `records:write`, `visits:write`, `visitors:write`, `payments:write`, `photos:write`, `clients:write` (create-only) — при «свои записи только читает» эти токены на новом контракте не выдаются вовсе (в branch-роуте `require_master_branch` без permission-токенов, как в `/my`-профиле), но вопрос о старых админских адресах (оставить как есть / пины `require_admin`) надо зафиксировать в спеке.
4. **Тесты новых эндпоинтов**: допуск (кто попадает в `/my/master/*` — уже есть guard `require_master_branch`), отказ чужих данных, пустой скоуп (мастер без masters-строки), соответствие contract-стражам (`test_master_scope_contract.py`-стиль).

**Что уже есть и переиспользуется:**
- Роль `master` и вход в админку: `UserRole`, `ROLE_PERMISSIONS`, staff-сессии — мастер-аккаунт аутентифицируется сегодня; выдача профиля/прав — `_build_me_response` + whoami.
- Скоуп-слой #263 целиком: `ScopeContext`/`master_key`/`EMPTY_SCOPE_KEY` (`auth/scope.py`) и `get_scoped`/list-фильтры сервисов (`ActivityService.list/get_scoped`, `record.py::_build_list_stmt` + `list_records_view` с фильтрами по дате, `activity_id`, `master_id`, статусу) — готовая машинерия выборки «своего».
- Паттерн ветки: фабрика `_branch_router` со статическими префиксами + `require_master_branch` (`api/v1/my.py`, `auth/permissions.py`) — прямой шаблон для новых `/my/master/...` read-роутов.
- Создание мастер-логина: `POST /staff` c `create_user{phone, role}` → `create_staff_account` (passwordless, reuse по телефону) → одноразовая ссылка #348 (`password-link` + `POST /auth/password-setup`) — ничего проектировать заново не надо (п.7).
- Сид и тест-фабрика: `seed.py::_seed_masters`/`seed_staff_users`, `conftest.py::make_master` — для тестов нового контракта.
- Внимание из #672: на чистом проде без сидa словарь `positions` пуст (миграция вставляет built-ins только при переносе данных) — шаблон роли по должностям там не сработает; explicit `role` и фолбэк «мастер-секция ⇒ master» работают всегда.
