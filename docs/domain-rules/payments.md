# Payment — Domain Rules

## Целевой контракт товарной оплаты (#922)

Платёж относится ровно к одной цели. В БД это два внешних ключа
`record_id` и `sale_id` с ограничением, что заполнен ровно один из них.
У записи может быть несколько платежей. В #922 подтверждённый товарный заказ
даёт один платёж на итоговую сумму заказа после скидок в целых копейках.
На витрине базовые цены показываются в целых рублях. Корзина показывает
точный итог с копейками при необходимости.
sale_id ссылается на заказ,
а выпуск каждого сертификата связан с его оплаченной позицией, см.
[certificates.md](certificates.md).

> Проект #850 (спека `docs/specs/2026-12-21-cashboxes-850-design.md`) добавляет
> кассы, комиссии и историю операций. Ниже описано текущее поведение до IMPL;
> после реализации правила `PaymentMethod` будут заменены ссылкой на кассу.

## Проектируемый контракт #913 (замена касс #850 на счета и методы оплаты)

Спека `docs/specs/2027-01-01-accounts-payment-methods-913-design.md`, правила в
`docs/domain-rules/accounts.md`. После IMPL #913 `PaymentCreate/Update/Patch/Response`
принимают `payment_method_id` (поле `cashbox_id` удаляется), ответ содержит
`payment_method_id/payment_method_name/account_id/account_name`; адаптер `method`
остаётся. Сервер проверяет доступность метода в локации записи.
Администратору доступен общий журнал `GET /api/v1/payments/journal` (только чтение).

## Контракт #850 (действует до IMPL #913)

После IMPL `PaymentCreate/Update/Patch/Response` добавляют `cashbox_id`,
ответ также содержит `cashbox_name`. Новая оплата требует активную кассу;
старое поле `method` остаётся в /api/v1 как адаптер для трёх встроенных касс.
Новый клиент отправляет `cashbox_id`, старый может отправить `method`;
пользовательская касса отвечает `method = null`. Старые оплаты с
`method = null` остаются без кассы и могут исправляться/назначаться через
PATCH/PUT. В `MyPaymentItem` клиент получает название кассы без данных о
комиссии и балансе. Три старых значения enum мигрируют в одноимённые
встроенные кассы. Прежние acceptance criteria для `method` ниже действуют
только для совместимого адаптера. Правила баланса, комиссии и истории операций — в
`docs/domain-rules/cashboxes.md`.

## Текущее поведение до IMPL #850

## Description
A Payment is a financial transaction for a Record. Payments track how much a client has paid.

## Fields
| Field | Type | Required | Min | Max | Default | Description |
|-------|------|----------|-----|-----|---------|-------------|
| record_id | string | ✅ | — | — | — | FK to Record |
| amount | integer | ✅ | >0 | — | — | Сумма в рублях |
| method | enum | ❌ | — | — | null | Способ оплаты |
| created_at | datetime | ❌ | — | — | now() | Дата создания (client-supplied; если omitted, service defaults to now) |

## Cross-field Rules
- None.

## Invariants
- amount > 0 (enforced by Pydantic Field(gt=0))
- record_id must reference existing Record (FK enforced)
- No validation that total payments <= record price

## Business Logic

### Backend
- **Amount must be positive** (Pydantic `Field(gt=0)` — enforced on both POST and PATCH)
- **Optional `created_at`** on POST: client may supply a timestamp (e.g. from an editable datetime-local input); if omitted, the service defaults to `datetime.now()`. This allows backdating payments.
- Filtered by record_id
- **`?id=` narrowing (GH #371, #232 contract):** repeated query keys on `GET /api/v1/payments`, UUID-only (garbage → 422), ≤100 distinct after dedup (>100 → 422 `too_long`); typed `id IN (…)` narrowing via `ids_in_predicate`, ANDs conjunctively with `record_id` and the master scope (a foreign id in the set stays absent — narrowing never expands visibility); valid-but-unknown → 200 + empty. Entry form (GH #371): one `PaymentListParams(PaginationParams)` model as `Annotated[..., Query()]` — no scalar query siblings (`record_id` stays `str` — pre-conversion annotation kept); the master scope stays a `Depends(get_scope)` sibling, NOT a query field.
- Hard-deleted on Record delete (cascade)

### Frontend
- **Add payment form:** datetime-local input (auto-filled with now, editable) + method select (card/cash/transfer/online) + amount input
- **Amount > 0 guard:** frontend validates `amount > 0` before sending POST/PATCH. On violation: shows error toast "Сумма должна быть больше 0" and does NOT send the request. Matches backend `gt=0` constraint.
- **Delete payment:** Direct API call
- **Financial summary:** totalPaid = sum(payment.amounts), remaining = displayTotal - totalPaid

## Master role (#263)

Для роли `master` (спека `docs/specs/2026-09-10-master-role-design.md`): **полный CUD оплат своих записей** (мастер принимает оплату на месте) — дельта к #247, где мастер имел только read. Скоуп — через `payment → record → activity.master_id = master_key` (своей колонки master_id у оплаты нет): чужие оплаты list не отдаёт, точечные операции → 404; `GET /totals` молча исключает чужие record_id из выдачи (контракт ответа не меняется).

## API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/payments/totals?record_ids=... | Batch aggregate — per-record SUM(amount) for given record IDs |
| GET | /api/v1/payments?record_id=X | List by record |
| GET | /api/v1/payments/{id} | Get |
| POST | /api/v1/payments | Create (body: `record_id`, `amount` gt=0, `method?`, `created_at?` datetime) |
| PUT | /api/v1/payments/{id} | Update (full replace) |
| PATCH | /api/v1/payments/{id} | Partial update (PaymentPatch: `amount?` gt=0, `method?`) → PaymentResponse |
| DELETE | /api/v1/payments/{id} | Единый флоу #324: лист — `?dry_run=true` → 204; голый → 422; тело `{expected:{}}` |

### Batch Aggregate Endpoint: `GET /api/v1/payments/totals`

**Purpose:** Batch aggregate of payment amounts per record — used by the Records page to derive per-record payment status (оплачено/частично/не оплачено) and sorting-by-payment, and by ClientCardModal for per-record statuses in the client history.

**Contract:**
- `record_ids` — repeated query param, e.g. `?record_ids=a&record_ids=b&...`
- Cardinality cap: **max 200** IDs (page-sized sets are ≤100 after #182). Over cap → **422**.
- Empty list (`?record_ids=` with no values) → **200** `{"totals": {}}` (defensive — frontend skips request when no visible records).
- Response: `{"totals": {"<record_id>": <sum_amount>, ...}}` — computed via SQL `WHERE record_id IN (...) GROUP BY record_id` with `SUM(amount)`.
- Records with **no payments** are absent from the map. Frontend treats missing key as 0 → "Не оплачено".

**Hard-delete note:** Payments in this codebase are **hard-deleted** (row physically removed; migration `a1b2c3d4e5f6` dropped the legacy flag column). The aggregate sums all payment rows for the given record IDs with no inactive filter. The caller (RecordsContext) only ever passes IDs of records it has loaded.

**Route-ordering invariant (critical):** The `/totals` route MUST be declared BEFORE `GET /payments/{payment_id}` in the router file. FastAPI resolves static routes before path params only if declared first. See `backend/src/api/v1/payments.py`.

**Implementation pattern:** Module-level async function `get_payment_totals(session, record_ids)` in `backend/src/services/payment.py` — NOT a `PaymentService` class method, NOT via generic repository filters.

**Tests:** 5 backend API tests (multiple records, record without payments, empty record_ids → 200 `{}`, over-cap → 422, mixed results). 1 regression guard test with >100 payments in DB (backend). Frontend tests for RecordsContext totals wiring, RecordsTable status/sort, ClientCardModal per-record statuses.

### Payment-status bucket — shared by display and ORDER BY

Per-record payment status («Оплачено» / «Частично» / «Не оплачено») and the records-list `sort_by=payment` ORDER BY use the **same 3-level bucket**, computed over `paid = SUM(Payment.amount)` (from the totals map) and `total = SUM(Visit.price)`:

| Bucket | Condition | Label |
|--------|-----------|-------|
| 0 | paid ≥ total | Оплачено |
| 1 | 0 < paid < total | Частично |
| 2 | paid = 0 | Не оплачено |

**Backend (#191):** the SQL `case()` expression lives in `RecordService._sort_columns()` (`backend/src/services/record.py`) and is consumed only by the `payment` sort key of `GET /api/v1/records` (records.md list contract). A record with no visits and no payments lands in bucket 0 (`0 ≥ 0`), which matches the frontend display (`paid >= total`).

**Frontend:** RecordsTable and ClientCardModal derive the same labels from the totals map (missing key = paid 0 = «Не оплачено»). Because both paths use identical thresholds (`paid >= total` → 0/«Оплачено», `paid > 0` → 1/«Частично», else → 2/«Не оплачено»), the server sort order and the displayed labels can never disagree.

## Relationships
- Payment → belongs to Record

## Enums & Constants
| Enum | Values |
|------|--------|
| PaymentMethod | cash, card, transfer |

## Acceptance Criteria
- [ ] Amount > 0
- [ ] Method is valid enum value
- [ ] Cascade hard-delete with Record

## Parity Notes
| Backend (Pydantic) | Frontend | Match |
|--------------------|----------|-------|
| amount: gt=0 | amount: explicit `> 0` check with error toast (both POST and PATCH paths) | ✅ |
| method: PaymentMethod enum | method: enum (values match) | ✅ |
| created_at: optional datetime | datetime-local input (auto-filled, editable, sent as ISO 8601) | ✅ |
