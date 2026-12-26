# Record — Domain Rules

## Description
A Record is data that comes from the booking flow. It links a Client to an Activity and contains Visits. Records have financial tracking (custom_price, payments). This is the most complex entity.

## Fields
| Field | Type | Required | Min | Max | Default | Description |
|-------|------|----------|-----|-----|---------|-------------|
| activity_id | string | ✅ | — | — | — | FK to Activity |
| client_id | string | ❌ | — | — | null | FK to Client (nullable for anonymous) |
| status | enum | ❌ | — | — | waiting | **DERIVED** from VisitStatus (see [RecordStatus derivation](#recordstatus-derivation)). Same enum as VisitItem.status: waiting / visited / missed / cancelled |
| seats | integer | ✅ | — | — | — | Computed: len(visits), never set by user |
| comment | string | ❌ | — | — | null | Комментарий |
| custom_price | integer | ❌ | — | — | null | Override price (replaces sum of visit prices) |
| notify | boolean | ❌ | — | — | false | «отправлять оповещения» (#482): fixed at creation — saved as `true` ONLY when an audit actor is in context (anonymous booking → `false`); never edited after creation; read live by the notification dispatcher. #817: the dispatcher's `notify_off` gate applies ONLY to `source=staff` records — `source=site` records bypass the flag check (the booking is the client's own action); phone/consent/future gates still apply. Internal state: not exposed in API responses |
| source | enum | ✅ | — | — | staff | Откуда запись (GH #761): `staff` / `site`. Ставится ТОЛЬКО при создании — внутренним аргументом сценария (`create_record(..., source=…)` или в `add_record` — тело сценария, когда транзакцией владеет более широкий сценарий (GH #761)), не полем договора; `site` — оба клиентских маршрута. После создания не меняется; в договорах создания и правки поля нет (строгие схемы → 422) |
| visits | array | ✅ | — | — | — | List of VisitItems |

An **anonymous visit** is a VisitItem with neither `name` nor `visitor_id`: it is created as a Visit row with `visitor_id = NULL` (#257) and carries a real tariff/price/status like any other visit — there is no separate counter field anymore.

## VisitItem (nested in Record)
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| name | string | ❌ | Visitor name (for find-or-create) |
| age | integer | ❌ | Visitor age |
| visitor_id | string | ❌ | FK to existing Visitor |
| price | integer | ✅ | Price from tariff |
| custom_price | integer | ❌ | Override price for this visit |
| status | enum | ❌ | waiting / visited / missed / cancelled (default: waiting) |

## Cross-field Rules
- `seats` MUST equal `len(visits)` at all times: always recomputed via `recompute_record_seats()` (`src/domain/record_visits.py`); changes ONLY through the recompute points (record create/update/patch, `VisitService.create/delete`) — never set directly
- Either `name` or `visitor_id` should be provided for each visit (or neither for anonymous)
- `custom_price` at Record level overrides sum of visit prices

## ⚠️ FUTURE REQUIREMENT: Flexible Seats
**Status:** Not implemented. Currently `seats = len(visits)` always.

**Planned behavior (hybrid):**
- User can EITHER specify `seats` count manually OR add visitors one by one
- If seats specified without visitors → system creates empty Visit slots
- If visitors added without seats → seats auto-calculated as `len(visits)`
- This allows booking "I need 3 seats" without knowing who the visitors are yet

**Impact on API:**
- `RecordCreate.seats` should become optional (currently not in schema)
- Backend should handle: `seats` provided but `visits` empty → create placeholder visits
- Backend should handle: `visits` provided but `seats` not → compute seats from visits

## ⚠️ FUTURE REQUIREMENT: Create Booking Without Name
**Status:** Not implemented. Currently name is required (toast "Заполните имя").

**Planned behavior:**
- Allow creating Record with null name (anonymous client)
- Client name can be filled later
- Backend already supports nullable name on Client

**Impact:**
- Frontend: Remove required validation on name in NewRecordTab
- Backend: No changes needed (Client.name already nullable)

## ⚠️ FUTURE REQUIREMENT: Create Booking Without Phone
**Status:** Partially implemented. Phone is optional but client creation requires a name.

**Planned behavior:**
- Allow creating Record without phone AND without name
- System creates anonymous Client with no contact info
- Client can be linked later

**Impact:**
- Frontend: Allow submit even when both name and phone are empty
- Backend: No changes needed (Client fields all nullable)

## Invariants
- Studio capacity check: `occupied + seats <= activity.capacity` (on create, and again on PUT / PATCH whenever the visits array is replaced; comment/custom_price-only patches skip the capacity query). Staff accounting on art points bypasses this cumulative check (#865).
- Activity must exist and be active (FK enforced)
- Client is optional (anonymous booking possible)
- **Record.status === derived from VisitItems.status** (see below). Record status is NEVER set independently.
- **Record.source is creation-only provenance (GH #761):** `site` for records created through the client routes (`POST /api/v1/my/client/records`, `POST /api/v1/my/client/individual-bookings`), `staff` everywhere else (staff API, imports). Never edited; not part of any create/update wire schema — it is threaded as an internal argument of the record creation scenario (`create_record(..., source=…)` или в `add_record` — тело сценария, когда транзакцией владеет более широкий сценарий (GH #761)). Read for display by the admin activity window («Записался онлайн» icon); the cabinet and the records-table UI do not use it.

## RecordStatus derivation

`Record.status` is **always computed** from the statuses of its `VisitItem`s. The Record has no user-editable status field; the user edits per-visit statuses and the Record status updates automatically.

**Record-level status change is visit-level work (D4 cascade):** switching status via the record-level StatusPicker does NOT write the Record row — the coarse handler sets the picked status on ALL of the record's visits, including anonymous ones (`visitor_id = NULL`); the record status then re-derives from its visits. Record status is never set independently.

| Condition | Record.status |
|-----------|---------------|
| At least 1 visit with `status = 'visited'` | `visited` |
| 0 visits with `'visited'` AND all visits are `'missed'` | `missed` |
| 0 visits with `'visited'` AND all visits are `'cancelled'` | `cancelled` |
| Otherwise (any visit is `'waiting'`, or mixed waiting/other) | `waiting` |

**Algorithm (priority order):**
1. If `any(visit.status == 'visited')` → `'visited'`
2. Else if `len(visits) > 0 AND all(v.status == 'missed' for v in visits)` → `'missed'`
3. Else if `len(visits) > 0 AND all(v.status == 'cancelled' for v in visits)` → `'cancelled'`
4. Else → `'waiting'`

**Edge cases:**
- Record with **0 visits** (e.g. created with an empty visits list): status = `'waiting'` (nothing to derive from)
- Record with **1 visit**: status = that visit's status
- Mixed (e.g. 2 visited + 1 waiting): status = `'visited'` (rule 1 wins)

**Why derived, not stored:** A Record is just a container for Visits. Its status is a **summary** of visitor attendance, not an independent state. Storing it independently creates drift (e.g. user cancels Record but a Visit says 'visited').

**API contract:**
- POST/PUT/PATCH `Record` payload does NOT accept `status` field — server returns 422 if provided
- GET `Record` response includes `status` (derived, read-only) for UI convenience
- The UI can edit `visits[].status` but never the Record-level status (a record-level status change is applied to all visits — see the D4 cascade note above)

**UI implication:**
- One `StatusPicker` component, one `VISIT_STATUS_CONFIG` (waiting/visited/missed/cancelled) — used both for per-visit edits AND for the read-only Record-level badge
- No second `RecordStatus` enum or `RECORD_STATUS_CONFIG` — single source of truth

## Business Logic

### Backend
- **Capacity check on create:** For `Location.kind=studio`, sums all active Record.seats for the Activity via `check_activity_capacity()` / `active_record_filter()`. If occupied + new_seats > capacity → 409. The "active" filter is `Record.status IN ('waiting','visited')` — cancelled and missed records free their seats. Single source of truth: `ACTIVE_RECORD_STATUSES` constant in `src/domain/visit_status.py`, reused by both the booking guard and `ActivityService.sum_active_seats`. **#865 art-point exception:** staff Record create/PUT/PATCH visits and Visit create do not apply this cumulative limit to `Location.kind=art_point`, because seats at the table can be reused during a shift; `capacity=0` does not block retrospective accounting. Client art-point routes reject online booking before this check. `occupied` still sums active records and is not current table occupancy.
- **Client resolution (dual flow):**
  - Phone-based (web): find-or-create Client by phone
  - Client-ID-based (admin): link directly
  - Session-based (#499, спека): клиентская ветка `POST /api/v1/my/client/records` (#584: прежний плоский `/my/records` переехал под ветку клиента) — владелец из клиентской сессии (без phone-flow), цена визита вычисляется сервером из `tariff_id` (обязателен при платной услуге; услуга без тарифов — 0), схема строгая `extra="forbid"`
  - Individual booking (GH #761): `POST /api/v1/my/client/individual-bookings` — record created with `source=site` and ONE visit (the client themself: name from the client card via `self_reported_name`, tariff = the service's individual tariff, price snapshot), `notify=false`; the private activity is created in the same transaction (rule — `activities.md`)
- **Visitor resolution (triple flow):**
  - Name-based: find-or-create Visitor by (client_id, name)
  - ID-based: link existing Visitor
  - Anonymous: no Visitor linked — the Visit row is created with `visitor_id = NULL` and still carries a real tariff/price/status (#257)
- **Seats = len(visits):** Always recomputed by `recompute_record_seats()` — recalculates on record create/update/patch and on `VisitService.create/delete`; never user-set
- **Create sequence:** studio capacity check (art-point staff exception above) → resolve client → resolve visitors → create Record → create Visits → recompute seats/status → mark the `new_record` domain event (#482: the `@transactional` wrapper inserts the journal row in the same commit)
- **notify flag gate (#482):** `RecordCreate.notify` (default `false`) is saved into the column as `true` ONLY when `audit.current_actor()` is not None — the booking route is public, so an anonymous call with `notify: true` is recorded as `false`. **Dispatcher gate (#817):** the `notify_off` skip applies only to `source=staff` records; `source=site` records bypass the notify check (the booking is the client's own action) — phone, consent and future-event gates still apply
- **Update (PUT):** Full replacement — record's own visit rows hard-deleted, new Visits created, seats recomputed; studio capacity re-checked (409 when over), art-point staff exception above.
- **Patch:** Partial update. If `visits` in payload → old visit rows hard-deleted, new created, seats recomputed and studio capacity re-checked (409); art-point staff exception above. A comment/custom_price-only patch skips the capacity query.
- **Delete (unified contract, #285 rev7/rev8, GH #139):**
  - **`?dry_run=true` — pure preview** (non-destructive, never touches rows, emits no SSE): zero deps → 204 WITHOUT deleting; deps → 409 + dependency tree; missing record → 404; combined with a resolutions body → 422 `dry_run_with_resolutions_forbidden` (checked before the existence probe).
  - **No-body DELETE abolished (rev7):** bare DELETE (no body, no flag) → 422 `expected_state_required`; a body without `expected` (e.g. `{"resolutions": {...}}` alone — rejected legacy shape) → the same 422. Every real deletion declares its state: clean commit → body `{"expected": {}}` → 204 hard delete; cascade commit → body `{resolutions, expected}` (Visits + Payments + record_tags join rows hard-deleted; Record row physically removed).
  - **`expected` — subset match by id (rev5/rev6):** commit body `{resolutions?, expected}`, where `expected` is per-entity id-sets of the dependencies the user confirmed (from the dry-run/dialog tree's `items`). Server order: existence → collect deps/ids → **expected verification first** → resolutions validation → execution. 409 `stale_dependencies` (+ current tree) when the server holds dependencies **absent from `expected`** — both an appearance and a swap are caught; a dep that disappeared mid-window does not block (subset, not equality). **Auto-deps (`record_tags`, auto=True) are excluded from the match** — they carry no `items` and never appear in `expected` (server verifies only non-auto deps).
  - Deps: visits/payments cascade (auto=False, user must resolve), record_tags cascade (auto=True, resolved server-side).
  - **Contract deviation (deliberate):** records deviate from the shared no-body DELETE pattern — the no-body mode (execute-if-clean 204 / preview 409) remains only on the 5 archive-aware entities (staff/location/service/material/client); for records the only preview is `?dry_run=true`.
- **Delayed delete:** RETURNED (rev7, #285 — user decision 16.09): the 5-second undo window is back, on the **shared PendingActions pipeline** (same as visits/payments: optimistic removal, undo toast «Удалено. Отменить», commit by timer, undo = by-key cache restore) — NOT the old bespoke `setTimeout` mechanism removed by Addendum 13. The commit carries `expected` (id-sets): a mid-window race → 409 `stale_dependencies` → row restored + honest error (see Delete flow below); commit 404 → silent success (record already deleted by a competitor); any other commit failure → row restored + error toast — commit failures are never silent.
- **409 tree `items` (#285 D9б/в):** the record 409 dependency tree (both `has_dependencies` dry-run and `stale_dependencies` commit) carries per-node `items: [{id, label}]` — one one-line entry per dependent row: Visit → `«{service.title}, {price}»` (via `tariff_id`; `tariff_id IS NULL` → `«Без тарифа, {price}»`), Payment → `«{amount}, {method}»` (`method IS NULL` → `«{amount}, —»`), record_tags → `«{tag name}»` (id = tag_id). Other entities keep the bare tree — `items` is OMITTED from their nodes (rev8 serialization `exclude_none=True`: the key is never serialized as `null`). `count`/`cascade_preview` unchanged.
- **409 tree `auto` (rev8):** every node carries `auto: bool` mirroring the FK matrix's auto flag (`record_tags` → `true`; all user-choice deps → `false`, serialized explicitly — `bool` survives `exclude_none`). The client builds the deferred-delete `expected` id-sets by skipping nodes with `auto=true` — by field, not by hardcoding entity names.

### Frontend
- **Phone blur auto-fill:** `getClientByPhone` on blur if phone >= 10 chars (api-client fn; backend route is `GET /api/v1/clients/get?phone=` — GH #212, was `searchClientByPhone` + `/clients/search?phone=`)
- **Default tariff:** New visitors initialized with first service tariff
- **Name required:** Toast "Заполните имя" if empty
- **Tariff required per visitor:** Toast if any visitor has no tariffId
- **Price from first visitor:** Only first visitor's tariff price used for all visits (bug)
- **Per-visit status:** UI edits `visits[].status` (waiting/visited/missed/cancelled). Record-level status updates automatically via derivation. StatusPicker used for both per-visit edit and read-only Record badge.
- **Cache-sync of visit edits (GH #359):** concurrent visit PATCHes converge in the cache without invalidation — each patch response writes only its request-body fields into the cached visit (projection, see [visits.md](visits.md)); no refetch after tariff/price/visitor_id edits. The status edit keeps its record invalidation solely to refresh the derived parent Record status (server-recomputed).
- **Delete flow (#285, spec D2/D3/D4/D5):** shared unbound `useDeleteRecord` hook (hooks/useDeleteRecord.ts) — both paths deferred, mirroring `deleteVisitDeferred`/`deletePaymentDeferred`:
  - **Clean path `removeRecord(record)`:** dry-run `dryRunDeleteRecord(id)` (`?dry_run=true`) → 204 → item-level snapshot of the row in every `['records', ...]` cache (D5; canonical `qk.record(id)` is not snapshotted) → optimistic removal → `enqueuePendingAction({id: 'delete-record-${id}', message: 'Удалено. Отменить', delayMs: 5000, undo: by-key snapshot restore (no server calls, no invalidations), commit: resolveDeleteRecord(id, {expected: {}})})`.
  - **Cascade path `removeRecordResolved(record, resolutions)`:** DeleteDialog confirm → no second dry-run (tree already in hand); `expected` id-sets built from the tree's `items`, skipping nodes with `auto=true` (by field, not hardcoded names); dialog closes immediately (enqueue is sync); same enqueue with commit `resolveDeleteRecord(id, {resolutions, expected})`.
  - Dry-run 409 → `dependencies` parked → DeleteDialog (entityType "record"), row stays; non-409 dry-run errors (404/500/network) propagate to the call sites' existing error toasts — never intercepted.
  - **Commit errors (D4, in the PendingActions pipeline, `onError`):** 404 → silent success (record already deleted by a competitor — no undo, no toast); 409 `stale_dependencies` (mid-window expected mismatch) → undo + toast «Не удалось удалить: данные изменились» with the «Обновить» action (invalidates `['records']`-family — `staleAwareOnError` in the hook, not in the domain-independent context); any other error → undo + generic error toast. Invalidations run only in commit (non-fatal): `['records']` prefix + `['record', id]` + `['visitors']`. No optimistic removal is ever resurrected after a server-side 204.

## API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/records | List — server-side filter/sort/paginate + `?q=` substring search (GH #212, client.name/phone/email + service.title + id) — see [list contract](#records-list-endpoint-get-apiv1records) below |
| GET | /api/v1/records/view | Records-table view lookup (GH #213) — same params/sort as list + 8 display columns — see [view contract](#records-view-endpoint-get-apiv1recordsview) below |
| GET | /api/v1/records/{id} | Get with visits |
| POST | /api/v1/records | Create (studio capacity check; art-point staff exception #865) |
| PUT | /api/v1/records/{id} | Full update (visits replaced) |
| PATCH | /api/v1/records/{id} | Partial update |
| DELETE | /api/v1/records/{id} | Commit body `{resolutions?, expected}` — subset expected-match by id first (409 `stale_dependencies` + current tree), then resolutions validation → cascade hard-delete (visits + payments + record_tags cleaned); `?dry_run=true` = pure preview (204 no-deps / 409 tree / 404); bare DELETE (no body, no flag) or body without `expected` → 422 `expected_state_required` (#285 rev7) |

### Records list endpoint (GET /api/v1/records)

**Purpose:** The Records page list is fully **server-side** (#191): filters, sorting, and pagination are applied in SQL, not on the client. Returns the standard `PaginatedResponse<RecordResponse>` envelope `{items, total, page, per_page}` with nested `visits`.

**Query params** (FastAPI Query parameter model `RecordListParams`; all optional except as noted):

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| page | int | 1 | 1-based page number (`ge=1`) |
| per_page | int | 20 | Page size, 1–100 (`ge=1`, `le=100`) |
| client_id | string | — | Filter by client FK |
| activity_id | string | — | Filter by activity FK |
| date_from | date | — | Inclusive from-day (YYYY-MM-DD), covers from 00:00:00 |
| date_to | date | — | Inclusive to-day (YYYY-MM-DD), covers through 23:59:59.999999. Overflow-free, no year-9999 edge case; same idiom as the `created_*` filters in client.py. |
| location_id | string | — | Filter by activity's location |
| service_id | string | — | Filter by activity's service |
| master_id | string | — | Filter by activity's master |
| status | enum | — | `waiting` / `visited` / `missed` / `cancelled` |
| q | string | — | Substring search (GH #212) — `min_length=2` / `max_length=100` → else **422 VALIDATION_ERROR**. Substring fields: `client.name`, `client.phone`, `client.email`, `service.title` (via LEFT OUTER joins, both added ONLY when `q` is present). Plus exact `Record.id` match when `q` is a full 36-char UUID. See "List `?q=`" below. |
| sort_by | enum | `date` | `date`, `client`, `service`, `master`, `location`, `guests`, `status`, `total`, `payment` |
| sort_order | enum | `asc` | `asc` / `desc` |

**Validation → 422 VALIDATION_ERROR:** invalid `status` / `sort_by` / `sort_order` enum values, `page < 1`, `per_page` outside 1–100, unparseable date strings, `q` outside 2–100 chars, and `date_from > date_to` (cross-field `model_validator`). Note: `RecordListParams` is injected as a Query parameter model (`Annotated[RecordListParams, Query()]`), NOT `Depends()` — Depends-injected models combined with `model_validator` raise 500 (fastapi#4974).

**List `?q=` (server `?q=`, GH #212):** the `q` param is declared on `RecordListParams` with `min_length=2` / `max_length=100` via Pydantic `Field`. Substring search over the linked client's `name`/`phone`/`email` and the activity's `service.title`, plus exact `Record.id` equality when `q` parses as a full UUID. Both the `Client` and `Service` joins (LEFT OUTER, since `client_id` is nullable for anonymous records) are added ONLY when `q` is present — the default query plan is unchanged for the no-`q` case. The `q` predicate lands BEFORE the COUNT via `BaseRepository.list_custom`, so `total` reflects the q-filtered set. Searchable fields per the module-level `search_fields` matrix in `backend/src/services/record.py` (module-level shared brick since GH #217 Task 1):

| Field | Kind | Source |
|-------|------|--------|
| `Client.name` | substring | LEFT OUTER join on `Record.client_id == Client.id` |
| `Client.phone` | substring | same join |
| `Client.email` | substring | same join |
| `Service.title` | substring | LEFT OUTER join on `Activity.service_id == Service.id` (Activity is already INNER-joined for date/filters/sorts; the Service join reuses it) |
| `Record.id` | uuid | exact equality when `q` is a full 36-char UUID (case-normalized lowercase) |

A partial id fragment (e.g. first 8 chars) NEVER matches by id. The `q` predicate is case-insensitive and Cyrillic-safe via the SQLite `lower()` override in `src/db/database.py` (M5).

**Date-range semantics:** `date_from` / `date_to` filter on `Activity.start` via the shared `day_range()` util in `backend/src/domain/dates.py` — whole-day inclusive via `datetime.combine(date, time.min / time.max)`: `date_from` covers from 00:00:00, `date_to` through 23:59:59.999999 (overflow-free, no year-9999 edge case; same idiom as the `created_*` filters in client.py).

**Sort semantics (server-side whitelist map):** the module-level `_sort_columns()` in `backend/src/services/record.py` (module-level shared brick since GH #217 Task 1 — used by both `RecordService.list` and `list_records_view`) builds ORDER BY expressions from a dict keyed by `sort_by`; the key is Literal-validated upstream, so a missing key is impossible. Keys referencing related entities use **correlated scalar subqueries** (mirrors the deleted client-side comparator; note SQLite BINARY collation ≠ JS `localeCompare`):

| sort_by | ORDER BY expression |
|---------|---------------------|
| date | `Activity.start` |
| client | `Client.name` (correlated subquery on `Record.client_id`) |
| service | `Service.title` (correlated subquery on `Activity.service_id`) |
| master | `Master.last_name, Master.first_name` |
| location | `Location.title` (correlated subquery on activity; #172 renamed the column, sort key stays `location`) |
| guests | `COUNT(Visit)` with `visitor_id IS NOT NULL` (correlated subquery — named visits count; ALL named visits count regardless of status, anonymous visits don't, #257) |
| status | `Record.status` |
| total | `SUM(Visit.price)` (coalesced to 0) |
| payment | 3-level bucket over paid vs total — see [payments.md](payments.md) |

**Null ordering + tiebreak:** `asc` → `NULLS FIRST`, `desc` → `NULLS LAST` (matters for `client` — anonymous records have no Client row); a deterministic `Record.id asc()` tiebreak guarantees cross-page stability.

**Pagination mechanics:** repo-owned — `BaseRepository` (`backend/src/repositories/generic.py`) exposes a three-method read family (GH #213 §5.1): `list` (generic path, unchanged), `list_custom` — **the row-tuple core** — and `list_entity` (the entity-only wrapper). `list_custom` accepts ANY service-built `stmt` and returns `(rows: list[Row], total)`: declared row shape, `result.all()`, NO projection; the count runs on the loader-stripped UNordered subquery (`select(func.count()).select_from(stmt.subquery())` — loader options are stripped and correlated sort-key subqueries are never evaluated inside the count), then ORDER + LIMIT/OFFSET are applied by the repo via `order_by=` / `limit=` / `offset=` parameters. `list_entity` (TypeVar `ModelT`) accepts ONLY `Select[tuple[ModelT]]` and takes over the old `list_custom` entity role — a thin wrapper (`rows, total = await list_custom(...); return [row[0] for row in rows], total`); the TypeVar is mypy honesty, so a multi-column select (e.g. the `/view` display columns) must NOT typecheck against it. Consumers: `RecordService.list` and `ActivityService.list` ride `list_entity`; the `list_records_view` free function (records module, Corridor 3 — GH #217 Task 1 / ADR 007; formerly the `RecordService.list_view` method) and the `list_photos_view` free function (photos module, Corridor 3 — GH #217 Task 3; formerly the `PhotoService.list` method) ride the `list_custom` row core (see [photos.md](photos.md)). The sort whitelist stays in the module-level `_sort_columns` (record-service module, G1a principle — shared brick per GH #217 Task 1), which returns the ORDER BY expressions; the repo owns order/limit/offset, the caller owns page↔offset conversion (`(page - 1) * per_page`) and the `PaginatedResponse` envelope. Pipeline order: Filter → Sort → Paginate; business filters are hand-written in the module-level `_build_list_stmt` (shared by `RecordService.list` and `list_records_view`), pagination mechanics are owned by the repo.

### Records view endpoint (GET /api/v1/records/view)

**Purpose:** one request returning everything the records TABLE renders (GH #213 display-lookup composite).

**Query params:** IDENTICAL to `GET /api/v1/records` — the same `RecordListParams` class (single class, single injection idiom `Annotated[RecordListParams, Query()]` → no param drift possible). Same validation → same 422 VALIDATION_ERROR matrix. Same `_sort_columns` whitelist — sorting order is shared, guaranteeing sort parity with `/records`.

**Response:** `PaginatedResponse[RecordViewResponse]` — `{items, total, page, per_page}`. `RecordViewResponse` inherits `RecordResponse` (id, activity_id, client_id, status, seats, comment, custom_price, created_at, updated_at, visits[]) and adds 8 display fields:

| Field | Type | Source | Null when |
|-------|------|--------|-----------|
| `client_name` | `str \| None` | `Client.name` via `Record.client_id` (correlated scalar subquery) | anonymous record (client_id null) |
| `activity_start` | `str \| None` | `Activity.start` direct column (already INNER-joined). ISO datetime serialized EXACTLY as `ActivityResponse.start` — byte-parity is load-bearing for `parseActivityStart`/`formatDateRu` | never in practice (FK enforced); nullable for safety |
| `is_private` | `bool` | `Activity.is_private` direct column (no subquery) | never (INNER join) |
| `service_title` | `str \| None` | `Service.title` via `Activity.service_id` (correlated scalar subquery) | service deleted/missing |
| `master_name` | `str \| None` | `Master.last_name \|\| ' ' \|\| Master.first_name` — «Фамилия Имя», byte-identical to `displayMasterName` | activity has no master |
| `location_name` | `str \| None` | `Location.title` via `Activity.location_id` (correlated scalar subquery; #172 renamed the column — the display field itself stays `location_name`) | activity has no location |
| `master_color` | `str \| None` | `Master.color` (correlated scalar subquery) | no master |
| `paid` | `int` (NOT nullable, default 0) | `COALESCE(SUM(Payment.amount), 0)` over the record's stored Payment rows — hard-deleted payments are physically gone and contribute 0 (`get_payment_totals` semantics) | never — 0 when no payments |

**Archived resolution:** the display subqueries carry NO `is_active` filter — archived clients/masters/services/locations still resolve their names. Deleted entities (FK-dangling) → `null` → the client renders `'—'` / gray dot `#999`.

**Route order:** `/view` MUST be declared BEFORE `/{record_id}` in records.py — FastAPI matches in declaration order, otherwise `/view` is captured by the id path param and returns 422.

**Implementation:** the `list_records_view()` free function (Corridor 3, GH #217 Task 1 / ADR 007 — behavior-for-behavior move of the former `RecordService.list_view` method; the route calls it directly with the session as an argument, no service dependency) shares the module-level `_build_list_stmt` with `RecordService.list()` (same filters, `q` predicates, `selectinload(Record.visits)`) and adds the display fields as 8 labeled select columns; the row-tuple result rides `BaseRepository.list_custom` over the owner record repository (see Pagination mechanics above). Base fields map via `map_record` on the ORM entity in `row[0]`; `visits` come from that entity (`selectinload` populates it regardless of extra select columns).

## Relationships
- Record → belongs to Activity
- Record → belongs to Client (optional)
- Record → has many Visits
- Record → has many Payments
- Record → has many Tags (M2M)

## Enums & Constants
| Enum | Values | Source of truth |
|------|--------|-----------------|
| **VisitStatus** (used at BOTH visit and record level) | `waiting`, `visited`, `missed`, `cancelled` | `@memo/domain` |
| ~~RecordStatus (old: pending/confirmed/cancelled/no_show)~~ | ❌ Deprecated — DO NOT USE | Wave 5 implementation drift, see [RecordStatus derivation](#recordstatus-derivation) |
| **RecordSource** | `staff`, `site` | `backend/src/models/enums.py` (GH #761) — provenance of a record, set at creation only |

**Single enum: `VisitStatus`.** Record status is a derived field that mirrors the same values. There is no separate `RecordStatus` enum anywhere in code, schema, or API.

## Acceptance Criteria
- [ ] Capacity check prevents overbooking on create (re-checked on PUT / PATCH visit replacement)
- [ ] seats = len(visits) always
- [ ] Client resolution works (phone-based and ID-based)
- [ ] Visitor resolution works (name-based, ID-based, anonymous)
- [ ] Delete cascades to Visits and Payments
- [ ] custom_price overrides visit prices
- [ ] Record.status is derived from VisitItems.status (never stored, never set by user)
- [ ] API rejects Record payloads with `status` field (422)
- [ ] Record with 0 visits → status = 'waiting'

## Parity Notes
| Backend (Pydantic) | Frontend (Zod) | Match |
|--------------------|-----------------|-------|
| visits: required | visits: required | ✅ (GH #479) |
| VisitItem has name/age/tariff_id | VisitItem mirrors name/age/tariff_id | ✅ (GH #479) |
| seats: not in schema (extra="forbid") | seats: rejected by `.strict()` mirror | ✅ (GH #479) |
| **Record.status: derived, no input field** | **Record.status: derived, no input field** | ✅ (after migration) |
| VisitStatus enum (waiting/visited/missed/cancelled) | VisitStatus enum | ✅ |
| ~~RecordStatus enum (pending/confirmed/...)~~ | removed from the write mirrors (GH #479) | ✅ |

## Master read contract (GH #809)

The master's own-records reads ride the NARROW contract
`/api/v1/my/master/records` (+ `/records/{id}`) — a different contract on
a different endpoint, never the admin addresses with a filter:

- **Admission** — role `master` ONLY (an admin holding a master section
  gets 403: its surface is the admin interface). Narrowing is the scope
  layer (`master_key`; a section-less master = the empty scope, never
  «the whole studio»).
- **Refusals** — the temporary exception (docs/domain-rules/auth.md): a
  foreign EXISTING record → 403 `AUTH_FORBIDDEN`, a missing id → 404. The
  admin addresses keep «чужое = 404».
- **Masking** — the client phone exists in the master serialization ONLY
  masked (`mask_phone`, service layer): `client_phone` is the master
  summary's own field; the full number never leaves the contract.
- **Offline layer 1** — the master LIST queries (schedule range, records
  lists — keys tagged `my-master`) persist per-account for 24 h; by-id
  details (visits/payments composition) never persist — the full tables
  are the online-only block. The cache is served only on a network
  failure; a logout/401/role change clears the storage.
