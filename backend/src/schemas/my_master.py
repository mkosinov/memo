"""Master-narrow read schemas for the #809 data contract.

The master's own-schedule / own-records read contract
(``/api/v1/my/master/activities``, ``/api/v1/my/master/records``) —
deliberately NOT the admin ``ActivityResponse`` / ``RecordResponse``
surfaces (a different contract is a different endpoint; #809 spec):

* activity = what the schedule card and the read-only modal render:
  time (start + duration), service with the age range, location,
  occupancy «N из M», privacy — no admin write fields
  (``record_info``/``comment`` ride along: the card renders them);
* record summary = what the records card renders: client with the
  MASKED phone (the master serialization's new field — ``mask_phone``
  applied at the service layer; the full number never leaves through
  this contract), time, service/location, status, totals, and the
  visit rows (named composition — the read-only event feed renders
  the client composition from the list without a per-record fetch);
* record detail = summary + payments (visits carry tariff titles);
  the payments table is the online-only block (#809 offline rule —
  by-id details are never cached).

Date ranges: the activities list may omit them (the schedule grid
requests the visible window), the records list REQUIRES both bounds
(the screen pages by periods, never «all records»).
"""

from datetime import date, datetime

from pydantic import BaseModel, model_validator

from src.schemas.pagination import PaginationParams


class MyMasterActivityListParams(PaginationParams):
    """Query params for ``GET /api/v1/my/master/activities`` (#809).

    Pagination brick + the date window; no admin filter surface
    (``q``/``service_id`` stay admin-only — the master screen has no
    search UI). Injected as ``Annotated[..., Query()]`` — no scalar
    query siblings (fastapi PR #12481, domain rule 8).
    """

    date_from: date | None = None
    date_to: date | None = None


class MyMasterActivityResponse(BaseModel):
    """One master activity — the card + read-modal read surface (#809).

    ``start`` keeps the ``datetime`` type so serialization stays
    byte-identical to ``ActivityResponse.start`` (the frontend
    ``parseActivityStart`` slices the raw ISO string on both sources).
    Service names/ages resolve server-side (the master contract never
    requires admin dictionary reads for its OWN responses); ids ride
    along for the client-side dictionary join the schedule grid does.
    """

    id: str
    master_id: str
    service_id: str
    service_title: str | None = None
    service_min_age: int | None = None
    service_max_age: int | None = None
    location_id: str
    start: datetime
    duration: int  # minutes
    capacity: int
    occupied: int = 0
    is_private: bool = False
    comment: str | None = None
    record_info: str | None = None


class MyMasterRecordListParams(PaginationParams):
    """Query params for ``GET /api/v1/my/master/records`` (#809).

    The date range is REQUIRED (both bounds) — the screen pages by
    periods; ``activity_id`` narrows to one activity's records (the
    read-only event feed). The range validator mirrors
    ``RecordListParams``. Fixed server-side sort: date, newest day
    first (the screen groups by days from the nearest).
    """

    date_from: date
    date_to: date
    activity_id: str | None = None

    @model_validator(mode="after")
    def _check_date_range(self) -> "MyMasterRecordListParams":
        if self.date_from > self.date_to:
            raise ValueError("date_from must be on or before date_to")
        return self


class MyMasterVisitRow(BaseModel):
    """One visit of a master's record — the read-only composition row.

    Names resolve server-side (the master contract is self-sufficient —
    no admin visitors/tariffs dictionary reads): ``visitor_name`` is
    ``None`` for a nameless visit (rendered as the client line, #808
    feed shape); ``tariff_title`` is populated only on the DETAIL rows.
    ``visitor_id``/``tariff_id`` ride along so the read-only blocks
    (RecordVisitsTable's row mapping + the service-dictionary tariff
    lookup) can consume the rows without a second master contract.
    """

    id: str
    visitor_id: str | None = None
    visitor_name: str | None = None
    status: str
    price: int
    custom_price: int | None = None
    tariff_id: str | None = None
    tariff_title: str | None = None


class MyMasterRecordSummary(BaseModel):
    """Master record summary — the card + feed read surface (#809).

    ``client_phone`` is the master serialization's NEW field: the full
    number masked by the shared ``mask_phone`` at the service layer
    (``+7 909 123-45-67`` → ``+• ••• •••-45-67``). ``total`` is
    ``Σ(visit.custom_price ?? price)`` (the «Мест»/cost canon), ``paid``
    the COALESCE'd payments sum. ``visits`` ride the summary so the
    event feed renders the client composition without per-record
    detail fetches (scenario 2); the payments table stays detail-only.
    """

    id: str
    activity_id: str
    client_name: str | None = None
    client_phone: str | None = None
    activity_start: str | None = None
    service_title: str | None = None
    location_name: str | None = None
    status: str
    seats: int
    total: int = 0
    paid: int = 0
    comment: str | None = None
    visits: list[MyMasterVisitRow] = []


class MyMasterPaymentRow(BaseModel):
    """One payment of a master's record — the online-only read block.

    #913: the payment-method label pair rides alongside the legacy
    ``method`` bridge (both nullable — a legacy payment without a method
    keeps NULLs; the fallback label is a frontend concern). The master
    sees ONLY the label: the ACCOUNT name, no commission and no balance
    ever leave the account directory through this contract (the master
    keeps the payment rights on own records, not the directory's money
    fields) — the #913 spec «API и безопасность» narrows the client
    cabinet the same way.
    """

    id: str
    amount: int
    payment_method_id: str | None = None
    payment_method_name: str | None = None
    method: str | None = None
    created_at: str | None = None


class MyMasterRecordDetail(MyMasterRecordSummary):
    """Master record by id — summary + the full read blocks (#809).

    Same fields as the summary; the detail route composes the payments
    (never cached offline — the by-id responses are outside the #809
    persistence set) and fills ``tariff_title`` on the visit rows.
    """

    payments: list[MyMasterPaymentRow] = []
