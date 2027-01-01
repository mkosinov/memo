# Staff — Domain Rules (#266)

Реструктуризация #266: таблица `masters` переименована в `staff` (карточка каждого сотрудника), мастера — новая таблица `masters` (расписание), должности — словарь `positions` (зарплата). Спека: `docs/specs/2026-09-10-staff-restructuring-design.md`.

## Naming Convention (CRITICAL)

- **`Staff`** — сотрудники (все) в коде: модель/таблица, схемы, сервисы, роуты `/api/v1/staff`, фронт (StaffTable, useStaff, StaffContext).
- **`Master`** — только мастер-расписание: таблица `masters` (staff_id, specialties M2M `staff_specialties` — GH #599, color, is_active), FK-колонки `master_id` (activities, master_tags), `/api/v1/masters` (только чтение), ключи записей `master_name`/`master_color`, строки UI «Мастер». Слово «ведущий» в UI не появляется — «Мастер» остаётся как есть.
- **`Position`** — должности: таблица `positions`, M2M `staff_positions`, `/api/v1/positions`. Смысл — расчёт зарплаты (будущий модуль); к расписанию и доступам не привязаны.
- ❌ Artist, Employee, Worker, Teacher — НЕ ИСПОЛЬЗОВАТЬ.

## Description
Staff — карточка каждого сотрудника студии (мастера, администраторы, СММ, …). Master — расписание ведущих: специальность + цвет + участие в расписании; ровно одна строка на мастера (1:0..1 от staff), управляется секцией «Мастер» в карточке сотрудника, независимо от должностей.

## Три независимых флага (решение #266, D3)

| Флаг | Смысл | Что отключает |
|---|---|---|
| `staff.is_active` | архив человека (уволен) | активный справочник сотрудников |
| `master.is_active` | распределение (расписание) | фильтр мастеров, `/api/v1/masters`, выбор мастера в новом занятии |
| `users.is_active` | разрешён ли вход | вход учётки |

Скрытых каскадов между флагами нет — только явные чекбоксы (ниже). Действующий мастер = `master.is_active = true`. Состояние «человек в архиве, но мастер активен» — штатное (кейс «уволен, досиживает оставшиеся занятия»): администратор осознанно оставил галку. История не рвётся: архивная master-строка хранит специальность и цвет для старых записей и статистики.

## Fields

**staff** (бывш. `masters`; id и строки сохранены при миграции, включая m1…m7):
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string (UUID) | ✅ | Unique identifier (значения прежних masters) |
| first_name | string(100) | ✅ | Имя |
| last_name | string(100) | ✅ | Фамилия |
| avatar_url | string | ❌ | Портрет: `/api/v1/files/avatar/<uuid>.<ext>` (#262) или legacy внешний URL |
| sort_order | int | ✅ | Порядок в списках сотрудников и мастеров |
| is_active | bool | ✅ | Архив человека (см. флаги) |

**masters** (новая; конвенция проекта — множественные имена таблиц, Python-класс `Master`, `__tablename__ = "masters"` — SSE-имя сущности не меняется): `staff_id` — PK + FK staff.id **ON DELETE CASCADE**, unique (ровно одна строка на мастера; значение = прежний id мастера); `specialty` упразднена — CSV-строка заменена M2M `staff_specialties` (GH #599, `specialties.md`; вход `specialty_ids`, в ответах joined-строка по алфавиту; **инвариант непустоты при живой секции сохранён** — пустой набор → 422 `SPECIALTY_REQUIRED`, D5 без ослабления); `color` — HEX string(7), обязателен; `is_active` — распределение.

**positions** (новая): `id` — фиксированные строки `master`/`admin` для встроенных (uuid для пользовательских); `title` — отображаемый текст, редактируется свободно; `is_system` — встроенная, удаление запрещено (422 `POSITION_IS_SYSTEM` до развилки dry_run/commit). Удаление пользовательской должности — единый флоу (спека #324): `staff_positions` — видимая зависимость («Сотрудник: N»), кольцо 5 с, коммит `{expected: {staff_positions}}`. Seed: «Мастер», «Администратор» (встроенные), «СММ» (пользовательская).

**staff_positions** (новая M2M): staff_id + position_id — у сотрудника несколько должностей (чекбоксы в карточке).

## Сценарные операции (решение #266, D6 — без скрытых эффектов)

- **Увольнение** (`POST /staff/{id}/archive`): чекбоксы в теле, предвыбранные: `archive_master` (показывается только при живой активной master-строке), `archive_user` (при наличии учётки). Снял галку — связь осталась, см. флаги. Архив карточки без архива учётки **не блокирует вход** (#845): сотрудник с живой учёткой входит, в плашке и в «Мои данные» видит своё имя и фото (правка имени и аватара недоступна, `has_staff=false`).
- **Создание карточки** (`POST /api/v1/staff`): флаги «создать или связать учётку по телефону» и «сделать мастером (специальность + цвет)». Уже существующая User с тем же точным уникальным телефоном связывается с карточкой, а не дублируется; пароль задаётся по правилам `auth.md`.

## API Endpoints

**`/api/v1/staff`** — полный справочник:
| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/staff | Paginated list — `?status=active` (default) \| `archived` \| `all` |
| GET | /api/v1/staff/all | Bare array (no envelope), parity с пагинированным |
| GET | /api/v1/staff/{id} | Get by ID (включая архивных) |
| POST | /api/v1/staff | Создание карточки (+ флаги учётки/мастера, D6) |
| PUT | /api/v1/staff/{id} | Update (карточка, должности, мастер-секция) |
| PATCH | /api/v1/staff/{id} | Partial update |
| DELETE | /api/v1/staff/{id} | Unified deferred-delete contract (GH #345): `?dry_run=true` превью / commit `{resolutions?, expected}` — сверка внутри транзакции `delete_staff` |
| POST | /api/v1/staff/{id}/archive | Архив с чекбоксами `{archive_master, archive_user}` (default true) |
| POST | /api/v1/staff/{id}/restore | Возврат из архива |

`PUT /reorder` не переносится с мастеров (reorderMasters никем не вызывается; `sort_order` остаётся колонкой дефолтного порядка). Сортировка списка: `sort_by` = name, specialty, color, avatar, status — **position исключена** (M2M, неоднозначно); color через LEFT JOIN на masters; specialty — **отображаемая строка направлений** (корреляционный скалярный подзапрос `string_agg(title ORDER BY title, ', ')` по связям `staff_specialties` — то же выражение, что формирует ответ; GH #599, `specialties.md`), пустые (нет master-секции) — в конце.

**`/api/v1/masters`** — только чтение (действующие мастера, `masters.is_active = true`; для расписания и клиентского сайта #48): GET (пагинированный), GET /all. Мутации и GET /{id} удалены (потребителей нет) — работу забирает карточка сотрудника.

**`/api/v1/positions`** — CRUD словаря должностей: встроенные (`is_system`) не удаляются, title редактируем. Список: **`?id=` (GH #371, #232 contract)** — повторные ключи, UUID-only (мусор → 422), ≤100 различных после дедупа (>100 → 422 `too_long`); сужение `id IN (…)` через `ids_in_predicate`, конъюнктивно остальным фильтрам; валидный-но-несуществующий → 200 + пусто. Entry form (GH #371): одна модель `PositionListParams(PaginationParams)` как `Annotated[..., Query()]` — своих фильтров у справочника нет, наследуются только поля кирпича.

### Удаление должностей (#324 — семейный контракт, этап 3 #346)

`DELETE /api/v1/positions/{id}` — единый флоу удалений (см. `deletion.md`), зеркало тегового роута #318:

- **Порядок проверок (security pin):** форма → probe (404) → **системная охрана** → развилка dry_run/commit. `is_system`-строка → 422 `POSITION_IS_SYSTEM` **до** развилки — встроенная не превьюируется и не удаляется ни в какой форме.
- **Голый DELETE** (без флага и тела) → 422 `expected_state_required`; `?dry_run=true` + тело `resolutions` → 422. Чистое превью — только `?dry_run=true`.
- **Занятая должность** (`staff_positions` — видимая, не-auto зависимость): dry_run → 409 `has_dependencies` с деревом — узел **«Сотрудник: N»** (count + items); коммит `{resolutions: {staff_positions: "cascade"}, expected: {staff_positions: [...]}}` — subset-сверка (держатель, появившийся за окно → 409 `stale_dependencies`), затем отвязка у сотрудников (карточки переживают) и hard delete строки → 204.
- **Свободная должность** ведёт себя как лист: dry_run → 204, коммит `{expected: {}}`.
- **Скоуп:** per-row scope-модели у должностей сознательно нет (справочник студии) — доступ = роль `positions:write` (`_WRITE_GUARD`), дерево «Сотрудник» видит держатель роли.
- **Фронт:** `PositionsTable` идёт через deferred-конвейер (кольцо 5 с; занятая — диалог «Сотрудники: N потеряют должность»; undo возвращает строку) — `window.confirm` больше не используется.

## List contract (GH #205 — переезжает с /masters на /staff)

- Paginated `GET /api/v1/staff`: `page` (≥1), `per_page` (1-100, default 20), `status` (active|archived|all, default active), `sort_by` (Literal whitelist: `name, specialty, color, avatar, status`; position исключена — M2M), `sort_order` (asc|desc). Default order: `sort_order ASC, first_name ASC, id ASC`.
- **`?id=` (GH #232, uniform entry form GH #371)**: повторные ключи, UUID-only (мусор → 422), ≤100 различных после дедупа (>100 → 422 `too_long`); сужение `id IN (…)` через `ids_in_predicate`, конъюнктивно `status`/`q`; валидный-но-несуществующий → 200 + пусто. Сужает ОБЕ сервисные ветки — обычный список (ядро репозитория) и join-ветку мастеров (`list_join_masters`: предикат в базовой выборке staff ДО join, размножающего строки, и ДО счётного подзапроса — зазор 1, GH #371 §4.3; сужённая карточка исчезает вместе со своей секцией). Entry form (GH #371): одна модель `StaffListParams(SortParams[StaffSortBy], PaginationParams)` как `Annotated[..., Query()]` — скалярных query-сиблингов нет (`status`/`q` едут внутри модели 1:1).
- Bare `GET /api/v1/staff/all`: без конверта, `BARE_LIST_MAX_ROWS` guard сохраняется.
- Consumers: таблица сотрудников = server-paginated; выпадающие списки = `/all`.
- Search `?q=` (GH #212): substring по `first_name` + `last_name` (каждое отдельно) + exact `id` при полном UUID — прежний контракт мастеров, теперь на staff.

## Relationships
- Staff → 0..1 Master (расписание; master.staff_id unique)
- Staff → 0..1 User (учётка; nullable unique `staff.user_id`). Одна User также может быть связана с одной Client-карточкой.
- Staff ↔ Positions (M2M staff_positions)
- Master → has many Activities (`activities.master_id` → master.staff_id), has many Tags (M2M `master_tags`)

## Response field: `archived` (inverted)
Response-схемы staff и master exposing `archived: bool` вместо `is_active` (инверсия в сервисе) — прежний паттерн всех archive-aware сущностей. См. `_overview.md` → «Archive terminology boundary».

## Мастер-секция: `archived` в payload (T8)
`MasterSection` в POST/PUT/PATCH принимает опциональное `archived: bool | None`:
- `null`/отсутствует — флаг `masters.is_active` не трогается (upsert существующей строки сохраняет её текущее состояние; новая строка создаётся активной);
- `true` — секция архивируется: `masters.is_active = false`, строка НЕ удаляется (D7 — история хранит имя/цвет), из `/api/v1/masters` пропадает;
- `false` — возврат в действующие (восстанавливает прежние специальность/цвет из payload).

Удаление секции остаётся только явным `master: null` (заблокировано занятиями, D7).

## Response field: `has_user` (T8)
`StaffResponse.has_user: bool` — наличие учётки: у Staff-карточки задан `user_id` (без учёта `User.is_active`). Заархивированная учётка тоже считается наличием — чекбокс D6 «Архивировать учётку» показывается при наличии связи, а применяется только к активной User. Если User общая с клиентской карточкой, этот чекбокс деактивирует учётку и отзывает сессии обеих аудиторий.

## Archive & delete semantics (GH #207 + #266)

Staff — archive-aware сущность (одна из 5). PUT/PATCH не принимают `is_active`; архив только через POST /archive + POST /restore.

### Staff FK dependencies (DELETE `/{id}`)

| Relation | Nullable? | Action | User choice? |
|---|---|---|---|
| **activities** (через masters-строку) | NOT NULL | **block** | N/A — `allowed_actions: []`; занятие нельзя оставить без мастера |
| **masters** (1:0..1) | — | **cascade** (auto, ON DELETE CASCADE на FK) | auto — при отсутствии занятий masters-строка удаляется вместе с карточкой |
| **User** (staff.user_id) | nullable | **conditional unlink/delete** (auto) | auto — Staff-связь снимается; дополнительно отзываются все staff-сессии этой User (уход сотрудника не оставляет живой staff-доступ) и снимается staff-роль (`users.role` → NULL; клиентская связь, client-сессии и client-вход сохраняются). Если User связана с Client-карточкой, учётка, профиль, настройки и оставшиеся (client) сессии сохраняются; если это была последняя карточка, сценарий явно снимает staff.user_id, удаляет все sessions и профиль/настройки, затем User и карточку в той же транзакции (отдельное снятие роли не требуется) |
| **master_tags** (join) | NOT NULL PK | **cascade** (auto) | auto |
| **staff_positions** (join) | NOT NULL PK | **cascade** (auto) | auto — связи должностей сносятся с карточкой |
| **payroll_assignments** | NOT NULL | **cascade** (auto) | назначения удаляются с карточкой, правила расчёта сохраняются |

### Архив: чекбоксы вместо авто-каскада (замена GH #207 §4.2)
Прежний авто-каскад «архив мастера гасит учётку» заменён явными чекбоксами увольнения (D6): `archive` на staff применяет `archive_master`/`archive_user` (default true) одной транзакцией. Архив master-строки из секции «Мастер» (без увольнения человека) НЕ каскадит ничего — только распределение (D3). Restore staff возвращает человека; учётка/мастер возвращаются своими флагами явно.

## Ветки /my: допуск сотрудника (#584 — ADR-015)

Стафф-профиль живёт в двух **статических** ветках — одни и те же обработчики под `/api/v1/my/master` и `/api/v1/my/admin` (динамический path-параметр запрещён: тенил бы соседние ветки по порядку регистрации; неизвестная ветка даёт естественный 404). Допуск ветки — в точности состав списка «кто я» (`auth.md`):

| Ветка | Допуск |
|---|---|
| `/api/v1/my/admin/*` | роль `admin` |
| `/api/v1/my/master/*` | роль `master` **или** есть мастер-секция (совмещённый админ+мастер берёт секцию из master-ветки; стан «роль master, секции нет» доступ к своему профилю не теряет) |

- Нет валидной куки сотрудника (аноним или только клиентская кука) → **401 единым конвертом**.
- Валидная кука сотрудника **чужой ветки** → **403**.

Маршруты веток: `GET/PUT` профиль (`MyStaffProfileResponse`), `POST /avatar`; настройки — `/my/{master,admin}/settings` (`user_settings.md`). Формы — `profile.md`.

## Self-edit via /my (#262)
Связанный пользователь редактирует **карточку сотрудника** (имя, фамилия, аватар) через `PUT /api/v1/my/{master,admin}`; специализация master-секции — **read-only** в кабинете (её пишет админ в карточке сотрудника, #266 D5). Спека #262 переписана под staff-словарь в ревизии 3 (2026-09-12, задача T12 плана #266): `docs/specs/2026-09-09-user-cabinet-design.md`. Доменные правила — `docs/domain-rules/profile.md`.

## Подключение учётки существующему сотруднику (#825, утверждённый DESIGN)

- В edit секция «Учётная запись» видна и без User. Активному сотруднику можно создать либо подключить учётку по точному телефону после preview и явного подтверждения итоговой роли.
- Новые admin-only POST `/staff/{id}/account/preview` и `/staff/{id}/account`; второй атомарно проверяет ожидаемые User/роль и свободную связь. Повтор той же операции без изменений, замена связи запрещена.
- Архивированный сотрудник без связи сначала восстанавливается. Архивированный User в новом сценарии не подключается; прежнее создание сотрудника не меняется.
- Существующие пароль, настройки, клиентская связь и непустая роль сохраняются. Новая/client-only учётка получает подтверждённую роль; новая User создаётся без пароля и с настройками.
- Выдача ссылки отдельна от привязки; существующему пользователю автоматически не выпускается. Ошибка выдачи не откатывает связь.
- Согласованный контракт, ошибки, гонки и тесты: `docs/specs/2026-12-20-staff-account-825-design.md`.

- UI-дополнение #825: create/edit карточка имеет вкладки «Сотрудник» (общие данные/должности), «Мастер» (расписание/направления/цвет), «Доступ» (учётная запись/роль). Вкладки не меняют API и не сохраняют данные сами; общая валидация открывает вкладку первого ошибочного поля.
