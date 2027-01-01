# Memo — Domain Rules Overview

## Layers

Канон слоёв бэкенда (api → usecases → services + domain) — см. [service-layer.md](service-layer.md) (утверждён 2026-09-18, #171).

## Entities

| Entity | Description | Key Relationships | Complexity |
|--------|-------------|-------------------|------------|
| Service | Master class type | has many Tariffs | Medium |
| Tariff | Pricing tier | belongs to Service | Low |
| Staff | Сотрудник (карточка каждого) | 0..1 Master, 0..1 User, M2M Positions | Medium |
| Master | Мастер (расписание ведущего) | belongs to Staff; specialties M2M (specialties.md), color | Low |
| Position | Должность (зарплата) | M2M Staff | Low |
| Specialty | Направление (справочник, GH #599) | FK Service, M2M Staff | Low |
| Location | Studio space | has capacity | Low |
| Activity | Scheduled instance | belongs to Service, Master, Location | Medium |
| Client | Customer | has contacts, stats | Medium |
| Visitor | Individual attendee | belongs to Client | Low |
| Record | Данные — результат бронирования | belongs to Activity, Client; has Visits | **High** |
| Visit | Attendance | belongs to Record, Visitor | Low |
| Payment | Transaction | belongs to Record | Low |
| Certificate (#920) | Сертификат и виртуальный остаток | подтверждённая товарная продажа и неизменяемый журнал, см. [certificates.md](certificates.md) | Medium |
| Notification | Подсистема оповещений — журнал доменных событий, задачи доставок | см. [notification.md](notification.md) | Medium |
| AuditLog | Append-only журнал действий (кто/что/когда менял); API — только чтение, admin-only | см. [audit_log.md](audit_log.md) | Low |
| Warehouse, StockDocument, ShopCategory (#914) | Склад по локациям: склады, документы движений, категории товаров | belongs to Location (склад локации), Record/Visit (списание); см. [stock.md](stock.md) | Medium |

## Shared Enums

### RecordStatus

Record status is **derived** from the Visit statuses via `computeRecordStatus` (`packages/domain/src/visit_status.ts`): every Visit carries a `VisitStatus` value, and the Record's status follows the rule table in `docs/business-logic.md §1`. The derived value may be materialized (pre-computed) in `records.status` for performance — see `records.md` (RecordStatus derivation; capacity check reads `Record.status IN ('waiting','visited')`).

The legacy code enum with values `pending / confirmed / cancelled / no_show` (backend `models/enums.py`, `packages/domain/src/index.ts`) is kept as legacy code — out of this rule's scope (see #134).

### VisitStatus
| Value | Label | Description |
|-------|-------|-------------|
| waiting | Ожидает | Visit pending |
| visited | Пришла | Attended |
| missed | Пропущена | Did not attend |
| cancelled | Отменена | Cancelled |

### Channel
| Value | Label |
|-------|-------|
| telegram | Telegram |
| whatsapp | WhatsApp |
| max | Max |

### PaymentMethod
| Value | Label |
|-------|-------|
| cash | Наличные |
| card | Карта |
| transfer | Перевод |

## Naming Conventions

| Business term | Code name | Forbidden | Notes |
|---------------|-----------|-----------|-------|
| Сотрудник | `Staff` | ~~Employee~~, ~~Worker~~ | Карточка каждого сотрудника (#266) |
| Мастер (расписание) | `Master` | ~~Artist~~ | Только ведущие: master-строка, master_id, /api/v1/masters, masterName |
| Должность | `Position` | ~~Role~~, ~~JobTitle~~ | Словарь зарплаты; роль доступа — отдельно (`users.role`) |
| Мастер-класс | `Activity` | ~~Class~~, ~~Workshop~~ | Запланированное занятие |
| Запись | `Record` | ~~Booking~~ | Данные — результат бронирования клиентом |
| Бронирование (процесс) | `Booking` | — | booking = процесс бронирования клиентом (форма / флоу / шаги); данные-результат = `Record` |
| Посещение | `Visit` | ~~Attendance~~ | Факт прихода конкретного гостя |
| Студия / Локация | `Location` | ~~Studio~~, ~~Room~~ | Помещение для проведения |
| Услуга | `Service` | ~~Course~~, ~~Type~~ | Тип мастер-класса |
| Клиент | `Client` | ~~Customer~~, ~~User~~ | Человек, который бронирует |
| Гость | `Visitor` | ~~Guest~~, ~~Attendee~~ | Конкретный участник записи |

**Rule:** When introducing new code, always use the code name from this table. If you see a forbidden name in existing code, rename it.

**Label-field canon (GH #172):** dictionary entities ("things") carry their primary label field as `title`; persons carry `name`. `title` → Material, Service, Position, Tariff, Location, Tag; `name` → Client, Visitor (persons); Staff uses `first_name`/`last_name`. A new dictionary entity's label field is `title`.

## Deletion Policy

| Delete semantics | Entities |
|---|---|
| **Hard-delete with resolutions** + archive endpoints (`POST /archive`, `POST /restore`) | Staff, Location, Service, Material, Client |
| **Hard-delete** (row physically removed) | Tag, Photo, Visitor, Activity, Record, UserSettings, Specialty |
| Already hard-delete (untouched) | Payment, Visit |
| Stays as-is (implicit soft-delete, out of scope) | User, Tariff (carry `is_active`, used e.g. in `admin/setup.py:35`) |

> **GH #207:** the 5 archive-aware entities moved from soft-delete to hard-delete-with-resolutions. Archive/restore is exclusively via dedicated `POST /{id}/archive` + `POST /{id}/restore` endpoints — `is_active` is no longer accepted on PUT/PATCH (auto-closes #178, #201). See "Archive terminology boundary" below and "Hard-delete FK dependency matrix" further down.

## Archive terminology boundary (is_active at API = archived)

Applies to the **5 archive-aware entities** (Staff — бывш. Master, Location, Service, Material, Client). Implementation: `ArchiveService` + `ArchiveRepository` (renamed from `SoftDeleteService`/`SoftDeleteRepository` per spec GH #207 §3.3-3.4). The DB column `is_active` is **UNCHANGED** (no migration, no rename) — only the API vocabulary moves.

One layer = one vocabulary. The `is_active` ↔ `archived` translation happens in exactly **ONE layer: Service**.

```
Frontend → archived: bool, "В архив"/"Восстановить", POST /archive + /restore
API      → archived: bool (Response schema), POST /archive, POST /restore, ?status=
─────────── Service: archive()→is_active=False, restore()→is_active=True ───────────
Repo     → is_active (filter, patch), delete = hard. NO archive()/restore() methods here.
Model/DB → is_active: bool column (UNCHANGED — no migration, no rename)
```

1. **Response schema: `archived: bool` (INVERSION).** All 5 entity Response schemas expose `archived` instead of `is_active`, with inverted polarity: **`archived = true` = in archive = `is_active = false`**. The DB column stays `is_active`; the Service/response-builder applies `not is_active`. **Two mapper paths for Client** (not one): the generic `ClientResponse` path AND the manual `ClientViewResponse` builder in `list_clients_view` — both invert; the manual path is a second inversion point that would silently break the Pydantic model at compile time once `is_active` left the schema (spec §3.1).
2. **`get` returns archived rows** — no `is_active` filter on the get path; `archived` is exposed in all 5 Response schemas. This pairs deliberately with `list()` hiding archived rows: *list hides, get returns* (unchanged).
3. **`PUT`/`PATCH` no longer accept `is_active`** (spec GH #207 §3.2 — **auto-closes #178 and #201**). Archive/restore is exclusively via the dedicated endpoints below. A PUT/PATCH body containing `is_active` → **422** (extra field, same as any unknown field in a strict schema). This is a deliberate break: the #178 entities previously had `is_active` accepted/required on PUT; it is now rejected. **Client `PUT`** keeps its 4 required-nullable personal keys (`name`/`phone`/`email`/`channel`) — required-nullable, no defaults; omitted key → 422; explicit `null` = deliberate clear. **`PATCH`** is plain `application/json` (NOT `application/merge-patch+json`); sticky `null` → preserve **deviates from RFC 7396** (documented to avoid misleading OpenAPI/codegen consumers). The `_strip_is_active_none` helper is deleted (no caller remains).
4. **`POST /{id}/archive`** → `repo.patch(id, {is_active: False})`; response body `{..., "archived": true}`, HTTP **200 with body** (frontend updates the row without a refetch).
5. **`POST /{id}/restore`** → `repo.patch(id, {is_active: True})`; response body `{..., "archived": false}`, HTTP **200 with body**.
6. **`DELETE /{id}` = real hard delete** with the dependency-resolution mechanism (see "Hard-delete FK dependency matrix" below).

- **Staff archive cascade — чекбоксы (#266):** архив карточки сотрудника принимает `{archive_master, archive_user}` (default true) и применяет их одной транзакцией. Заменяет прежний авто-каскад GH #207 §4.2 («архив мастера гасит учётку») явным выбором администратора. Архив master-строки из секции «Мастер» не каскадит ничего. См. `staff.md`.
- **`create` always yields `archived=false`** (`is_active=True`) — Create schemas do not expose the field; adding it there would bypass archive semantics (trap, do not do).
- **`list` hides archived rows** by default (`?status=active`); `?status=archived` shows them, `?status=all` shows both. `?status=` maps to the `is_active` filter in the repo (unchanged — `ArchiveStatus` enum reused).
- **`reorder` silently skips archived rows** (`repositories/generic.py:169`) — a restored row becomes reorder-eligible again.

## Hard-delete FK dependency matrix (DELETE /{id} — spec GH #207 §4)

`DELETE /{id}` is a **real hard delete** (row physically removed) for all 5 entities. When FK dependencies exist, the dependency-resolution mechanism kicks in: no-body preview (409) or execute-with-resolutions (204). Spec §5-§6 is the source of truth for the contract. (#285 rev7: for **records** the no-body preview is replaced by the explicit `?dry_run=true` flag — bare DELETE on records → 422. #318: **tags** follow the same replacement; see the family rule below.)

**Deferred-delete `expected` contract (rev8, #285; family rule updated by #318, user decision 20.09):** the commit of a **deferred** deletion carries `expected` — per-entity id-sets of the server dependency tree the user confirmed (dialog/undo window); subset match by id (a dep absent from `expected` on the server → 409 `stale_dependencies` + current tree → honest error + «Обновить» refresh, not a silent skip or auto-dialog). **Family rule (#318, supersedes the rev8 "deps-only" onboarding criterion; boundary widened 20.09 — the line is the ACTION, not the entity kind): the whole mechanism — `dry_run` param, mandatory `{expected}` body, 5-second undo ring — deploys on EVERY permanent deletion in the system (non-archive family now, archive-aware entities via follow-up). Entities with FK_MATRIX deps carry real id-sets; leaves carry `{expected: {}}` (their dry_run is always an empty 204). Bare DELETE (no flag, no body) exists nowhere → 422 `expected_state_required`. Archiving is outside: reversible via restore — no preview, no ring, no body. Pre-arming: when a leaf gains dependencies later, only domain registries (matrix/collectors/handlers) change — the API and callers do not migrate.**
- **Records (#285)** — the core of the contract (visits/payments/record_tags deps).
- **Visits (#297) / payments (#298)** — leaf entities: they carry the **empty** `{expected: {}}`; their routes require the body (bare → 422) and their frontend commits send `{}` — wired by #324 (supersedes the "no server changes" conclusion those issues closed with).
- **Activities (#286, CONNECTED)** — server dependencies exist (the handwritten service-level cascade destroys the activity's records with their visits/payments/record_tags — `activity.py:229-274`, `Record.activity_id` FK `ondelete=CASCADE`); Activity is now in the FK matrix (preview-only) and its deferred commit carries `expected` = the confirmed **recursive subtree** (`records` + nested `visits`/`payments`; auto nodes excluded) → see the `Expected?` column below. Execution stays the handwritten service; the matrix entry feeds only the dry-run/409 tree.
- **Tag (#318)** — full records-flavor participant: 8 visible (non-auto) join-table deps (see the Tag rows in the matrix), dry_run preview + items one-liners + subset verification + deferred ring.
- **Photo / UserSettings / Visitor / Position (#324 — wired, этапы 2+3 #346):** **Photo** — зависимая: `photo_tags` (видимая, cascade; фото без тегов ведёт себя как лист); **UserSettings** — лист: `{expected: {}}` (own-only роут, UI-удаления нет); **Visitor** — `visits` (видимая, cascade — визиты умирают вместе с посетителем, решение юзера 21.09: без анонимизации) + `visitor_tags` (auto); **Position** — `staff_positions` (видимая, cascade — должность снимается у сотрудников; системная → 422 `POSITION_IS_SYSTEM` до развилки dry_run/commit). Каскадное удаление визитов пересчитывает статус/места затронутых записей теми же функциями, что одиночное удаление визита — включая клиент-каскад через общий путь (решение юзера 21.09). Единый транспорт шести рутов — форма → probe → guard → развилка (`_delete_family.py`, `DeleteBody`); тест-страж «схема ↔ матрица» + «роуты ↔ матрица» закрепляет декларации (`test_delete_matrix_guard.py`, спека #324 §7).
- **Archive-aware entities (staff/location/service/material/client)** — **deletion goes to the SAME unified flow (user decision 20.09, supersedes the 17.09 #285 §5 exclusion): dry_run + dialog (choices + «archive instead») + 5s ring + `expected`, bare DELETE → 422, execute-if-clean abolished** — wiring lands in a dedicated follow-up issue. **Archiving itself stays OUT of the scheme: reversible via restore, no preview, no ring.**

The `Expected?` column marks the relations whose ids a **deferred** commit carries in `expected` (per-entity id-sets of the confirmed tree); archive-aware entities are never deferred, so their rows are `—`. Deferred entities in this matrix: records, activities, and tags (#318); + visits/payments/photos/user_settings/visitors/positions (#324); + staff/locations/services/clients (#345 — material is a leaf `{expected: {}}`); + specialties (#599); + документы движений / категории товаров / ручные склады (#914, [stock.md](stock.md)) — **трекер #346 завершён полностью** (этап 1 = теги #318; этапы 2+3 = #324; этап 4 = архивируемые #345).

| Entity → Relation | Nullable? | Action | Expected? | User choice? |
|---|---|---|---|---|
| **Material** | (no FK deps) | — | — | N/A — zero DB deps; `DELETE /materials/{id}` always 204 |
| **Visit / Payment / UserSettings** (#324) | (no FK deps) | — | `{expected: {}}` (лист; dry_run всегда пустой 204) | N/A |
| Photo → **photo_tags** (join) | NOT NULL PK | **cascade** (non-auto, видимая) | `{photo_tags: [...]}` | нет — единственное действие |
| Visitor → **visits** | nullable | **cascade** (non-auto, видимая) | `{visits: [...]}` | нет — единственное (анонимизация отклонена, юзер 21.09) |
| Visitor → **visitor_tags** (join) | NOT NULL PK | **cascade** (auto) | входит в `expected` | auto |
| Position → **staff_positions** (join) | NOT NULL PK | **cascade** (non-auto, видимая) | `{staff_positions: [...]}` | нет — единственное; системная → 422 до развилки |
| Staff → **activities** (через master-строку) | NOT NULL | **block** | — | N/A — `allowed_actions: []`; blocked-узел items не несёт (счётчик), но id-набор сверки S5 ловит гонку появления |
| Staff → **masters** (1:0..1) | — | **cascade** (auto, ON DELETE CASCADE) | — | auto — при отсутствии занятий |
| Staff → **users** (staff.user_id) | nullable | **conditional unlink/delete** (auto) | — | no choice: unlink Staff; delete User only when no Client card remains (#611) |
| Staff → **master_tags** (join via masters) | NOT NULL PK | **cascade** (auto) | — | auto |
| Staff → **staff_positions** (join) | NOT NULL PK | **cascade** (auto) | — | auto |
| Location → **activities** (location_id) | NOT NULL | **block** | — | N/A — `allowed_actions: []`; S5-сверка id-набора (без items) |
| Location → **location_tags** (join) | NOT NULL PK | **cascade** (auto) | — | auto |
| Location → **photos** (location_id) | nullable | **nullify** (auto) | — | auto — photo survives, becomes owner-less (GH #211) |
| Service → **activities** (service_id) | NOT NULL | **block** | — | N/A — `allowed_actions: []`; S5-сверка id-набора (без items) |
| Service → **tariffs** (service_id) | NOT NULL | **cascade** (auto) | — | auto |
| Service → **photos** (service_id) | nullable | **nullify** (auto) | — | auto |
| Service → **service_tags** (join) | NOT NULL PK | **cascade** (auto) | — | auto |
| Client → **records** (client_id) | nullable | **nullify** | `records` id-набор | choice: `["nullify"]` — record survives, becomes anonymous |
| Client → **visitors** (client_id) | NOT NULL | **cascade** | `visitors` id-набор | choice: `["cascade"]` — via `VisitorService._delete_cascade` (visits → visitor_tags → visitor). Payments are NOT part of the cascade (record-scoped, survive — see cascade_preview rule below). |
| Client → **client_tags** (join) | NOT NULL PK | **cascade** (auto) | — | auto |
| Client → **photos** (client_id) | nullable | **nullify** (auto) | — | auto — photo survives, becomes owner-less (GH #211) |
| Activity → **records** (activity_id, #286) | NOT NULL | **cascade** (NOT auto) | `records` (+ nested `visits`/`payments`) | confirmed as a whole by the deferred dialog/undo window — no per-row choice |
| Activity → **photos** (activity_id, #286) | nullable | **nullify** (auto) | — | auto — photo survives, becomes owner-less |
| Activity → **activity_tags** (join, #286) | NOT NULL PK | **cascade** (auto) | — | auto |
| Tag → **service_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `service_tags` parent ids | choice: `["cascade"]` — link rows die, services survive |
| Tag → **activity_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `activity_tags` parent ids | choice: `["cascade"]` |
| Tag → **master_tags** (join via masters.staff_id, #318) | NOT NULL PK | **cascade** (NOT auto) | `master_tags` staff ids | choice: `["cascade"]` — ids are `staff_id` values |
| Tag → **location_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `location_tags` parent ids | choice: `["cascade"]` |
| Tag → **client_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `client_tags` parent ids | choice: `["cascade"]` |
| Tag → **visitor_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `visitor_tags` parent ids | choice: `["cascade"]` |
| Tag → **record_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `record_tags` parent ids | choice: `["cascade"]` |
| Tag → **photo_tags** (join, #318) | NOT NULL PK | **cascade** (NOT auto) | `photo_tags` parent ids | choice: `["cascade"]` |
| Specialty → **services** (specialty_id, #599) | NOT NULL (R2) | **block** | — | N/A — `allowed_actions: []`; счётчик по всем услугам вкл. архивные (узел «Услуги: N»); S5-сверка id-набора (без items) |
| Specialty → **staff_specialties** (join, #599) | NOT NULL PK | **cascade** (auto) | — | auto |
| **StockDocument** (#914, документ движения) | (no FK deps, кроме своих строк) | — | `{expected: {}}` (лист; сухой прогон всегда пустой 204) | N/A — строки `stock_operations` удаляются вместе с документом |
| ShopCategory → **shop_offers** (category_id, #914) | nullable | **nullify** (auto, видимый узел «Товары: N») | входит в `expected` | auto — товары остаются без категории |
| ShopCategory → **stock_documents** (category_id, #914) | nullable | **nullify** (auto, видимый узел «Инвентаризации: N») | входит в `expected` | auto — у инвентаризаций по категории обнуляется категория, документы остаются |
| Warehouse → **stock_documents / stock_operations** (warehouse_id, to_warehouse_id; #914) | NOT NULL | **block** | — | N/A — `allowed_actions: []`, узел «Движения: N»; склад без движений — лист `{expected: {}}`, нулевые строки `stock_balances` уходят каскадом |
| Location → **warehouses** (location_id, #914) | NOT NULL (уникальный) | **block / cascade** | — | у склада есть движения — `allowed_actions: []`, узел «Склад» с числом движений в подсказке; движений нет — cascade (auto) |
| Record → **stock_documents** (record_id, #914) | nullable | **nullify** (auto) | — | auto — документы списания остаются историей |
| Visit → **stock_operations** (visit_id) / **visit_stock_items** (#914) | nullable / NOT NULL PK | **nullify** (auto) / **cascade** (auto) | — | auto |
| Service → **service_stock_items** (#914) | NOT NULL PK | **cascade** (auto) | — | auto |

**Key rules:**

- **`activities = always block`** (`allowed_actions: []`). `activities.{master,location,service}_id` are NOT NULL, and `Activity` has no `is_active` (extends `AbstractModel`, not `AbstractModelSoftDelete` per #194) so it cannot be archived. DELETE is impossible while activities exist — the only option is archive.
- **Auto deps** (join tables `*_tags`, unambiguous relations tariffs / **photos** (client/location/service auto-nullify), **Staff→users** conditional resolution per #611) resolve automatically — no user choice. Server ignores any resolution the user sends for an auto dep; auto wins. **Perspective rule (#318):** auto-ness is a property of the matrix ENTRY, not of the table — the same `*_tags` join stays `auto` on the parent's side (collateral cleanup of a parent delete) and is VISIBLE (non-auto, user-confirmed) on the Tag's side (unlinking IS the point of a tag delete).
- **Staff→users delete resolution (#611; бывш. unconditional cascade):** `DELETE /staff/{id}` clears `Staff.user_id`. If that User still has a Client card, it and its profile, settings, and both audiences of sessions remain. If there is no other linked card, the same transaction deletes all User sessions, profile and settings, then the User. No user choice is needed; this follows the last-card lifecycle in `docs/domain-rules/staff.md` and `auth.md`.
- **Staff archive cascade — чекбоксы (#266, замена §4.2):** `POST /staff/{id}/archive` применяет `{archive_master, archive_user}` (default true) одной транзакцией — явный выбор вместо прежнего авто-каскада. Архив master-строки (секция «Мастер») не каскадит ничего.
- **Client→visitors cascade** runs via an **extracted non-decorated core** (`VisitorService._delete_cascade`) inside the single outer `ClientService.resolve_delete` `@transactional` transaction — NOT a per-visitor `@transactional` loop (atomicity requirement, §8): each `@transactional` commits its own session, so a mid-loop failure would leave prior work committed. Cascade order: visits → visitor_tags → visitor. Photo `visitor_id` was dropped in GH #211 — photos are not part of this cascade (client-owned photos are auto-nullified by the client delete itself, see the matrix row above). Payments are **not** part of this cascade (record-scoped, survive with the nullified records — see the `cascade_preview` rule below).
- **`cascade_preview` reports visits count only** for the Client → visitors cascade. `Payment` is **record-scoped** (`payments.record_id → records.id`); Client→records is *nullify* (records survive, become anonymous), so their payments are NOT part of the visitors cascade and survive with the nullified records. Absent for nullify actions (nothing downstream is hard-deleted).

### 409 / 422 contract (DELETE `/{id}`)

- **204 (no body, zero deps):** `DELETE /{id}` with no body and zero dependencies → 204 hard delete (row physically gone). Material always (zero deps); any of the 5 with no FK blockers.
- **409 (no body, deps exist):** `DELETE /{id}` with **no body** and any dependency (auto or non-auto) → 409 Conflict + dependency tree (counters + sums only, no individual row data). No rows modified. Sample:
  ```json
  {
    "detail": "has_dependencies",
    "dependencies": [
      {"entity": "activities", "count": 3, "allowed_actions": [], "message": "..."},
      {"entity": "visitors", "count": 12, "allowed_actions": ["cascade"],
       "cascade_preview": {"visits": 45}},
      {"entity": "records", "count": 47, "allowed_actions": ["nullify"]}
    ]
  }
  ```
- **204 (with body, resolutions valid):** `DELETE /{id}` with body `{"resolutions": {"records": "nullify", "visitors": "cascade"}}` — server validates each action against the FK matrix, requires resolutions for **all non-auto deps**, resolves auto deps automatically, then executes **nullify → cascade → hard delete** in ONE transaction. Returns 204 on success. Auto deps are omitted from the user's `resolutions`; if all deps are auto, the body is `{}`.
- **422 (with body, invalid/missing resolution):** A resolution NOT in `allowed_actions` for that entity → 422 (e.g. `{"activities": "cascade"}` → 422 because activities is blocked; `{"records": "cascade"}` → 422 because records only allows nullify). Missing a non-auto dep → 422 ("resolution required for entity X"). Auto deps in the body are silently ignored (no error). Blocked deps (activities, `allowed_actions: []`) → 422 always ("entity has blocking dependencies — archive instead").
- **404** (entity not found). An empty/no-body DELETE never carries `resolutions`: execute-if-clean (204) or preview (409). **Exception (#285 rev7, #318):** records and tags dropped the no-body mode — bare DELETE → 422 `{"detail": "expected_state_required"}`; preview only via `?dry_run=true` (pure preview, never modifies rows). Per the #318 family rule this is the contract for the whole non-archive family (leaves included, with empty `{expected: {}}`) — the remaining six subjects wired by #324 (этапы 2+3 #346).
- **Execution order:** nullify → cascade → hard delete (entity row last), all in ONE `@transactional` method (rollback on any failure).
- **FK backstop:** `PRAGMA foreign_keys=ON` added to the SQLite connect listener in `database.py` (no migration). The service-level transaction remains the **primary** mechanism; DB-level FK is a backstop that catches any non-service write path (raw SQL, migrations, backfills).

## Cross-Entity Invariants

1. **Capacity:** `occupied + seats <= activity.capacity` (on Record create only)
    - `occupied` is the SUM of `Record.seats` for records matching `active_record_filter()` — i.e. `status IN ('waiting','visited')`. Cancelled and missed records do NOT occupy a seat. See `src/domain/record_visits.py` and `ACTIVE_RECORD_STATUSES` in `src/domain/visit_status.py`.
2. **Seats = len(visits):** Always computed, never user-set
3. **Cascade hard-delete:** Record → Visits + Payments
4. **Cascade hard-delete:** Activity delete → Records (and transitively their Visits + Payments); photos SET NULL
5. **Phone search:** Exact match, no format validation — `GET /api/v1/clients/get?phone=` (GH #212; was `/clients/search`). Active-only (archived clients excluded from the exact-match lookup). `phone` param `min_length=3`; absent/empty → 422. No-match → 404 `CLIENT_NOT_FOUND`.
6. **Client phone:** No uniqueness constraint (duplicates possible)
7. **Visitor (client_id, name):** Uniqueness enforced at service level only
8. **List `?q=` (GH #212):** All 9 list endpoints accept the same substring+id-exact search contract.
    - **Param contract:** `q: str | None` declared on each entity's `*ListParams` with `min_length=2` / `max_length=100` (Pydantic `Field` for query models that inherit `PaginationParams`; the same bounds are applied via router `Query(...)` for the activity date-range path which uses a hand-rolled params shape). `len(q) < 2` or `len(q) > 100` → **422 VALIDATION_ERROR** (consistent across all 9 endpoints). `q` is **case-insensitive**; Cyrillic is safe because the column collation is overridden to `lower(...)` at the SQLite connect listener in `src/db/database.py` (M5) — a raw `lower()` call would otherwise crash on Cyrillic strings.
    - **Predicate kinds:** per-field, declared in `Service.search_fields` (`src/repositories/search.py`).
      - `kind="substring"` (default) → `column ILIKE '%q%'` with `%`/`_`/`\\` escape (case-insensitive).
      - `kind="uuid"` → equality only when `q` is a full 36-char UUID (validated + case-normalized to lowercase). A partial id fragment (e.g. first 8 chars) NEVER matches by id. A full UUID `q` matches the row by id AND skips substring matching on other fields (id wins).
      - `kind="exact"` → `column == q` (no ilike). Used for full URL fields on Location (yandex_map_url, review_url, image_url): a pasted full URL finds the row, partial URLs never match.
    - **Count consistency:** the `q` predicate is applied BEFORE the COUNT on every list path (either via `BaseRepository.list_custom` or the shared `search_predicate` helper), so `total` always reflects the q-filtered set — never the unfiltered total. If a user searches `q=abc` and only 3 rows match, `items.length === 3` AND `total === 3`. The `count/total` field is the q-filtered cardinality, not a global one.
    - **Cross-entity list `?q=` summaries** (full per-entity matrix in each entity doc):
      | Entity | Substring fields | Exact / UUID fields | Notes |
      |--------|------------------|---------------------|-------|
      | Clients | `name`, `phone`, `email` | `id` (uuid) | Plus `?q=` was renamed from `?search=`; email added to the searchable fields. |
      | Records | `client.name`, `client.phone`, `client.email`, `service.title` (LEFT OUTER joins) | `id` (uuid) | Search joins added ONLY when `q` is present (default query plan unchanged). |
      | Staff | `first_name`, `last_name` | `id` (uuid) | Each field ilike'd separately — no cross-field concat (бывш. Masters, #266). |
      | Materials | `title`, `description` | `id` (uuid) | Each field ilike'd separately. |
      | Services | `title`, `description` | `id` (uuid) | Each field ilike'd separately. |
      | Tags | `title` | `id` (uuid) | Single substring field. |
      | Locations | `title`, `short_title`, `address`, `description` | `id` (uuid); `yandex_map_url`, `review_url`, `image_url` (exact) | URL fields exact-only (no ilike). |
      | Visitors | `name` | `id` (uuid) | Single substring field. |
      | Activities | `service.title` (INNER join, added only when q present) | `id` (uuid) | Service join is INNER only when `q` is present; without `q` the default query plan is unchanged. `?service_id=` filter param intersects with `q`. |
9. **Сортировка списков (GH #367):** единый механизм параметров и применения сортировки.
    - **Параметры:** списочные модели наследуют `SortParams` (`schemas/common.py`, Generic по per-entity Literal). Фиксированные дефолты переопределяются в подклассе — records `"date"/"asc"`, photos `"created_at"/"desc"`, clients `"name"/"asc"` (кирпень задаёт форму, дефолты — у сущности). Скалярные роуты справочников (staff/services/materials/locations/tags) — `sort_by: XSortBy | None = Query(None)` + общий `SortOrder` (model-миксин там невозможен, см. `schemas/pagination.py`).
    - **Жёсткий контракт:** `sort_by`/`sort_order` вне белого списка сущности → **422 VALIDATION_ERROR**; молчаливые откаты запрещены (последний мягкий контракт — клиенты — переведён #367). CI-страж: множество значений Literal == множество ключей карты резолва.
    - **Применение — только общий резолвер** `domain/sorting.py`: канон `asc → nullsfirst / desc → nullslast`; per-key политика `always_nulls_last` для колонок с правилом «пустые — в конце» в обоих направлениях (LEFT JOIN-вычислимые, напр. staff `color`; staff `specialty` — скалярный подзапрос-агрегат по связям `staff_specialties`, GH #599); тайбрейк `id asc` последним выражением у всех сущностей (PK — вне nulls-политики). Локальные `_X_order_by`/inline-резолвы в роутах и сервисах запрещены.
    - **Fallback при `sort_by=None`** (скалярные роуты) — дефолтный порядок сущности (`title asc, id asc` и т.п.), остаётся у сущности и резолверу не передаётся.

## PATCH Contract

`GenericService.patch()` — базовая семантика partial update для всех сущностей:

| Правило | Поведение |
|---------|-----------|
| Partial update | Обновляются только поля, явно переданные в запросе (`exclude_unset=True`) |
| `None` для NOT NULL полей | Молча стрипится (поле не обновляется) |
| `None` для nullable полей | Применяется — поле обнуляется |
| `is_active` on PATCH (5 archive-aware entities) | **REJECTED** — `is_active` removed from all PATCH schemas (GH #207 §3.2 — auto-closes #178, #201); a PATCH body containing `is_active` → **422** (extra field). The `_strip_is_active_none` helper is deleted (no caller remains). Archive/restore only via `POST /{id}/archive` + `POST /{id}/restore` — see "Archive terminology boundary" above. |
| Entity not found | Возвращает `None` → API возвращает 404 |
| `updated_at` | Обновляется автоматически через SQLAlchemy `onupdate` |

**Источник истины:** `backend/tests/services/test_generic_service_contract.py` — параметризованный contract-тест по всем подклассам `GenericService`.

### Исключения (override-семантика)

Некоторые сервисы переопределяют базовую семантику:

| Сервис | Override | Тесты |
|--------|----------|-------|
| `ServiceService` | `tag_ids` — hard-replace; `tariffs` — id-diff (GH #357: UPDATE по id, INSERT без id, DELETE отсутствующих, чужой/дублирующий id → 422) | `test_api_services.py` |
| `PhotoService` | `tag_ids` — hard-replace | `test_api_photos.py` |
| `RecordService` | `visits`/`seats`/`status` — пересчитываются автоматически | `test_api_records.py` |

### Правила при изменениях

1. **Новый подкласс `GenericService`** → добавить config-запись в contract-тест, иначе guard-тест падает.
2. **Новая NOT NULL колонка в модели** → обновить `NOT_NULL_FIELDS` сервиса; config-тест `test_not_null_fields_match_model` падает, если не совпадают.
3. **Per-entity API-тесты** держат только smoke/wiring (404 + ErrorCode) и override-семантику — generic-семантики **НЕ дублировать** (они уже в contract-тесте).

## Публичные контракты: обязательные поля и словари ошибок (2026-12-04)

- **Новое поле публичного контракта (backend ↔ admin ↔ web) — обязательное, не опциональное:** рассинхрон релизов даёт на потребителе громкую ошибку разбора, тихой деградации нет. Опциональное поле маскирует пропущенный релиз.
- **Тексты ошибок — словарь приложения-потребителя:** три словаря (backend / admin / web) — сознательное дублирование; «чинить тексты на сервере» отвергнуто.

## Critical Parity Issues (Backend ↔ Frontend)

| # | Entity | Issue |
|---|--------|-------|
| 1 | Record | `visits` optional in Zod, required in Pydantic |
| 2 | Record | `VisitItem` missing `name`/`age` in Zod |
| 3 | Service | Backend has no min/max constraints (Zod has them) |
| 4 | Location | Backend missing `tag_ids` |
| 5 | Payment | Frontend missing `amount > 0` validation |
| 6 | Service | `min_age <= max_age` not enforced in Pydantic |

## Architecture

- **Backend:** FastAPI + SQLite + Pydantic schemas (minimal constraints)
- **Frontend:** Next.js 14 + TypeScript + Zod schemas (richer constraints)
- **Domain rules:** This markdown (single source of truth)
- **Parity:** Backend Pydantic ↔ Frontend Zod must match (currently don't)
- **No auth:** All API endpoints are fully open

## Risk Areas

1. **TOCTOU race condition** on capacity check (Record create)
2. **No capacity re-validation** on Record update
3. **No payment sum validation** (can exceed record price)
4. **No phone format validation** (backend accepts anything)
5. **Hard delete of Tariffs** on Service update (no audit trail)
6. ~~Activity delete orphans Records~~ — resolved: Activity delete now cascades hard-delete to Records

## Planned Improvements (from user requirements)

### 1. Flexible Seats (Record)
- Allow specifying seats count without providing visitor names
- Hybrid: manual seats OR one-by-one visitors
- See records.md for details

### 2. Create Booking Without Name/Phone (Record)
- Allow null name on Client when creating Record
- Allow null phone when creating Record
- See records.md for details

### 3. Record Count Update After Deletion (Activity)
- **Bug:** ActivityCard occupied count doesn't refresh after deleting a Record
- **Fix:** Invalidate activity queries after Record deletion
- **Where:** ActivityDetailsModal → handleDeleteRecord

### 4. Reusable MasterPicker Component
- **Current:** SettingsTab has hack (colored span over native select)
- **Current:** ClientRecordTab uses CustomSelect without color
- **Goal:** Single MasterPicker component with colored square, reusable across all modals
- **Base:** CustomSelect from PR #56 (supports icon + color)

### 5. Consistent Entity Operations Across Pages
- **Current:** ActivityDetailsModal (schedule) and ClientRecordTab (clients) duplicate logic
- **Goal:** Shared mutation hooks, shared validation, shared UI patterns
- **Approach:** Extract useActivitiesMutations, useRecordsMutations hooks

### 6. Fix Console Errors on Booking Creation
- **Symptom:** Errors in console when creating Record
- **Investigate:** Empty catch blocks, unhandled promise rejections
- **Where:** NewRecordTab API calls
