"""Record reads (list, view, point get, scope) and record-row operations.

GH #171 Task 6: the multi-entity write flows (create / update / patch /
delete chains) live in the ``usecases.records`` scenarios (Corridor 2 —
canon docs/domain-rules/service-layer.md rule 2); this service is the
narrow owner of the record table:

- reads: ``RecordService.list`` (plain ORM page) and the Corridor 3 free
  function ``list_records_view`` (display composite — GH #217 Task 1,
  ADR 007: free function in the owning service's module; foreign tables
  are read in ONE query, canon rule 8), ``get`` / ``get_scoped``;
- record-row operations: ``create_row`` / ``update_row`` / ``patch_row``
  (no commit — the caller's scenario owns the transaction) and
  ``delete_row_with_tags`` (the owner's own-edge cleanup — ``record_tags``
  bundles + the record row).

The records-list building blocks live at MODULE level (GH #217 Task 1):
``search_fields``, ``_build_list_stmt``, ``_sort_columns`` — shared by
``RecordService.list`` (behavior unchanged) and ``list_records_view``.

No cache marks and no foreign-ORM writes here: visits/payments/clients/
visitors are handled by their owner services behind the scenarios.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from functools import lru_cache
from typing import TYPE_CHECKING, Any, cast

from pydantic import TypeAdapter
from sqlalchemy import Case, ScalarSelect, Select, case, delete, func, select
from sqlalchemy.orm import selectinload

from src.auth.scope import mask_phone
from src.domain.dates import day_range
from src.domain.sorting import SortExpr, SortKeyMap, SortKeySpec, apply_sort
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.client import Client
from src.models.enums import RecordSource
from src.models.location import Location
from src.models.master import Master
from src.models.payment import Payment
from src.models.record import Record
from src.models.service import Service
from src.models.staff import Staff
from src.models.tariff import Tariff
from src.models.visit import Visit
from src.models.visitor import Visitor
from src.repositories.record import RecordRepository, get_record_repository
from src.repositories.search import SearchField, ids_in_predicate, search_predicate
from src.schemas.common import PaginatedResponse
from src.schemas.my_master import (
    MyMasterRecordDetail,
    MyMasterRecordListParams,
    MyMasterRecordSummary,
    MyMasterVisitRow,
)
from src.schemas.record import (
    RecordCreate,
    RecordListParams,
    RecordResponse,
    RecordUpdate,
    RecordViewResponse,
    VisitResponse,
)
from src.services.generic import GenericService
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.ext.asyncio import AsyncSession

    # Alias import keeps the builtin ``list`` usable in the class body
    # (``RecordService.list`` shadows it) — see its definition in
    # ``src/repositories/generic.py``.
    from src.repositories.generic import ModelList

# Serializes a datetime EXACTLY as a Pydantic ``datetime`` model field does
# (pydantic emits ``Z`` for UTC-aware values where bare ``isoformat()``
# would emit ``+00:00``) — used for ``activity_start`` byte-parity with
# ``ActivityResponse.start`` (GH #213 §4).
_DT_JSON = TypeAdapter(datetime)


def _dt_json(value: datetime | None) -> str | None:
    """Pydantic-faithful datetime → ISO string (None → None)."""
    if value is None:
        return None
    return cast("str", _DT_JSON.dump_python(value, mode="json"))


def map_record(record: Record) -> RecordResponse:
    """Map a Record ORM object to RecordResponse with nested visits.

    Service-owned mapping (photos precedent, GH #213): the records router
    imports this, and the ``list_records_view`` free function reuses it
    for the base fields of each view row (``visits`` already loaded via
    selectinload).
    """

    def _dt_to_str(dt: datetime | None) -> str:
        if dt is None:
            return ""
        return dt.isoformat()

    visits = [
        VisitResponse(
            id=v.id,
            record_id=v.record_id,
            visitor_id=v.visitor_id,
            tariff_id=v.tariff_id,
            price=v.price,
            custom_price=v.custom_price,
            status=v.status,
            created_at=_dt_to_str(v.created_at),
            updated_at=_dt_to_str(v.updated_at),
        )
        for v in record.visits
    ]

    return RecordResponse(
        id=record.id,
        activity_id=record.activity_id,
        client_id=record.client_id,
        status=record.status,
        seats=record.seats,
        comment=record.comment,
        custom_price=record.custom_price,
        # The column is typed Mapped[str] (plan verbatim); the stored value is
        # always a valid RecordSource — coerce for the required schema field.
        source=RecordSource(record.source),
        created_at=_dt_to_str(record.created_at),
        updated_at=_dt_to_str(record.updated_at),
        visits=visits,
    )


# GH #212 search matrix (spec §5.2 records row): substring over the
# client's name/phone/email and the service title; exact record.id when
# q parses as a full UUID. The search joins (Client / Service, both LEFT
# OUTER — client_id is nullable) are added ONLY when q is present, so the
# default query plan is unchanged.
#
# GH #217 Task 1: module-level shared brick — used by ``_build_list_stmt``
# for BOTH ``RecordService.list`` and the ``list_records_view`` free
# function (the class no longer carries its own copy).
search_fields = [
    SearchField(Client.name),
    SearchField(Client.phone),
    SearchField(Client.email),
    SearchField(Service.title),
    SearchField(Record.id, kind="uuid"),
]


def _build_list_stmt(
    params: RecordListParams, master_key: str | None = None,
) -> Select[tuple[Record]]:
    """Assemble the shared records-list query (GH #213 DRY-glue; module
    level since GH #217 Task 1 — shared by ``RecordService.list`` and the
    ``list_records_view`` free function).

    Activity INNER join + business filters + ``q`` predicates (Client /
    Service LEFT OUTER joins ONLY when ``q`` is present) + eager visits.
    ``list()`` and ``list_records_view()`` share this builder — the view
    is the same query plus extra labeled display columns (§5).

    GH #263 T2 (D2): ``master_key`` (the requester's scope) ANDs
    conjunctively with the client-supplied ``params.master_id`` — a
    master filtering by someone else's key gets an EMPTY result, never
    the other master's rows; ``None`` (admin) adds nothing.
    """
    stmt = (
        select(Record)
        .join(Activity, Record.activity_id == Activity.id)
        .options(selectinload(Record.visits))
    )
    # --- Server scope (GH #263) — conjunctive with everything below ---
    if master_key is not None:
        stmt = stmt.where(Activity.master_id == master_key)
    # GH #232 §3.1: typed ``?id=`` set narrowing — AFTER the scope
    # predicate (scope inherited), shared helper, one line.
    id_pred = ids_in_predicate(Record.id, params.id)
    if id_pred is not None:
        stmt = stmt.where(id_pred)
    # --- Filter ---
    from_dt, to_dt = day_range(params.date_from, params.date_to)
    if from_dt is not None:
        stmt = stmt.where(Activity.start >= from_dt)
    if to_dt is not None:
        stmt = stmt.where(Activity.start <= to_dt)
    if params.location_id is not None:
        stmt = stmt.where(Activity.location_id == params.location_id)
    if params.service_id is not None:
        stmt = stmt.where(Activity.service_id == params.service_id)
    if params.master_id is not None:
        stmt = stmt.where(Activity.master_id == params.master_id)
    if params.status is not None:
        stmt = stmt.where(Record.status == params.status)
    if params.client_id is not None:
        stmt = stmt.where(Record.client_id == params.client_id)
    if params.activity_id is not None:
        stmt = stmt.where(Record.activity_id == params.activity_id)
    # --- Search (GH #212) — joins only when q present ---
    # The stmt already joins Activity (inner, for date/filters/sorts); the
    # Service outerjoin reuses it — Activity is never double-joined.
    if params.q:
        stmt = (
            stmt.outerjoin(Client, Record.client_id == Client.id)
                .outerjoin(Service, Activity.service_id == Service.id)
                .where(search_predicate(params.q, search_fields))
        )
    return stmt

# ─── GH #367 Task 6: module-level sort-map builders ──────────────────────────
#
# Per-key correlated scalar subqueries, hoisted from ``_sort_columns`` as
# module-level builders: the ``_RECORD_SORT_KEYS`` map (below) must be
# importable at module level for the CI drift guard
# (tests/domain/test_sorting.py — Literal == map). Builders return FRESH
# instances per call: one scalar_subquery object must not be planted into
# several clauses of one statement, and ``list_records_view`` adds its own
# display copies of the same shapes.
def _client_name_sq() -> ScalarSelect[Any]:
    return (
        select(Client.name)
        .where(Record.client_id == Client.id)
        .correlate(Record)
        .scalar_subquery()
    )


def _service_title_sq() -> ScalarSelect[Any]:
    return (
        select(Service.title)
        .where(Activity.service_id == Service.id)
        .correlate(Activity)
        .scalar_subquery()
    )


# GH #266: master name sorts resolve through the extension → card
# join (names live on Staff; Master keeps only staff_id PK).
def _master_last_sq() -> ScalarSelect[Any]:
    return (
        select(Staff.last_name)
        .join(Master, Master.staff_id == Staff.id)
        .where(Activity.master_id == Master.staff_id)
        .scalar_subquery()
    )


def _master_first_sq() -> ScalarSelect[Any]:
    return (
        select(Staff.first_name)
        .join(Master, Master.staff_id == Staff.id)
        .where(Activity.master_id == Master.staff_id)
        .scalar_subquery()
    )


def _location_name_sq() -> ScalarSelect[Any]:
    return (
        select(Location.title)
        .where(Location.id == Activity.location_id)
        .scalar_subquery()
    )


def _total_price_sq() -> ScalarSelect[Any]:
    return (
        select(func.coalesce(func.sum(Visit.price), 0))
        .where(Visit.record_id == Record.id)
        .scalar_subquery()
    )


def record_total_price(visits: Iterable[Visit]) -> int:
    """Sum of the record's visit prices — the Python twin of the SQL total.

    GH #482 (spec §3.2): the SINGLE semantics point of the record total
    for Python consumers (the ``new_record`` snapshot's ``total_price``).
    Mirrors ``_total_price_sq`` exactly: ``COALESCE(SUM(visit.price), 0)``
    — ``custom_price`` is NOT included (parity with the lists), ``None``
    prices are skipped like SQL ``SUM`` skips NULLs, no visits → 0.
    """
    return sum(v.price for v in visits if v.price is not None)


def _paid_sum_sq() -> ScalarSelect[Any]:
    return (
        select(func.coalesce(func.sum(Payment.amount), 0))
        .where(Payment.record_id == Record.id)
        .scalar_subquery()
    )


def _payment_bucket() -> Case[Any]:
    paid_sum = _paid_sum_sq()
    total_price = _total_price_sq()
    return case(
        (paid_sum >= total_price, 0),
        (paid_sum > 0, 1),
        else_=2,
    )


# Named (non-anonymous) visit count as a correlated subquery — the
# list is paginated, so guests-sorting must live in SQL. Under the
# unified model (#257) this is the exact continuation of the old
# ``seats - anonym_visits`` (== live visits count): ALL named visits
# count as "guests" regardless of status; anonymous visits
# (visitor_id IS NULL) don't.
def _named_visits_count_sq() -> ScalarSelect[Any]:
    return (
        select(func.count())
        .select_from(Visit)
        .where(Visit.record_id == Record.id, Visit.visitor_id.is_not(None))
        .correlate(Record)
        .scalar_subquery()
    )


# The records sort map (entity content, GH #367 §4.2): all keys canonical
# (asc → nullsfirst / desc → nullslast — exactly the pre-#367 inline
# behavior). ``RecordSortBy`` Literal (schema, 422) guarantees a valid
# key; ``apply_sort``'s ``UnknownSortKeyError`` is the direct-call safety
# net. The map's subquery instances appear ONCE per statement (ORDER BY
# only) — the view's display columns are separate builder calls.
_RECORD_SORT_KEYS: SortKeyMap = {
    "date": SortKeySpec([Activity.start]),
    "client": SortKeySpec([_client_name_sq()]),
    "service": SortKeySpec([_service_title_sq()]),
    "master": SortKeySpec([_master_last_sq(), _master_first_sq()]),
    "location": SortKeySpec([_location_name_sq()]),
    "guests": SortKeySpec([_named_visits_count_sq()]),
    "status": SortKeySpec([Record.status]),
    "total": SortKeySpec([_total_price_sq()]),
    "payment": SortKeySpec([_payment_bucket()]),
}


def _sort_columns(params: RecordListParams) -> list[SortExpr]:
    """Sort map → ORDER BY expressions via the shared resolver (#191,
    mirrors the deleted client-side comparator; collation note: SQLite
    BINARY ≠ localeCompare). Module level since GH #217 Task 1 — shared
    brick of ``RecordService.list`` and the ``list_records_view`` free
    function.

    GH #367 Task 4: the map is a ``SortKeyMap`` (entity content stays
    here) and the direction/nulls/tail application routes through the
    shared resolver ``apply_sort`` (spec §4.2/§4.3) with the
    ``Record.id`` tie-break. Nulls policy is ``canonical`` for ALL keys
    — exactly the pre-#367 inline behavior (asc → nullsfirst / desc →
    nullslast), byte-identical application. Task 6 hoisted the map to
    module level (``_RECORD_SORT_KEYS``) for the CI drift guard
    (Literal == map, tests/domain/test_sorting.py).

    The Client/Service name subqueries carry explicit ``correlate()``:
    when ``q`` outerjoins those tables into the enclosing query,
    auto-correlation would strip them from the subquery FROM → no FROM
    left → InvalidRequestError (500) on ``q`` + client/service sorts
    (GH #213 regression pin — same treatment as the view display
    columns)."""
    return apply_sort(_RECORD_SORT_KEYS, params.sort_by, params.sort_order, Record.id)


class RecordService(GenericService[RecordCreate, RecordUpdate, RecordResponse]):
    """Record service with nested visit management.

    The display composite of the records table lives in the module-level
    ``list_records_view`` free function (Corridor 3 — GH #217 Task 1,
    ADR 007); the class keeps the plain ORM page (``list``) and the
    record-row operations.
    """

    # Narrowed repository contract (annotation-only): the factory below
    # injects the OWNER ``RecordRepository`` — the own-edge bulk commands
    # (``delete_tags_by_record_*`` / ``delete_rows_by_ids``) live there.
    _repository: RecordRepository

    def __init__(
        self,
        repository: RecordRepository,
        model: type[Record],
    ) -> None:
        super().__init__(repository, model, response_schema=RecordResponse)

    # GH #171: ``list``/``get`` deliberately REPLACE the GenericService
    # signatures (raw ORM ``Record`` page with a params object / scoped
    # point get) — the validated-schema contract does not apply to the
    # owner service's reads. Documented, intentional override narrowing.
    async def list(  # type: ignore[override]
        self, db_session: AsyncSession, params: RecordListParams,
        master_key: str | None = None,
    ) -> PaginatedResponse[Any]:  # items are ORM Record instances
        """Return a paginated page of records (ORM items, visits eagerly loaded).

        Filter → Sort → Paginate, fully server-side (#191).
        Business filters are hand-written in the module-level
        ``_build_list_stmt`` (G1a principle); pagination/date mechanics
        are shared helpers (BaseRepository.list_entity, day_range).
        ``master_key`` — the per-master scope (GH #263); see the builder.
        """
        stmt = _build_list_stmt(params, master_key=master_key)
        # --- Sort (whitelist map) + Paginate (COUNT before ORDER BY) ---
        items, total = await self._repository.list_entity(
            db_session,
            stmt,
            order_by=_sort_columns(params),
            limit=params.per_page,
            offset=(params.page - 1) * params.per_page,
        )
        return PaginatedResponse.model_construct(
            items=items, total=total, page=params.page, per_page=params.per_page
        )

    async def get_scoped(
        self, db_session: AsyncSession, id: str, master_key: str | None
    ) -> Record | None:
        """Point get with the per-master scope in ONE query (GH #263 T2).

        Join record → activity and fold ``Activity.master_id == master_key``
        into the same SELECT (visits eagerly loaded) — a scoped master gets
        ``None`` for чужие records, indistinguishable from missing (route
        renders 404; 404-fast-path, plan T7). ``master_key=None`` (admin)
        → unfiltered.
        """
        stmt = (
            select(Record)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Record.id == id)
            .options(selectinload(Record.visits))
        )
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def get(  # type: ignore[override]
        self, db_session: AsyncSession, id: str
    ) -> Record | None:
        """Return a record by ID with visits eagerly loaded (raw ORM)."""
        result = await db_session.execute(
            select(Record)
            .where(Record.id == id)
            .options(selectinload(Record.visits))
        )
        return result.scalar_one_or_none()

    async def delete_row_with_tags(self, db_session: AsyncSession, record_id: str) -> None:
        """Remove a record's OWN tag bundles + the record row — WITHOUT committing.

        GH #171 Task 5 scenario building block (no transaction; canon
        docs/domain-rules/service-layer.md rules 1, 3-4): the caller's
        scenario owns the transaction boundary and the commit. The
        ``record_tags`` join rows are the record's OWN child links without
        a lifecycle of their own (rule 1), so their bulk delete lives in
        the owner repository (``RecordRepository.delete_tags_by_record_id``
        — ONE set-based statement, #171 Task 1) and runs BEFORE the row
        (the join's FKs carry no ondelete action — #194). The row goes by
        a bulk ``DELETE ... WHERE id`` statement (no instance-delete
        switch); the whole cascade is orchestrated by the
        ``usecases.records.delete_record`` scenario (GH #171 Task 5).
        No event marks here — "records" is the scenario's own-entity mark.
        """
        await self._repository.delete_tags_by_record_id(db_session, record_id)
        await db_session.execute(delete(Record).where(Record.id == record_id))

    async def delete_rows_with_tags_bulk(
        self, db_session: AsyncSession, record_ids: ModelList[str],
    ) -> None:
        """Remove the given records' OWN tag bundles + rows — WITHOUT committing.

        Bulk sibling of ``delete_row_with_tags`` for the activity-delete
        scenario (GH #325; canon docs/domain-rules/service-layer.md rules
        1, 3-4): the caller's scenario owns the transaction boundary and
        the commit. TWO set-based commands, both bulk over the id set and
        both living in the owner repository: the ``record_tags`` links go
        FIRST (``RecordRepository.delete_tags_by_record_ids`` — the join's
        FKs carry no ondelete action, #194), then the rows
        (``RecordRepository.delete_rows_by_ids``). An empty id set is a
        no-op (no query issued). Marks "records" (own rows) AND "tags"
        (the record_tags join rows) so the scenario publishes one
        consistent event batch; outside an active transaction the marks
        are a no-op.
        """
        if not record_ids:
            return
        await self._repository.delete_tags_by_record_ids(db_session, record_ids)
        await self._repository.delete_rows_by_ids(db_session, record_ids)
        mark_changed("records")
        mark_changed("tags")  # record_tags join rows

    async def create_row(
        self,
        db_session: AsyncSession,
        *,
        activity_id: str,
        client_id: str | None,
        seats: int,
        comment: str | None = None,
        custom_price: int | None = None,
        notify: bool = False,
        source: RecordSource = RecordSource.STAFF,
    ) -> Record:
        """Insert ONE record row — WITHOUT committing, no recalculation.

        GH #171 Task 3: the row-level remainder of the former
        ``RecordService.create`` — the find-or-create / visit-insert /
        recalculation orchestration moved to the ``create_record``
        scenario (usecases, Corridor 2 — canon
        docs/domain-rules/service-layer.md rules 2, 5, 6). This is the
        owner service's own-entity row op (rule 1): add + flush so the
        caller's scenario gets a populated ``id``; the transaction
        boundary, the visit batch, and the recalculation timing belong
        to the scenario. Value-typed parameters — no foreign
        ORM/schema objects.

        ``notify`` (GH #482 §3.3): the scenario has already applied the
        actor gate; the value is FIXED here at creation (no edit path
        ever rewrites it).
        """
        record = Record(
            activity_id=activity_id,
            client_id=client_id,
            status="pending",
            seats=seats,
            comment=comment,
            custom_price=custom_price,
            notify=notify,
            source=source,
        )
        db_session.add(record)
        await db_session.flush()
        return record

    async def update_row(
        self,
        db_session: AsyncSession,
        id: str,
        *,
        activity_id: str,
        client_id: str | None,
        comment: str | None,
        custom_price: int | None,
        existing: Record,
    ) -> Record:
        """Apply the scalar field writes of a full update — WITHOUT
        committing, no visit handling, no recalculation.

        GH #171 Task 4: the row-level remainder of the former
        ``RecordService.update`` — the visit delete/recompute/capacity/
        re-insert orchestration moved to the ``update_record`` scenario
        (usecases, Corridor 2 — canon docs/domain-rules/service-layer.md
        rules 2, 5). This is the owner service's own-entity row op
        (rule 1): write the PUT scalar fields + ``updated_at`` to the
        caller's row, flush. The transaction boundary, the visit
        batch, and the recalculation timing belong to the scenario.
        Value-typed parameters — no foreign ORM/schema objects. The
        single row exception (GH #380 "one read per mutation", made
        mandatory by GH #470 — the self-read fallback had no callers):
        ``existing`` — the service's OWN row, already read in the same
        session/transaction by the caller (e.g. for the journal
        "before"-snapshot).

        Raises:
            ValueError: ``existing.id`` does not match the requested
                ``id`` — a caller programming error (the row belongs
                to another record), not user input.
        """
        if existing.id != id:
            raise ValueError(
                f"update_row: existing row id {existing.id!r} does "
                f"not match the requested id {id!r}"
            )
        record = existing

        record.activity_id = activity_id
        record.client_id = client_id
        record.comment = comment
        record.custom_price = custom_price
        record.updated_at = utc_now()
        await db_session.flush()
        return record

    async def patch_row(
        self,
        db_session: AsyncSession,
        id: str,
        fields: dict[str, str | int | None],
        *,
        existing: Record,
    ) -> Record:
        """Apply the EXPLICITLY-SENT scalar fields of a partial update —
        WITHOUT committing, no visit handling, no recalculation.

        GH #171 Task 4: the row-level remainder of the former
        ``RecordService.patch`` — the seats_changed visit orchestration
        moved to the ``patch_record`` scenario (usecases, Corridor 2 —
        canon rules 2, 5). ``fields`` is the caller's
        ``model_dump(exclude_unset=True)`` restricted to the scalar keys
        (``comment`` / ``custom_price``) — only those are written, plus
        ``updated_at``. A missing row is the caller's concern — the
        scenario reads ``existing`` itself and returns None before the
        call. Value-typed input only. The single row exception (GH #380
        "one read per mutation", made mandatory by GH #470 — the
        self-read fallback had no callers): ``existing`` — the
        service's OWN row, already read in the same session/transaction
        by the caller.

        Raises:
            ValueError: ``existing.id`` does not match the requested
                ``id`` — a caller programming error (the row belongs
                to another record), not user input.
        """
        if existing.id != id:
            raise ValueError(
                f"patch_row: existing row id {existing.id!r} does "
                f"not match the requested id {id!r}"
            )
        record = existing

        # Per-key value types come from ``RecordPatch`` (comment is
        # ``str | None``, custom_price is ``int | None``); the dict-level
        # type cannot express it without pushing a TypedDict into the
        # usecases caller.
        if "comment" in fields:
            record.comment = cast("str | None", fields["comment"])
        if "custom_price" in fields:
            record.custom_price = cast("int | None", fields["custom_price"])
        record.updated_at = utc_now()
        await db_session.flush()
        return record


@lru_cache
def get_record_service() -> RecordService:
    """Returns a singleton RecordService over the OWNER repository (GH #171 T1).

    The specialized ``RecordRepository`` subclasses ``BaseRepository``, so
    the generic CRUD surface is unchanged — and the service's own-edge
    commands (``delete_tags_by_record_id``) execute through the owner repo.
    """
    return RecordService(get_record_repository(), Record)


async def list_records_view(
    db_session: AsyncSession,
    params: RecordListParams,
    master_key: str | None = None,
) -> PaginatedResponse[RecordViewResponse]:
    """Return a records page enriched with display fields (GH #213 §5).

    Corridor 3 free function (canon rule 8 / ADR 007, GH #217 Task 1 —
    behavior-for-behavior move of the former ``RecordService.list_view``
    method; the records table's display composite has no owning
    repository, so it stays a free function in the record service module,
    executed through the repo list mechanics).

    Same query as ``RecordService.list`` — shared module-level
    ``_build_list_stmt`` + shared ``_sort_columns`` whitelist (US-5/US-6
    parity) — plus 8 labeled display columns, riding the owner repo
    ``list_custom`` row-tuple core (ADR 007 execution-path rule:
    "page of rows + total" rides the repository list mechanics).
    Display resolution carries NO ``is_active`` filters: archived
    entities resolve their names (US-3). Rows map via ``map_record``
    on the ORM entity in ``row[0]`` (visits included — selectinload
    populates them regardless of extra select columns) + named-label
    unpacking for the display fields.

    GH #263 T2: ``master_key`` (the requester's scope, passed from the
    route via ``get_scope``) ANDs conjunctively with the client-supplied
    filters in the shared builder — a master sees ONLY his own records;
    ``None`` (admin) adds nothing. Access guards stay in the route.
    """
    # Explicit correlate() pins each subquery to correlate ONLY against
    # its outer table (Record / Activity): auto-correlation would also
    # strip the dictionary table (clients/services/...) from the FROM
    # whenever the ``q`` outerjoins add it to the enclosing query —
    # leaving the subquery with no FROM → InvalidRequestError (GH #213).
    client_name = (
        select(Client.name)
        .where(Record.client_id == Client.id)
        .correlate(Record)
        .scalar_subquery()
    )
    service_title = (
        select(Service.title)
        .where(Activity.service_id == Service.id)
        .correlate(Activity)
        .scalar_subquery()
    )
    # GH #266 (D9): master display fields survive the restructuring —
    # Activity.master_id now targets masters.staff_id (the extension
    # row), while the person's names moved to the staff card. The
    # scalar-subquery shape is kept: names resolve via the extension →
    # staff join, color straight off the extension. No is_active
    # filters (US-3: archived cards still resolve).
    master_name = (
        select(Staff.last_name + " " + Staff.first_name)
        .join(Master, Master.staff_id == Staff.id)
        .where(Activity.master_id == Master.staff_id)
        .correlate(Activity)
        .scalar_subquery()
    )
    location_name = (
        select(Location.title)
        .where(Activity.location_id == Location.id)
        .correlate(Activity)
        .scalar_subquery()
    )
    master_color = (
        select(Master.color)
        .where(Activity.master_id == Master.staff_id)
        .correlate(Activity)
        .scalar_subquery()
    )
    paid = (
        select(func.coalesce(func.sum(Payment.amount), 0))
        .where(Payment.record_id == Record.id)
        .correlate(Record)
        .scalar_subquery()
    )
    stmt = _build_list_stmt(params, master_key=master_key).add_columns(
        client_name.label("client_name"),
        Activity.start.label("activity_start"),
        Activity.is_private.label("is_private"),
        service_title.label("service_title"),
        master_name.label("master_name"),
        location_name.label("location_name"),
        master_color.label("master_color"),
        paid.label("paid"),
    )
    rows, total = await get_record_repository().list_custom(
        db_session,
        stmt,
        order_by=_sort_columns(params),
        limit=params.per_page,
        offset=(params.page - 1) * params.per_page,
    )
    items: list[RecordViewResponse] = []
    for row in rows:
        view = RecordViewResponse.model_validate(map_record(row[0]))
        view.client_name = row.client_name
        view.activity_start = _dt_json(row.activity_start)
        view.service_title = row.service_title
        view.master_name = row.master_name
        view.location_name = row.location_name
        view.master_color = row.master_color
        view.is_private = bool(row.is_private)
        view.paid = row.paid
        items.append(view)
    return PaginatedResponse.model_construct(
        items=items, total=total, page=params.page, per_page=params.per_page
    )


# ─── #809 — the master's own-records read contract (/my/master/records) ────────


class MyMasterRecordOutcome(StrEnum):
    """The 403/404 distinction of the master data contract (#809).

    The admin surfaces fold «foreign» and «missing» into one 404
    (404-fast-path canon, GH #263); the #809 contract deliberately
    SPLITS them (owner decision: REST semantics on the new contract —
    docs/domain-rules/auth.md «временное исключение»): a foreign
    EXISTING record answers 403, a missing id 404. ``FOREIGN`` also
    covers the empty-scope sentinel (a section-less master's key
    matches no activity) and a record whose activity row vanished.
    """

    NOT_FOUND = "not_found"
    FOREIGN = "foreign"
    OWN = "own"


def _my_master_display_columns() -> dict[str, Any]:
    """Labeled display columns of the master records read (#809).

    Shared by ``list_my_master_records`` (added to the page stmt) and
    ``get_my_master_record`` (the single-row select). Names resolve with
    NO ``is_active`` filters (US-3 — archived entities still resolve).
    The client phone rides RAW here; the mask is applied ONCE at the
    response-mapping boundary (``mask_phone``) — never on the column.
    """
    return {
        "client_name": (
            select(Client.name)
            .where(Record.client_id == Client.id)
            .correlate(Record)
            .scalar_subquery()
        ).label("client_name"),
        "client_phone": (
            select(Client.phone)
            .where(Record.client_id == Client.id)
            .correlate(Record)
            .scalar_subquery()
        ).label("client_phone"),
        "activity_start": Activity.start.label("activity_start"),
        "service_title": (
            select(Service.title)
            .where(Activity.service_id == Service.id)
            .correlate(Activity)
            .scalar_subquery()
        ).label("service_title"),
        "location_name": (
            select(Location.title)
            .where(Activity.location_id == Location.id)
            .correlate(Activity)
            .scalar_subquery()
        ).label("location_name"),
        "paid": (
            select(func.coalesce(func.sum(Payment.amount), 0))
            .where(Payment.record_id == Record.id)
            .correlate(Record)
            .scalar_subquery()
        ).label("paid"),
    }


def _my_master_visit_rows(
    visits: Iterable[VisitResponse], names: dict[str, str]
) -> list[MyMasterVisitRow]:
    """Map eager-loaded visits to the master composition rows (#809).

    ``visitor_name`` resolves from the pre-fetched bulk ``{id: name}``
    map (ONE bounded query per page — the ``_populate_service_titles``
    shape); an unknown/anonymous visitor renders ``None`` (the client
    line, #808 feed shape). ``tariff_title`` is NOT resolved here —
    only the detail path fills it.
    """
    return [
        MyMasterVisitRow(
            id=v.id,
            visitor_id=v.visitor_id,
            visitor_name=names.get(v.visitor_id) if v.visitor_id else None,
            status=v.status,
            price=v.price,
            custom_price=v.custom_price,
        )
        for v in visits
    ]


async def _my_master_visitor_names(
    db_session: AsyncSession, visits: Iterable[VisitResponse]
) -> dict[str, str]:
    """``{visitor_id: name}`` for the page's visits in ONE query (#809)."""
    ids = {v.visitor_id for v in visits if v.visitor_id}
    if not ids:
        return {}
    rows = await db_session.execute(
        select(Visitor.id, Visitor.name).where(Visitor.id.in_(ids))
    )
    return {row[0]: row[1] for row in rows.all()}


def _my_master_summary(
    record: RecordResponse, row: Any, names: dict[str, str]
) -> MyMasterRecordSummary:
    """Assemble the narrow summary from a mapped record + display row (#809).

    ``total`` = ``Σ(visit.custom_price ?? price)`` — the «Мест»/cost canon
    (the mobile list's total semantics); the phone is masked HERE, at the
    serialization boundary.
    """
    return MyMasterRecordSummary(
        id=record.id,
        activity_id=record.activity_id,
        client_name=row.client_name,
        client_phone=mask_phone(row.client_phone),
        activity_start=_dt_json(row.activity_start),
        service_title=row.service_title,
        location_name=row.location_name,
        status=record.status,
        seats=record.seats,
        total=sum(
            v.custom_price if v.custom_price is not None else v.price
            for v in record.visits
        ),
        paid=row.paid,
        comment=record.comment,
        visits=_my_master_visit_rows(record.visits, names),
    )


async def list_my_master_records(
    db_session: AsyncSession,
    *,
    master_key: str,
    params: MyMasterRecordListParams,
) -> PaginatedResponse[MyMasterRecordSummary]:
    """The master's own records page as the narrow summary schema (#809).

    Corridor-3 read composite: the shared ``_build_list_stmt`` carries
    the scope conjunctively with the filters (the ``activity_id``
    narrowing of ANOTHER master's activity yields an empty page, never
    foreign rows — the existing #263 AND-rule); the date bounds are
    REQUIRED at the schema level. Fixed server-side sort: date, newest
    day first (the screen groups by days from the nearest — no client
    sort surface on the master screen).
    """
    inner = RecordListParams(
        page=params.page,
        per_page=params.per_page,
        date_from=params.date_from,
        date_to=params.date_to,
        activity_id=params.activity_id,
        sort_by="date",
        sort_order="desc",
    )
    stmt = _build_list_stmt(inner, master_key=master_key).add_columns(
        *_my_master_display_columns().values()
    )
    rows, total = await get_record_repository().list_custom(
        db_session,
        stmt,
        order_by=_sort_columns(inner),
        limit=params.per_page,
        offset=(params.page - 1) * params.per_page,
    )
    names: dict[str, str] = {}
    first_pass = [map_record(row[0]) for row in rows]
    if first_pass:
        names = await _my_master_visitor_names(
            db_session, [v for r in first_pass for v in r.visits]
        )
    items = [
        _my_master_summary(record, row, names)
        for record, row in zip(first_pass, rows, strict=True)
    ]
    return PaginatedResponse.model_construct(
        items=items, total=total, page=params.page, per_page=params.per_page
    )


async def get_my_master_record(
    db_session: AsyncSession, record_id: str, master_key: str
) -> tuple[MyMasterRecordOutcome, Record | None]:
    """Point get for the master data contract with the 403/404 split (#809).

    TWO reads by design (the admin 404-fast-path folds the two cases —
    this contract must distinguish them): the existence probe (visits
    eagerly loaded, reused by the caller for the response) and the ONE
    scalar owner probe (``activities.master_id``). ``master_key`` is
    always non-None here (the router's guard admits role master only;
    the sentinel matches nothing → ``FOREIGN``).
    """
    record = (
        await db_session.execute(
            select(Record)
            .where(Record.id == record_id)
            .options(selectinload(Record.visits))
        )
    ).scalar_one_or_none()
    if record is None:
        return MyMasterRecordOutcome.NOT_FOUND, None
    activity_master_id = (
        await db_session.execute(
            select(Activity.master_id).where(Activity.id == record.activity_id)
        )
    ).scalar_one_or_none()
    if activity_master_id != master_key:
        return MyMasterRecordOutcome.FOREIGN, None
    return MyMasterRecordOutcome.OWN, record


async def _my_master_tariff_titles(
    db_session: AsyncSession, visits: Iterable[VisitResponse]
) -> dict[str, str]:
    """``{tariff_id: title}`` for the record's visits in ONE query (#809)."""
    ids = {v.tariff_id for v in visits if v.tariff_id}
    if not ids:
        return {}
    rows = await db_session.execute(
        select(Tariff.id, Tariff.title).where(Tariff.id.in_(ids))
    )
    return {row[0]: row[1] for row in rows.all()}


async def get_my_master_record_detail(
    db_session: AsyncSession, record: Record
) -> MyMasterRecordDetail:
    """The full read detail of an OWN master record (#809).

    The caller has already resolved the outcome (``get_my_master_record``
    → ``OWN``) and hands the eager-loaded record in. ONE display-row
    select (the same labeled columns as the list — the correlated
    subqueries find ``Record``/``Activity`` in the outer FROM), the
    visitor names + tariff titles ride their bounded bulk queries; the
    PAYMENTS table is composed by the route (the payment service owns
    the read) — this function returns the summary part of the detail.
    """
    base = map_record(record)
    exprs = _my_master_display_columns()
    row = (
        await db_session.execute(
            select(*exprs.values())
            .select_from(Record)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Record.id == record.id)
        )
    ).one()
    names = await _my_master_visitor_names(db_session, base.visits)
    tariffs = await _my_master_tariff_titles(db_session, base.visits)
    return MyMasterRecordDetail(
        id=base.id,
        activity_id=base.activity_id,
        client_name=row.client_name,
        client_phone=mask_phone(row.client_phone),
        activity_start=_dt_json(row.activity_start),
        service_title=row.service_title,
        location_name=row.location_name,
        status=base.status,
        seats=base.seats,
        total=sum(
            v.custom_price if v.custom_price is not None else v.price
            for v in base.visits
        ),
        paid=row.paid,
        comment=base.comment,
        visits=[
            MyMasterVisitRow(
                id=v.id,
                visitor_id=v.visitor_id,
                visitor_name=names.get(v.visitor_id) if v.visitor_id else None,
                status=v.status,
                price=v.price,
                custom_price=v.custom_price,
                tariff_id=v.tariff_id,
                tariff_title=tariffs.get(v.tariff_id) if v.tariff_id else None,
            )
            for v in base.visits
        ],
    )
