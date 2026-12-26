# Service — Domain Rules

## Онлайн-название для арт-поинтов (#865, проектное правило до IMPL)

- `use_online_title` (default `false`) включает `online_title` для публичного web. При включении `online_title` обязателен после trim (1–200 символов); при выключении сохранённое значение игнорируется. В staff CRUD и расписании мастера всегда показывается учётное `title`.
- `/api/v1/public/services` отдаёт в существующем поле `title` эффективное публичное имя: `online_title` при включённом флаге, иначе учётное; вложенные тарифы ограничены `Tariff.is_active=true` (staff CRUD без изменения). Флаг и внутреннее имя отдельными публичными полями не передаются. `description` — существующий источник текста в деталях арт-поинта; отдельной подсказки нет.
- Полные названия и цены форматов находятся в существующих групповых тарифах. Для арт-поинта публичные детали показывают действующие групповые тарифы; формат холста не становится отдельным полем. Скрытая с сайта услуга Марриотт остаётся доступной в admin по существующему `is_public=false`.

## Description
A Service represents a type of master class (painting, sculpture, etc.). It defines duration, capacity, age requirements, and contains Tariffs for pricing.

## Fields
| Field | Type | Required | Min | Max | Default | Description |
|-------|------|----------|-----|-----|---------|-------------|
| title | string | ✅ | 1 | 200 | — | Название услуги |
| use_online_title | bool | ✅ | — | — | false | Показывать `online_title` вместо учётного названия только в публичном web (#865) |
| online_title | string/null | ❌ (✅ при включённом флаге) | 1 | 200 | null | «Название для онлайн записи»; пробелы по краям удаляются |
| description | string | ✅ | — | — | — | Описание |
| image_url | string | ✅ | — | — | — | URL картинки |
| specialty_id | UUID (specialties) | ✅ | — | — | — | Направление — ссылка на справочник (`specialties.md`, GH #599); в ответах строковое `specialty` (название) сохраняется для отображения |
| min_age | integer | ✅ | 0 | 18 | — | Минимальный возраст |
| max_age | integer | ❌ | 0 | 18 | — | Максимальный возраст; nullable — `null` = без верхней границы (миграция `275ba490cab8`). Диапазон 0–18 — клиентская валидация формы |
| duration | integer | ✅ | 15 | 480 | — | Длительность в минутах |
| record_info | string | ✅ | — | — | — | Информация для записи |
| is_public | boolean | ✅ | — | — | true | Видимость в web (GH #606, зеркало #601): `false` = скрыта только с сайта, в админе полностью рабочая; скрытие ≠ архив |
| tariffs | array | ❌ | — | — | [] | Тарифы (nested) |
| tag_ids | array | ❌ | — | — | [] | IDs тегов |
| materials | array | ❌ | — | — | [] | `[{material_id, note?}]` — GH #223 (landed, Task 13 / plan `docs/plans/2026-09-07-materials-services-link-223-plan.md`): create/PUT hard-replace, PATCH absent → preserve; unknown id → 422. Replaces the retired `material_hint` free-text column (dropped by migration `a9b1c3d5e7f2`) |

## Tariff (nested)
| Field | Type | Required | Min | Description |
|-------|------|----------|-----|-------------|
| id | string | ❌ | — | Diff key on update (GH #357): known id → same row updated in place; no id → new row; row absent from the payload → deleted; unknown/foreign id → 422 (row index); duplicate id in one list → 422 (ambiguous diff key, schema-level check). Always present in responses |
| title | string | ✅ | 1 | Название тарифа |
| audience | string | ✅ | — | Возрастная группа: `kid` / `adult` / `all` (enum `TariffAudience`, DB NOT NULL, default `all`); UI-подписи строчными: «детский»/«взрослый»/«единый» — GH #284 |
| description | string | ❌ | — | Описание |
| price | integer | ✅ | 0 | Цена в рублях |

## Cross-field Rules
- `min_age` must be <= `max_age` (enforced in frontend only)

## Invariants
- `is_public = false` скрывает услугу только с сайта: её нет в публичном справочнике `/public/services`, её занятия исключены из публичной витрины серверно, её фото не отдаются галереей (включая `?service_id=`-зонд), бронь занятия по прямому id → 404 (GH #606, поверх #600/#601). В админе услуга полностью рабочая: сетка, формы, создание занятий за неё. Скрытие с сайта ≠ архив.
- **Eligibility for the site individual booking (GH #761):** a public, active service holding an active tariff with `tariff_type = individual`; when several, the tariff with the lowest price wins (tie — smaller id). Served — with `duration` and the schedule rules — by the anonymous `GET /api/v1/public/individual-booking-options`; the public dictionary `/public/services` is NOT widened (ADR-015 allowlist). The criterion is the tariff TYPE, never its title (the type is set explicitly in the admin form and defaults to `group`).
- Services can be hard-deleted via `DELETE /{id}` with the dependency-resolution mechanism; archived state via `POST /{id}/archive` (sets `archived: true`) and restored via `POST /{id}/restore`. See `_overview.md` → "Hard-delete FK dependency matrix".
- Tariffs are updated in place by id on Service update (GH #357): matched rows keep their id (UPDATE), id-less rows are INSERTed, rows missing from the payload are DELETEd, unknown/foreign id → 422; deleting a tariff referenced by visits nulls `visits.tariff_id` (the visit row and its price snapshot survive)

## Business Logic

### Backend
- **Tariffs:** Managed atomically with Service (one transaction). Update = id-keyed diff (GH #357): known id → UPDATE in place; no id → INSERT; unknown/foreign id → 422 with row index; duplicate id in one list → 422 (schema-level check, ambiguous diff key); missing from payload → DELETE (referencing visits get `tariff_id` nulled via FK SET NULL). Absent `tariffs` field: PUT = clear all (full replace, as before), PATCH absent/null = preserve. Empty list `[]` is legal (service without tariffs, same as create).
- **Specialty link (GH #599 R2):** the direction is a NOT NULL FK into `specialties` (`specialty_id: UUID` on create/PUT; unknown id → 422 prevalidation, the materials pattern). PATCH: absent → preserve; explicit `null` → 422 (schema-level — NOT silently stripped like other NOT NULL scalars). The response carries the read-only display string `specialty: str` (the linked `Specialty.title` via the ORM `Service.specialty` property) + `specialty_id`. Lists/`/all`/GET eager-load the dictionary with ONE join (`services_specialty_join` + `contains_eager`, N+1-guarded by test).
- **Tariff audience (GH #284):** classifies who the price is for. NO uniqueness or service-shape validation — several `kid` (or `adult`) tariffs on one service are legal (e.g. same age group split by a second axis: canvas size). One-time migration backfill by exact case-insensitive title match: «детский» → `kid`, «взрослый» → `adult`, everything else (incl. «единый») → `all`.
- **Tariff type (GH #676/#678):** classifies the booking FORMAT the price belongs to — enum `TariffType` (`group` / `individual` today; future values, e.g. corporate, extend the enum without touching consumers). Column mirrors the audience recipe: String, NOT NULL, server_default `group`. One-time migration + CSV-loader derive it from exact lowercase-trimmed title «индивидуальный» → `individual`, everything else → `group` — at row creation only; an in-place update keeps the stored value (the admin's pick is authoritative). Web group contexts (schedule price range + group-booking seat counters — ONE filter in the schedule mapper, positive `tariff_type === "group"`) see ONLY group tariffs; an **active** individual tariff stays in the public payload and the studio price hint, and stays bookable via the admin form and the private «Индивидуальный МК» flow. #865 excludes inactive tariffs from the public dictionary while leaving staff CRUD unchanged. The age-autofill resolver (#284) ignores this field — its criterion is audience only. Public payload: `tariff_type` is required (loud-failure canon, mirror audience).
- **Tags:** Same pattern — DELETE all links → INSERT new.
- **Materials (GH #223, landed):** same hard-replace pattern, but each link carries `note: Text NULL`; ids are pre-validated (unknown material_id → 422) — deliberate deviation from tags (which rely on the DB FK violation). `ServiceResponse.materials` = `[{id, title, description, note}]` ordered `title ASC, id ASC`.
- **No age validation** that min_age <= max_age at code level.

### Frontend
- **Auto-fill:** When Service selected in Activity → fills duration (capacity autofills from the LOCATION's `defaultCapacity`, not the service — GH #595/#551, см. `activities.md`; «minAge» — устаревшее слово этой строки, поля в форме нет)
- **Domain `Service` (frontend, `@memo/domain`):** carries `tariffs: Tariff[]` (`id`/`title`/`price`/`description`) populated by `transformService` in `frontend/admin/lib/transformers.ts`; `durationMinutes` is the canonical duration field — no decimal-hours twin (GH #142).
- **Tariff display:** Read-only list below service select (title + price ₽)
- **Tariff autofill by visitor age (GH #284, owner decisions 2026-09-19):** one shared resolver is the single owner of the default-tariff rule — first `audience="kid"` tariff when the visitor age is in the «Дети» select range (3–11), otherwise first `audience="adult"` (covers 12–17, «Взрослый», empty age); no match → first tariff in the list (legacy behavior; may cross audiences). `all` never participates. **Age change ALWAYS re-resolves** — it overwrites a manual tariff pick, no undo (owner decision: explicit substitution, admin controls the final price). The 3–11 boundary is intentionally hardcoded: one shared constant feeds both the AgeSelect options and the classifier — NO studio-level setting. Client always sends an explicit tariff; the server persists it as-is (no server-side default computation). Consumers: draft row factory, row age-change handler, NewRecordTab, ClientRecordTab anonymous add, AddVisitorForm initial pick, `useRecordMutations.defaultTariff` callers.
- **EntityModal validation:** title required, duration required min(15) max(480), min_age/max_age min(0) max(18), cross-field min_age <= max_age

## API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/services | List records — `?status=active` (default) \| `archived` \| `all` |
| GET | /api/v1/services/{id} | Get with tariffs |
| POST | /api/v1/services | Create with tariffs |
| PUT | /api/v1/services/{id} | Full update (tariffs replaced via id-keyed diff — GH #357; absent field = clear all); **`specialty_id` required (GH #599 R2): unknown id → 422 предвалидацией (образец материалов)** |
| PATCH | /api/v1/services/{id} | Partial update (tariffs id-diff when sent, absent/null = untouched — GH #357; tag_ids hard-replace when sent; materials hard-replace when sent, preserved when absent — GH #223, landed); **`specialty_id` (GH #599 R2): absent → сохранить направление, явный `null` → 422 (обнуление невозможно), unknown id → 422** |
| DELETE | /api/v1/services/{id} | Hard delete with resolutions (no body + 0 deps → 204; no body + deps → 409 dry-run; body `{"resolutions": {...}}` → 204 on success / 422 on invalid) — spec GH #207 |
| POST | /api/v1/services/{id}/archive | Archive (sets `archived: true`, HTTP 200 with body) — GH #207 |
| POST | /api/v1/services/{id}/restore | Restore (sets `archived: false`, HTTP 200 with body) — GH #207 |
| GET | /api/v1/public/individual-booking-options | Anonymous (GH #761): services eligible for the site individual booking (`service_id`, `title`, `duration_minutes`, cheapest individual `tariff`) + `schedule` rules (`work_start`, `work_end`, `slot_minutes`, `lead_minutes`) |

## List contract (GH #205)

- **Paginated `GET /api/v1/services`**: `page` (≥1), `per_page` (1-100, default 20), `status` (active|archived|all, default active), `sort_by` (Literal whitelist: `title, duration, age, tariffs, specialty, archived, created_at`; 422 on unknown; **`material_hint` removed by GH #223 Task 13 (landed) — known breaking change: old clients sending it now get 422**), `sort_order` (asc|desc, default asc), **`material_id` (UUID, GH #223 landed): filter to services linked to the material; invalid UUID → 422; valid-but-unknown → empty result; `total` reflects the filter**, **`?id=` (GH #371, #232 contract): repeated query keys, UUID-only (garbage → 422), ≤100 distinct after dedup (>100 → 422 `too_long`); typed `id IN (…)` narrowing via `ids_in_predicate`, ANDs conjunctively with `status`/`q`/`material_id` (an archived id under the default ACTIVE status → empty); valid-but-unknown → 200 + empty**. Entry form (GH #371): one `ServiceListParams(SortParams[ServiceSortBy], PaginationParams)` model as `Annotated[..., Query()]` — no scalar query siblings. Default order: `title ASC, id ASC` (spec §4.4). Column mapping: `age`→`min_age`, `tariffs`→count subquery, **`specialty`→`Specialty.title` over the LEFT JOIN the list statement carries (GH #599 R2; the join criterion lives in `domain/sorting.services_specialty_join` — the same join eager-loads the display title, no local resolvers)**.
- **Bare `GET /api/v1/services/all`**: bare JSON array (no envelope), `status` parity with paginated, deterministic order = same default. Protective `BARE_LIST_MAX_ROWS = 1000` → 422 English error naming entity + paginated endpoint (spec §4.3).
- **Consumers**: Services table = server-paginated via `ServicesContext`; dropdowns/lookup maps (Records/Schedule/useServices/useRecordData) = `/all` (spec §5.5).
- **Search matrix (spec §6)**: **list `?q=` (GH #212) is the delivered contract** — substring on `Service.title` + `Service.description` (each field ilike'd separately), plus exact `Service.id` equality when `q` parses as a full 36-char UUID. `q: str | None` declared on the list params model with `min_length=2` / `max_length=100` via Pydantic `Field` → out-of-range → **422 VALIDATION_ERROR**. The `q` predicate lands BEFORE the COUNT (inherited from `BaseRepository.list`), so `total` always reflects the q-filtered set. The per-entity search-fields matrix lives in `ServiceService.search_fields` (`src/services/service.py`). Dictionary form dropdowns still consume `/all` directly via `getAllServices` (#214 combobox; client filter over the bare array).

## Relationships
- Service → has many Tariffs (cascade delete-orphan)
- Service → has many Tags (M2M)
- Service ↔ Materials — M2M via `service_materials` (per-link `note`, display fallback to material description) — GH #223 (landed)
- Activity → belongs to Service

## Response field: `archived` (inverted)
The Response schema exposes `archived: bool` instead of `is_active` (inversion: `archived = true` = in archive = `is_active = false`). The DB column stays `is_active`; `ServiceService` applies the inversion. See `_overview.md` → "Archive terminology boundary".

## Acceptance Criteria
- [ ] Title required, 1-200 chars
- [ ] Duration required, 15-480 minutes
- [ ] min_age <= max_age validation (frontend)
- [ ] Tariffs managed atomically on update

## Parity Notes
| Backend (Pydantic) | Frontend (Zod) | Match |
|--------------------|----------------|-------|
| title: str (no constraints) | title: min(1).max(200) | ❌ Backend missing |
| duration: int (no constraints) | duration: min(15).max(480) | ❌ Backend missing |
| min_age: int (no constraints) | min_age: min(0).max(18) | ❌ Backend missing |
| max_age: int (no constraints) | maxAge: z.string().optional() | ✅ |
| tariff.price: int (no constraints) | price: min(0) | ❌ Backend missing |
| description: required | description: optional | ⚠️ |
| image_url: required | image_url: optional | ⚠️ |

## Archive & delete semantics (GH #207)

Service is one of the 5 archive-aware entities. PUT/PATCH no longer accept `is_active` (auto-closes #178); archive/restore only via `POST /archive` + `POST /restore`. Archive/restore is a single-row `is_active` flip — **no cross-entity write**. `ServiceService` overrides `update`/`patch` (tag_ids/tariffs handling); `delete()` inherits hard from `ArchiveService`.

### Service FK dependencies (DELETE `/{id}`)

| Relation | Nullable? | Action | User choice? |
|---|---|---|---|
| **activities** (service_id) | NOT NULL | **block** | N/A — `allowed_actions: []`. Activity has no `is_active`, cannot be archived; user must remove activities manually OR archive the service. |
| **tariffs** (service_id) | NOT NULL | **cascade** (auto) | auto — config of the service, unambiguous; tariff rows deleted automatically (visits referencing them get `tariff_id` SET NULL — GH #357). |
| **photos** (service_id) | nullable | **nullify** (auto) | auto — photo becomes unlinked (survives); Photo is a general resource (per #194 SET NULL policy). |
| **service_tags** (join) | NOT NULL PK | **cascade** (auto) | auto — join table rows deleted automatically. |
| **service_materials** (join) | NOT NULL PK | **cascade** (auto) | auto — GH #223 (landed); join rows deleted automatically, materials untouched. |

- **DELETE `/{id}` (no body):** zero deps → 204 hard delete (row gone). Any dep → 409 + dependency tree. `activities` present → 409 with `allowed_actions: []` (blocks DELETE; only archive is offered).
- **DELETE `/{id}` (with body):** Service has no non-auto deps (`tariffs`, `photos`, `service_tags`, `service_materials` are all auto) → the resolutions body is `{}`. Server resolves the auto deps automatically (nullify photos, cascade tariffs + service_tags + service_materials, then hard-delete the service row) in ONE transaction → 204. Blocked (`activities` present) → 422 always.
