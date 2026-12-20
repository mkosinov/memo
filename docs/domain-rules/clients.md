# Client — Domain Rules

## Description
A Client is a customer who books master classes. All fields are nullable — a Client can exist with no name, no phone, no email. Clients are archive-aware (archive/restore via dedicated endpoints; hard-delete-with-resolutions per spec GH #207).

## Fields
| Field | Type | Required | Min | Max | Default | Description |
|-------|------|----------|-----|-----|---------|-------------|
| name | string | ❌ | — | 200 | null | Имя клиента |
| phone | string | ❌ | — | 20 | null | Телефон (format not enforced) |
| email | string | ❌ | — | 255 | null | Email (format not enforced) |
| channel | enum | ❌ | — | — | null | telegram / whatsapp / max |
| notification_enabled | boolean | ✅ | — | — | true | Согласие на автоматические оповещения; администратор меняет отдельным PATCH (#592) |

## Cross-field Rules
- None. All fields are independent.

## Invariants
- Client can exist with all null fields
- No uniqueness constraint on phone (duplicates possible)
- Stats (records_count, total_paid, etc.) are computed, not stored

## Business Logic

### Backend
- **Phone lookup (exact):** `GET /api/v1/clients/get?phone=X` (GH #212; was `/clients/search` then `searchClientByPhone`). Exact match on `Client.phone`, active-only (archived rows excluded from the lookup), `phone: Field(min_length=3)` on `ClientPhoneLookupParams` (GH #371 §4.2: the sole query model of the route, injected `Annotated[ClientPhoneLookupParams, Query()]`; before #371 — a scalar `Query(..., min_length=3)` with the same bounds). First-match-or-404 (returns a single `ClientResponse`); no-match → 404 `ErrorCode.CLIENT_NOT_FOUND`. Since GH #221 the record form no longer calls this route (replaced by the digits-mode list filter + save-time resolution — see Frontend); the route itself is unchanged. The empty-string and `<3-char` cases → **422 VALIDATION_ERROR** via the field bounds. The api-client fn is `getClientByPhone(phone)`. The lookup is implemented as a one-shot call to `ClientService.list(phone=...)` (search-predicate wired for `phone` exact-equality), so the same q-bound semantics apply (422 outside 2–100 chars). A 4-char or 5-char phone (above `min_length=3` but below the search `min_length=2` floor for the broader list) is accepted here because the phone param uses its own `min_length=3` — the lookup is a separate code path from the list `?q=`.
- **Stats aggregation:** records_count, last_record, total_paid, missed_records — computed on list
- **`last_record`** = `MAX(Activity.start)` over all active Records of this client (NO status filter — includes cancelled/missed/waiting). Shows the latest activity date among all records the client was booked for. `null` if the client has no active records. Implemented as a correlated scalar subquery in `ClientService` (`last_record_sq`). NOTE: prior to #131 this was called `last_visit` and filtered by `Visit.status='visited'`.
- **`missed_records`** = `COUNT(Record.id) WHERE Record.status='missed' AND Record.is_active=True` (relies on persisted `Record.status` — see `compute_record_status` in `docs/domain-rules/records.md`). Rule: priority visited > missed > cancelled > waiting. A record with 1 visited + 1 missed visit → `Record.status='visited'` → NOT counted in `missed_records`.
- **`last_record_activity`** (upcoming booking): *not implemented yet* — tracked in #133. Would be `MIN(Activity.start)` over active records where `Activity.start > now()`. Distinct from `last_record`: a client may have a `last_record` in the past AND a `last_record_activity` in the future.
- **Filters:** `status` (default `active`; `archived` | `all` — replaces the retired `is_active` query param), `?q=` (GH #212 — see "List `?q=`" below; **renamed from `?search=`**; ILIKE on name/phone/email + full-UUID id), `?id=` (GH #232 — repeated query keys, UUID-only, >`MAX_LIST_IDS`=100 values → 422; typed `id IN (…)` narrowing via the shared `ids_in_predicate` helper; ANDs with `status`/`q`/`phone`; row order stays the endpoint's standard sort, never the address order; the master scope predicate applies BEFORE it, so unreachable clients are silently dropped and D3 masking stays on the narrowed rows), date ranges, record count ranges (`min_records`/`max_records`), missed ranges (`missed_from`/`missed_to`), payment ranges (`min_paid`/`max_paid`). All six numeric stat filters carry `Field(ge=0)` since GH #149 — a negative value → **422 VALIDATION_ERROR** (was a silent SQL no-op); `0` and an omitted param stay legal.
- **Sort columns:** name, records_count, last_record, total_paid, missed_records, created_at, updated_at
- **Pagination:** page (default 1), per_page (default 20, max 100)

### List `?q=` (server `?q=`, GH #212)
Param `q: str | None` declared on `ClientListParams` with `min_length=2` / `max_length=100` via Pydantic `Field` → out-of-range → **422 VALIDATION_ERROR**. Empty/missing `q` is allowed and means "no search filter". Case-insensitive; Cyrillic-safe via the SQLite `lower()` override in `src/db/database.py` (M5).

| Field | Kind | Notes |
|-------|------|-------|
| `Client.name` | substring | ilike `%q%` (case-insensitive) |
| `Client.phone` | substring | ilike `%q%` |
| `Client.email` | substring | **added in GH #212** (was not part of the pre-#212 `?search=` matrix) |
| `Client.id` | uuid | exact equality only when `q` is a full 36-char UUID (case-normalized lowercase). A partial id fragment (e.g. first 8 chars) NEVER matches by id. |

The `q` predicate is applied BEFORE the COUNT in `list_clients_view` (`client.py:246`), so `total` always reflects the q-filtered set — never the unfiltered total. Same goes for every other entity (the matrix is identical in shape). The `phone` exact-lookup route (`GET /api/v1/clients/get?phone=`) is a separate, active-only code path — see "Phone lookup" above.

### List `?phone=` (digits-mode phone filter, GH #221)
Param `phone: str | None` on `ClientListParams`. Non-digits are stripped from the value; the remainder must be **4–15 digits**, otherwise **422 VALIDATION_ERROR** (own bounds, independent of `q`'s 2–100; empty/missing = no filter). Matching mode: **national-digits substring** — query and `Client.phone` are both reduced to digits (leading `7`/`8` dropped when exactly 11 digits remain: RU country/trunk code), and the reduced query must be a **substring anywhere** of the reduced stored phone — so tail-of-number search works (`4567` matches `+79991234567`). `NULL`/empty phones never match. Implemented via the custom SQLite function `memo_phone_national` (registered in `src/db/database.py` next to the `lower()` override, M5 precedent) + `LIKE '%digits%'`; applied in `list_clients_view` before COUNT. Combines with `status`/`q`/pagination as AND (framework pass-through, not a designed combination). Relationship to `q`: `q` stays a literal substring over raw name/phone/email strings; `phone` is the digits-normalized mode — the record-form typeahead uses `phone`, the clients list keeps `q`.
- **Restore:** `POST /api/v1/clients/{id}/restore` (sets `archived: false`, HTTP 200 with body) — spec GH #207. *Previously* restore was via `PATCH /clients/{id}` with explicit `{"is_active": bool}`; that path now 422s (`is_active` removed from all PUT/PATCH schemas — auto-closes #201). Restore-buttons UI parity for Client landed in #207 (closes #198).

### Frontend
- **No required fields** on create/edit
- **Channel select:** telegram, whatsapp, max; unknown/legacy values (e.g. `'instagram'`, `'vk'`, `'website'` from before the enum was tightened) are normalized to «Не указан» in the dropdown display. Save persists `''`/unknown as `null` (save-time allowed-set conversion `['telegram','whatsapp','max'].includes(channel) ? channel : null`). Legacy channel wash-out on the next edit-save is **one-way** — a legacy row saved once loses its channel value forever (to null); GET read tolerance for untouched legacy rows stays (`TestClientChannelTolerance`).
- **Dirty-check:** hasChanges boolean, Save/Cancel buttons disabled when !hasChanges
- **Empty display:** Name → "Дорогой гость", Phone → "Не указан"
- **Deep-link `?clientId=` (#232 — machine narrowing field; supersedes the #216/#231 search-seed):** the address is the **single writer** of narrowing. `/clients?clientId={uuid}` (repeatable: `?clientId=a&clientId=b`) narrows the table by an exact id set via the **machine filter field** `clientIds` on `ClientFilters` (frontend/admin/contexts/ClientsContext.tsx) — never rendered in the search box nor part of its controlled state. Parsing (lib/client-id-param.ts, `parseClientIds`): `getAll('clientId')` → strict per-component UUID validation (8-4-4-4-12 hex, case-insensitive; garbage/spaces/empty dropped; repeats dedup case-insensitively — canonical lowercase kept) → nothing valid left = no param = default filters; otherwise `initialFilters = { clientIds, status: 'all' }` seeded above the provider under the top Suspense boundary (#231 — exactly one narrowed GET; `ids` → repeated `id` query keys in the api-client). Status `all` lets links reach archived clients (#216). **Auto-open rule:** exactly one valid id → ClientCardModal opens automatically from the narrowed row (find-effect, latch `consumedClientIdRef` blocks re-open while that id stays the sole one in the URL — closing never re-opens, leaving the address resets the latch); ≥2 ids → no auto-open ever, cards open by row clicks (US-3). **Live sync:** an effect converges `clientIds` to the URL on every in-tab navigation (mount, back/forward, manual edit, narrowing removal); no reverse flow — filters never write the address. **Modal lifecycle (#232 §3.4):** closing the modal touches neither address nor filters (the old `onClose router.replace` and the dead-link cleanup effect are removed); a dead link shows an empty narrowed table + chip, the address is never wiped silently. The ClientsFilters search input stays controlled (render-adjust pattern); user typing is debounced 300ms and never clobbered by its own commits; «Сбросить фильтры» cancels pending debounce and clears the box.
- **Phone field (#414 → #649 — единый дом `@memo/phone`):** все телефонные точки админки импортируют из пакета `@memo/phone` (ядро: словарь 9 стран RU/BY/KZ/UA/LV/LT/EE/PL/DE, формат, `toCanonicalPhone`, редукция, строгая полнота; поле: `PhoneField` + `CountrySelect`); прямая зависимость `libphonenumber-js` из приложений удалена. Поле — составное `[«+7 ⌄»] │ [остаток] [×]`: эхо набора `AsYouType(страна)`, дефолт RU, caret не управляется; набранный или вставленный «+…» разбирается как международный номер — страна словаря перепривязывает селектор, вне словаря → состояние «без страны» (компакт не определён); неоднозначность «+7» RU/KZ разрешается разбором номера, не кодом. **Полнота — строгая**: `phoneIsComplete` = `isValidPhoneNumber` («возможный», но невалидный номер не полон); строка ошибки у поля: «Некорректный номер — введите его в формате +{код} {шаблон страны}» (шаблон из словаря), пусто → «Введите номер телефона»; в StaffModal валидатор сидит в общем `validate()` и гейтит также PATCH телефона учётки (#348 срабатывает до PUT карточки). **Pristine-правило сохранено:** нетронутое сохранённое значение уходит в БД дословно — без переканонизации и валидации; изменённый номер — компакт «+<код><остаток>» (умещается в `String(20)`); набранная «8» остаётся в остатке, при сохранении редуцируется (trunk-«8» → «+7999…»). **Тайпед-поиск — только форма новой записи админки; на страницах входа (админ, кабинет) его нет — обычное поле:** активные клиенты с 4-й цифры остатка (редукция под выбранной страной, не с дисплея), `GET /api/v1/clients?phone=<digits>&per_page=10` с дебаунсом 300 мс, строка «Имя · телефон» («Без имени»); выбор биндит по id, поле замораживается read-only с очисткой (×). **Сохранение без выбора** (инвариант #221): повторный `?phone=` — бинд по первому совпадению редукции полных цифр с обеих сторон (единое TS-ядро редукции в пакете + Python-зеркало `to_national_digits`); нет совпадения → создание с компактом; сбой запроса → сохранение блокируется (без тихого дубля). **Display:** `formatPhoneDisplay` (разбор → международная группировка; неразбираемое дословно; пусто → пусто) — колонка клиентов, RecordHeader, ClientLabelById, карточка клиента, ClientQuickCard. **Вход админки:** поле без гейта полноты; отправляет компакт при привязке к стране, иначе только цифры; поиск учётки — точная строка → уникальное совпадение редукции → единое сообщение отказа (коллизия редукции, вкл. RU/KZ «+7» → отказ). Поля поиска/фильтров остаются свободным текстом (поиск, не ввод).
- **Web (#649):** вход кабинета и формы записи (приватная + групповая) — на едином поле пакета; `libphonenumber-js` из web удалена, `phones.ts` и `rewriteTrunk8` удалены. `ContactForm` поднимает канонический компакт E.164 любой страны словаря (trunk-«8» редуцирован) — для initiate OTP/звонка и в payload записи: новые записи web хранят компактный E.164 любой из 9 стран словаря.

## Имя клиента на клиентской поверхности (#759)

- **Заглушка.** Слово «Гость» — системная заглушка имени карточки: пишется только при создании карточки на первом входе клиента (подтверждение телефона кодом или звонком) и в запасной ветке входа. Единственный дом — константа `CLIENT_STUB_NAME` (`backend/src/domain/client_names.py`); вписывать это слово в код повторно нельзя.
- **«Клиент ещё не назвал себя»** — имя пустое (`NULL`) или равно заглушке. Правило живёт в одной функции `self_reported_name` того же модуля: для такой карточки она возвращает `NULL`.
- **Чтение.** Правило действует во всех ответах, где сервер отдаёт клиенту его собственное имя (схема `MyClientResponse`): `GET /api/v1/my/client`, `PUT /api/v1/my/client` и подтверждение кода `POST /api/v1/auth/otp/verify` — `name` проходит через `self_reported_name`, клиент с заглушкой видит `null`, а не системное слово, одинаково во всех ответах. Сайту знать текст заглушки не нужно.
- **Запись.** `PUT /api/v1/my/client` с телом `{name}` — клиент называет себя сам. Схема `MyClientNameUpdate` (`extra="forbid"`): одно поле; до проверки длины пробелы по краям обрезаются, пробельные символы внутри схлопываются в один пробел, затем 1–200 знаков (предел колонки); пусто или одни пробелы → 422. **Всегда перезаписывает имя** — прежнее значение не сравнивается ни с чем. То же имя → 200 без записи журнала и без изменения в базе.
- **Владелец только из сессии**: карточка ищется по `clients.user_id` учётки, в теле нет идентификатора — чужую карточку переименовать нельзя; сессия сотрудника не проходит (401). Защита от межсайстной подделки — та же пара, что у записи (`verify_fetch_metadata`, `verify_origin`).
- **Побочные эффекты** — через унаследованный `ClientService.patch` (транзакция обёртки): строка журнала изменений (`audit_logs`, действие `update`, старое и новое значение), сигнал обновления `clients` (открытая админка перечитывает), `updated_at`.
- **Архивированная карточка** переименовывается — проверки архива нет, как и у чтения кабинета.
- **Ограничение частоты**: не более 10 успешных запросов за 15 минут на учётку, сверх — 429 (ответ анти-спама записи); счётчик того же устройства, что у анти-спама записи, но отдельный от него. Паритета с запросом имён мастера и администратора (`PUT /api/v1/my/{master,admin}`, без лимита) здесь нет: клиентская поверхность публична, сотрудник — доверенная сторона.
- Сайт отправляет имя сразу после подтверждения телефона (для уже вошедшего — сразу после «Записаться»), до запроса записи; результат запроса имени на запись не влияет. Договор записи `MyRecordCreate` имени не несёт.

## Master role (#263)

Для роли `master` (спека `docs/specs/2026-09-10-master-role-design.md`):

- **Маска контактов в каждом ответе**: `phone` → последние 4 цифры (`+7 909 123-45-67` → `+• ••• •••-45-67`: все цифры кроме последних четырёх скрыты, код страны не виден — и для не-РФ тоже; короче 4 цифр — маскируется целиком; `null` остаётся `null`), `email` → `null`. Имя и `channel` — видны. Действует на `ClientResponse`, `ClientViewResponse`, телефон в схеме записи, выдачу typeahead. Маска — только чтение: создание/поиск принимают полный номер.
- **Поиск по номеру — по всем активным**: `?phone=` (digits-mode) и `GET /get?phone=` ищут по всей студии (номер = ключ поиска клиента при записи), ответ маскирован.
- **Список без phone-фильтра — только «свои»** клиенты (есть активная запись к активности мастера).
- **POST — разрешён** (201; флоу записи новому клиенту), **мутации существующих (PUT/PATCH/DELETE/archive/restore) — 403** `AUTH_FORBIDDEN`.
- Чужой клиент по id → 404 `CLIENT_NOT_FOUND`.

## API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/clients | List with pagination, filters, sorting — `?status=active` (default) \| `archived` \| `all`, `?q=` substring search (name/phone/email + full-UUID id) — GH #212 (was `?search=`; **email added**; renames `search`→`q`); `?phone=` digits-mode national-substring filter (4–15 digits after strip, 422 outside) — GH #221; `?id=` repeated-key UUID set narrowing (≤100, typed `IN (…)`) — GH #232 |
| GET | /api/v1/clients/get?phone=X | Phone lookup — exact, active-only, 404 `CLIENT_NOT_FOUND` if no match, 422 if `len(phone) < 3` (GH #212; **renamed from `/clients/search?phone=`**) — api-client `getClientByPhone` |
| GET | /api/v1/clients/{id} | Get with stats |
| POST | /api/v1/clients | Create |
| PUT | /api/v1/clients/{id} | Full update |
| PATCH | /api/v1/clients/{id} | Partial update |
| DELETE | /api/v1/clients/{id} | Unified deferred-delete contract (GH #345): `?dry_run=true` превью / commit `{resolutions?, expected}` — сверка внутри транзакции `delete_client` (единственная сущность с разрешимым commit: записи nullify + посетители cascade) |
| POST | /api/v1/clients/{id}/archive | Archive (sets `archived: true`, HTTP 200 with body) — GH #207 |
| POST | /api/v1/clients/{id}/restore | Restore (sets `archived: false`, HTTP 200 with body) — GH #207 (closes #198) |
| GET | /api/v1/clients/{id}/visitors | List client's visitors |
| PUT | /api/v1/my/client | Клиентская поверхность: клиент называет себя — тело `{name}`, всегда перезаписывает имя своей карточки (GH #759; правила — раздел «Имя клиента на клиентской поверхности») |

## Relationships
- Client → has many Visitors
- Client → has many Records
- Client → has many Tags (M2M via client_tags)

## Response field: `archived` (inverted)
The Response schema exposes `archived: bool` instead of `is_active` (inversion: `archived = true` = in archive = `is_active = false`). The DB column stays `is_active`. **Two mapper paths for Client** (not one): the generic `ClientResponse` path AND the manual `ClientViewResponse` builder in `list_clients_view` — both invert; the manual path is a second inversion point that would silently break the Pydantic model at compile time once `is_active` left the schema (spec §3.1). Both paths also share the `?id=` narrowing (GH #232: the generic path via `GenericService._list_stmt`, the view builder via the same `ids_in_predicate` helper) — a second wiring point to update if the filter mechanics ever change. See `_overview.md` → "Archive terminology boundary".

## Enums & Constants
| Enum | Values |
|------|--------|
| Channel | telegram, whatsapp, max |

## Acceptance Criteria
- [ ] All fields nullable
- [ ] Phone search returns exact match
- [ ] Stats computed correctly
- [ ] `DELETE /{id}` with resolutions: records `nullify` (survive, become anonymous — `client_id=null`), visitors `cascade` (deleted), `client_tags` auto-cascade (deleted), `photos` auto-nullified (survive, become owner-less — GH #211). Payments are record-scoped and survive with the nullified records (NOT deleted by the visitors cascade).

## Parity Notes
| Backend (Pydantic) | Frontend (Zod) | Match |
|--------------------|----------------|-------|
| **Create:** all fields optional; `channel: Channel \| None` | **Create:** all fields optional; `channel: string` (free-form) | ⚠️ Create path intentionally lenient (booking auto-create, external flows; spec §3.2) |
| **Update:** `ClientUpdate` — 4 required-nullable fields (`name`/`phone`/`email`/`channel`); `channel: Channel \| None`. **`is_active` REMOVED** (GH #207 §3.2 — auto-closes #201); a PUT body containing `is_active` → 422. | **Update:** `ClientUpdateSchema` — 4 required-nullable fields; `channel: z.enum([...]).nullable()`. **`is_active` REMOVED**; `archived: z.boolean()` added to Response. | ✅ Update path enforces `Channel` enum on both sides (GH #201); #207 removes `is_active` and inverts to `archived` in Response |
| **Response:** `archived: bool` (inverted from `is_active`) on `ClientResponse` AND on the manual `ClientViewResponse` builder in `list_clients_view` (second inversion point — spec §3.1). | **Response:** `archived: z.boolean()` in all Client response schemas (incl. `ClientViewResponse`). | ✅ Parity maintained after the GH #207 inversion |
| `name: str \| None` | `name: z.string().nullable()` | ✅ Update; Create: `name: string (optional)` — ⚠️ empty string vs null (admin converts `'' → null` on save) |

## Archive & delete semantics (GH #207)

Client is one of the 5 archive-aware entities. PUT/PATCH no longer accept `is_active` (auto-closes #178, #201); archive/restore only via `POST /archive` + `POST /restore`. Archive/restore is a single-row `is_active` flip — **no cross-entity write**. The 4 required-nullable personal keys on `ClientUpdate` are unchanged (`name`/`phone`/`email`/`channel` — required-nullable, key must be present, explicit `null` = deliberate clear; omitted key → 422; null renders as «не указан»/«Дорогой гость» and doesn't match phone search). Stats (`records_count`, `total_paid`, …) and payments are computed/joined by `client_id`; wiping personal fields leaves them intact.

### Client FK dependencies (DELETE `/{id}`)

| Relation | Nullable? | Action | User choice? |
|---|---|---|---|
| **records** (client_id) | nullable | **nullify** | **choice: `["nullify"]`** — non-auto; user must include `{"records": "nullify"}` in the resolutions body (missing → 422). Record survives, becomes anonymous (`client_id=null`). |
| **visitors** (client_id) | NOT NULL | **cascade** | **choice: `["cascade"]`** — non-auto; user must include `{"visitors": "cascade"}` (missing → 422). Cascade follows `VisitorService._delete_cascade` (visits → visitor_tags → visitor; photo `visitor_id` dropped in GH #211 — photos not part of this cascade). Payments are NOT part of this cascade (record-scoped, survive with the nullified records — see `cascade_preview` below). |
| **client_tags** (join) | NOT NULL PK | **cascade** (auto) | auto — join table rows deleted automatically; omitted from resolutions body. |
| **photos** (client_id) | nullable | **nullify** (auto) | auto — photo survives, becomes owner-less (GH #211). |
| **User** (clients.user_id) | nullable | **conditional unlink/delete** (auto) | auto — Client-связь снимается. Если User связана со Staff-карточкой, учётка, профиль, настройки и обе аудитории сессий сохраняются; если это была последняя карточка, сценарий явно снимает clients.user_id, удаляет все sessions и профиль/настройки, затем User и карточку в той же транзакции. |

- **`cascade_preview` for the visitors cascade: `{"visits": <count>}` only.** `Payment` is **record-scoped** (`payments.record_id → records.id`); Client→records is *nullify* (records survive, become anonymous), so their payments are NOT part of the visitors cascade and survive with the nullified records. Absent for nullify actions (nothing downstream is hard-deleted). (Spec §5.)
- **DELETE `/{id}` `?dry_run=true` (pure preview, GH #345 §4.1):** existence probe → missing → 404; zero deps → **204 without deleting**; any dep → 409 `has_dependencies` + dependency tree (never modifies rows). The two non-auto nodes carry `items` (records = date one-liners, visitors = names — the `expected` source); the visitors node also carries `cascade_preview`. For a Client with 47 records, 12 visitors (across 45 visits), and 5 client_tags:
  ```json
  {
    "detail": "has_dependencies",
    "dependencies": [
      {"entity": "records", "count": 47, "allowed_actions": ["nullify"], "auto": false, "items": [...]},
      {"entity": "visitors", "count": 12, "allowed_actions": ["cascade"], "auto": false,
       "cascade_preview": {"visits": 45}, "items": [...]},
      {"entity": "client_tags", "count": 5, "allowed_actions": ["cascade"], "auto": true}
    ]
  }
  ```
- **Bare DELETE (no flag, no body) → 422 `expected_state_required`** (GH #345 §4.1): the legacy execute-if-clean path is abolished; the form check precedes the probe (an unknown id gets 422, not 404). A body without `expected` (resolutions-only or unknown-keys-only) → the same 422. `?dry_run=true` + a `resolutions` body → 422 `dry_run_with_resolutions_forbidden`; an expected-only body under dry_run is silently ignored.
- **DELETE `/{id}` (with body `{resolutions?, expected}` — the deferred-delete commit):** `{"resolutions": {"records": "nullify", "visitors": "cascade"}, "expected": {"records": [...], "visitors": [...]}}` (tags + photos + the linked account auto — omitted; `expected` carries the id-sets of the non-auto nodes from the full dry-run tree, §4.2; clean path sends `{"expected": {}}`). The subset verification + execution run in ONE `@transactional` transaction inside the `delete_client` scenario (spec §4.5): expected id-set check (`set(now) ⊆ set(expected)` per non-auto node; mismatch → **409 `stale_dependencies`** + fresh tree — a dep that disappeared mid-window does not block, one that appeared does) BEFORE resolutions validation (stale beats 422, #285 D7). Invalid action → 422 (e.g. `{"records": "cascade"}` — records only allows nullify). Missing a non-auto dep → 422 ("resolution required for entity records/visitors"). Auto deps sent in body are ignored; unknown body keys (with `expected` present) are ignored. On success → 204: **nullify** records (set `client_id=null`) → **cascade** visitors via the extracted `VisitorService._delete_cascade` core on the shared session (NOT a per-visitor `@transactional` loop — atomicity, §8) → **cascade** client_tags → **nullify** photos (set `client_id=null`, auto) → **unlink or conditionally delete** User through `clients.user_id`: preserve User, settings, profile and both audience sessions when a Staff-card link remains; otherwise clear `clients.user_id`, delete all User sessions and profile/settings, delete User, then hard-delete the client row. The event package of the commit names every changed kind: `{clients, records, photos, visitors, client_tags, visits}` (GH #375 — `visits` was formerly suppressed, #327 §8; all marks by dispatch fact, a dep-free client publishes the same set) plus `users` **only when a linked account actually died** (real-rowcount mark — the account-free set stays byte-identical; the `archive_staff` rowcount precedent). (Spec §6.)
- **Result of a successful delete:** records survive with `client_id=null` (anonymous); **payments survive** with their nullified records (record-scoped, NOT deleted by the visitors cascade); photos survive with `client_id=null` (owner-less); visitors + their visits + visitor_tags + client_tags + the Client-card link + the client row are physically gone. The linked User and its settings/profile/all sessions are removed only if no Staff-card link remains.

### Master-only contrast (NOT applicable to Client)

Master archive/restore cascades to the linked User's `is_active` (§4.2, Change 3). Client archive-proof behavior remains: archive/restore stays a single-row `is_active` flip with **no cross-entity write** — the `clients.user_id` link survives, login/booking keep working, the owner is the User. A Client hard-delete removes this link; the User survives if its Staff-card link remains. (See `masters.md` for the Master special case.)
