"""Pydantic schemas for the self-service «Мои данные» profile (GH #262).

The flat profile body — the request of and half the response for the
staff-branch ``PUT`` and the base of ``MyStaffProfileResponse``
(#584 §4.3 mounted the surface under ``/api/v1/my/{master|admin}``):

* public half from the staff card (``first_name``/``last_name``/
  ``avatar_url``) and the master section's linked directions
  (``specialties`` — the ``staff_specialties`` titles, alphabetical,
  GH #599; the response form is unchanged from the CSV era);
* private half from the lazily created ``user_profiles`` row (spec §3.1).

PUT semantics (domain-rules/profile.md): an **omitted** key keeps its
current value; an explicit ``null`` **clears** it (nullable columns
only). ``first_name``/``last_name`` are required-and-non-empty **when
present** and are written to the staff card. ``specialties`` is
READ-ONLY here — present in the response, ignored on write (the admin
owns the master section, #266 D5).
"""

from __future__ import annotations

from datetime import date, datetime, time  # noqa: TC003 — runtime pydantic model fields
from typing import Self
from uuid import UUID  # noqa: TC003 — runtime pydantic model field

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from src.domain.visit_status import VisitStatus  # noqa: TC001 — runtime pydantic model field
from src.models.enums import PaymentMethod  # noqa: TC001 — runtime pydantic model field
from src.schemas.photo import PhotoVariantURLs


class MyWhoamiResponse(BaseModel):
    """``GET /api/v1/my`` — «кто я» (#584, spec §4.1).

    Account data of the PRIMARY identity (the staff account when its
    cookie resolved, else the client one) plus the full resolved role
    list — a role enters the list only via a valid cookie of its own
    audience: ``admin`` (staff cookie, role admin), ``master`` (staff
    cookie, role master OR a master section), ``client`` (client
    cookie). Order is not guaranteed. Client accounts carry no email →
    ``null``. No password/lock fields, no internal card links.
    """

    id: str
    phone: str
    email: str | None = None
    roles: list[str]


class MyProfileResponse(BaseModel):
    """Flat GET/PUT response per spec §4 (same shape for both)."""

    # #611 §3.1: ``User.role`` is nullable (client-only persona = NULL) —
    # the field mirrors the model AS-IS; on the staff branches a resolved
    # role is always admin/master in practice.
    role: str | None
    has_staff: bool
    has_master: bool
    # Public half — the linked staff card / master section. The name and
    # avatar come from the card whenever it EXISTS (archived included,
    # #845); ``has_staff`` is the edit gate only (card active). The
    # section fields are null for an archived card (ключи всегда есть).
    first_name: str | None = None
    last_name: str | None = None
    avatar_url: str | None = None
    # GH #599: the titles of the ``staff_specialties`` links, alphabetical.
    specialties: list[str] | None = None
    # #845: the card's position titles, read-only, alphabetical.
    # ``None`` — no card; ``[]`` — a card without positions.
    positions: list[str] | None = None
    # Private half — the owner-only user_profiles columns.
    patronymic: str | None = None
    birth_date: date | None = None
    residence_address: str | None = None
    birth_place: str | None = None
    passport_series_number: str | None = None
    passport_issued_date: date | None = None
    passport_issued_by: str | None = None
    registration_address: str | None = None


class MyMasterSection(BaseModel):
    """The ``masters`` extension projection for the master branch (#584 §4.3).

    Minimal display view of the ACTIVE section: the specialty CSV split
    the same way the flat profile splits it, plus the schedule color. No
    timestamps, no ``staff_id`` link, no ``archived`` (an archived
    section is simply absent — display parity with ``has_master``).
    """

    specialties: list[str]
    color: str


class MyStaffProfileResponse(MyProfileResponse):
    """``GET/PUT /api/v1/my/master|/api/v1/my/admin`` body (#584, spec §4.3).

    The flat ``MyProfileResponse`` plus the account half that used to
    live in ``/auth/me``: ``user_id`` / ``phone`` / ``email`` /
    ``permissions`` (assembled by reusing the login ``_build_me_response``
    builder — login itself unchanged). ``master_section`` is the
    master-branch-only addition; it defaults to ``None`` and is only
    filled by the master branch. The card identity travels in the flat
    half above (#845: the ``master`` snapshot is removed).
    """

    user_id: str
    phone: str
    email: str | None = None
    permissions: list[str]
    master_section: MyMasterSection | None = None


class AvatarResponse(BaseModel):
    """``POST /my/{branch}/avatar`` success body (GH #262 Task 2, spec §4.3).

    Formerly ``PortraitResponse`` (the /portrait → /avatar rename, #584
    decision 2026-11-13) — the upload contract itself is unchanged.
    """

    avatar_url: str


class MyClientResponse(BaseModel):
    """GET /api/v1/my/client — the client cabinet's «who am I» (#499 §4.3).

    ``phone`` is the confirmed account phone; ``name`` comes from the
    client card linked via ``clients.user_id`` (#611) and may be
    ``null`` — a nameless card (a card-less account has no client
    session at all; spec §4.2: the OTP verify response uses the same
    shape).
    """

    phone: str
    name: str | None = None


class MyClientNameUpdate(BaseModel):
    """``PUT /api/v1/my/client`` body (#759) — the client's self-reported name.

    Strict minimal wire (ADR-015 #2, ``extra="forbid"``): ONE field. The
    administrative ``ClientPatch`` is deliberately not on the wire — the
    handler assembles ``ClientPatch(name=…)`` from this strict schema
    (the audit/invalidation mechanics stay in the service layer).
    Normalization runs BEFORE the length check (spec §1): edge
    whitespace trimmed, inner whitespace runs (newlines, tabs) collapsed
    to one space; then 1..200 (the ``clients.name`` column limit) —
    empty or whitespace-only → 422. Overwrite is unconditional: the
    server never compares against the previous value or the «Гость»
    stub. The 1-char floor is the SERVER rule — the web form keeps its
    own stricter 2-char minimum.
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)

    @field_validator("name", mode="before")
    @classmethod
    def _collapse_whitespace(cls, value: object) -> object:
        """Trim the edges + collapse inner whitespace runs to one space.

        ``str.split()`` with no arguments splits on ANY whitespace run
        (spaces, newlines, tabs) and drops the edges, so a single join
        turns a padded two-line input into one single-spaced line (the
        concrete name sample is pinned by the API test). Non-string
        input passes through — pydantic's own str validation rejects it
        with 422.
        """
        if not isinstance(value, str):
            return value
        return " ".join(value.split())


# ─── #499 §5 — client booking: POST /api/v1/my/client/records ──────────────

# Wire bounds mirror the existing VisitItem (records schema): no explicit
# string/age limits there, so none are invented here — the strictness of
# this branch is the FIELD SET (extra="forbid" everywhere), not bounds.
MY_RECORD_MAX_VISITS = 20


class MyVisitCreate(BaseModel):
    """One seat of the client booking form (spec §5).

    Strict (``extra="forbid"``): the wire never carries ``visitor_id`` /
    ``price`` / ``custom_price`` / ``status`` — visitors resolve by
    ``name`` (or anonymously), the price is computed SERVER-side from
    ``tariff_id``, and the status is the server default. ``name`` left
    out → an anonymous visit (the existing semantics).
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    age: int | None = None
    tariff_id: str | None = None


class MyRecordCreate(BaseModel):
    """``POST /api/v1/my/client/records`` body (#499 §5) — the strict booking wire.

    From the wire there is deliberately NO ``client_id`` / ``visitor_id`` /
    ``price`` / ``custom_price`` / ``notify`` / ``status``: the owner comes
    ONLY from the client session, visit prices are computed server-side
    from the service's tariffs, and notifications are never opted into on
    this branch. ``phone`` is the record's contact phone — domain
    validation only (422 ``PHONE_INVALID``), never a client lookup key.
    """

    model_config = ConfigDict(extra="forbid")

    activity_id: str
    phone: str
    comment: str | None = None
    visits: list[MyVisitCreate] = Field(min_length=1, max_length=MY_RECORD_MAX_VISITS)


class MyVisitResponse(BaseModel):
    """One created visit as the booking form sees it — no service fields.

    ``name``/``age`` echo the wire (visit rows carry no names — visitors
    do); ``tariff_id``/``price`` are what the server persisted.
    """

    name: str | None = None
    age: int | None = None
    tariff_id: str | None = None
    price: int


class MyRecordResponse(BaseModel):
    """201 body of the client booking (spec §5).

    ``start`` is the activity's date (from the record's activity) — ISO
    datetime exactly as ``ActivityResponse.start`` serializes it. No
    ``record_id`` on visits, no timestamps, no statuses — the minimum
    the success screen renders.
    """

    id: str
    activity_id: str
    start: datetime
    comment: str | None = None
    visits: list[MyVisitResponse]


class MyIndividualBookingCreate(BaseModel):
    """``POST /api/v1/my/client/individual-bookings`` body (GH #761 §3) —
    the strict wire.

    From the wire there is deliberately NO ``master_id`` / ``capacity`` /
    ``is_private`` / ``duration`` / ``price`` / ``name`` / ``phone`` /
    ``notify`` / ``source``: the master is picked by the server (the first
    active one in roster order), the activity is always private with
    ``1 + additional_*`` seats (GH #832), duration and price come from the
    service's tariffs, the client is fixed by the session.
    """

    model_config = ConfigDict(extra="forbid")

    service_id: UUID
    location_id: UUID
    start: datetime
    # GH #832: the additional guests — the FIRST guest rides the service's
    # individual tariff, each extra one rides a group tariff (adult/kid).
    additional_adults: int = Field(default=0, ge=0)
    additional_kids: int = Field(default=0, ge=0)
    comment: str | None = None

    @field_validator("start")
    @classmethod
    def _naive_studio_time(cls, value: datetime) -> datetime:
        """The studio wall clock carries no zone (the ``activities.start``
        canon) — a value with a zone is a plain 422."""
        if value.tzinfo is not None:
            raise ValueError("start must be a naive studio wall-clock time")
        return value


class MyIndividualBookingResponse(BaseModel):
    """201 of ``POST /api/v1/my/client/individual-bookings`` (GH #761 §3)."""

    record_id: str
    activity_id: str
    service_id: str
    location_id: str
    start: datetime
    duration_minutes: int
    price: int
    comment: str | None


# ─── #513 — client cabinet read: GET /api/v1/my/client/records ─────────────


class MyVisitItem(BaseModel):
    """One visit inside ``GET /api/v1/my/client/records`` items (spec §«Контракт API»).

    Per-endpoint visit shape — deliberately NOT ``VisitResponse``: no
    ``tariff_id``/``visitor_id``/``record_id``/``custom_price``/timestamps
    (the spec's «не входят» list). ``visitor_name`` is the linked
    Visitor's name (``null`` for an anonymous seat — legal per domain);
    ``price`` is the creation-time SNAPSHOT: visit ``custom_price`` when
    set, else the stored ``price`` — never derived from the tariff on
    read (#357 invariant).
    """

    id: str
    visitor_name: str | None = None
    status: VisitStatus
    price: int


class MyRecordItem(BaseModel):
    """``items[]`` element of ``GET /api/v1/my/client/records`` (spec §«Контракт API»).

    ``activity_date``/``activity_start``/``activity_end`` are computed
    from the record's activity (the model stores only start + duration
    in minutes; end = start + duration, time-of-day after a midnight
    rollover, date always the start's date). No service fields:
    ``client_id``/``activity_id``/``seats``/record ``status``/
    record ``custom_price`` and the visits' service fields stay out —
    the client sees per-visit status/price only.
    """

    id: str
    activity_date: date
    activity_start: time
    activity_end: time
    # FK-enforced join (activities.service_id → services.id) keeps the
    # title always present — typed plain ``str`` per the spec table.
    service_title: str
    comment: str | None = None
    paid: int
    visits: list[MyVisitItem]


# ─── #513 — client cabinet read: GET /api/v1/my/client/photos ──────────────


class MyPhotoItem(PhotoVariantURLs):
    """``items[]`` element of ``GET /api/v1/my/client/photos`` (spec §«Контракт API»).

    Per-endpoint photo shape — deliberately NOT ``PhotoResponse``: no
    ``client_id``/``client_name`` (the requester IS the client),
    ``service_id``/``activity_id``/``location_id`` owner slots, no
    ``updated_at`` (the spec's «не входят» list). ``tags`` are resolved
    server-side to tag NAMES (string[]) — tag objects with ids stay in
    the admin contract.
    """

    id: str
    filename: str
    is_public: bool
    tags: list[str]
    created_at: datetime


# ─── #513 — client cabinet read: GET /api/v1/my/client/payments ────────────


class MyPaymentRecordContext(BaseModel):
    """Brief record context inside a payment item (spec §«Контракт API»).

    ALWAYS present: ``record_id`` is a mandatory FK and payments are
    deleted with the record, so the ``null`` branch does not exist.
    Exactly these three fields — full record data stays out.
    """

    id: str
    activity_date: date
    # FK-enforced join (activities.service_id → services.id) keeps the
    # title always present — typed plain ``str`` per the spec table.
    service_title: str


class MyPaymentItem(BaseModel):
    """``items[]`` element of ``GET /api/v1/my/client/payments`` (spec §«Контракт API»).

    Ownership is THROUGH the record (a payment is "mine" iff its record
    belongs to the session's client). ``method`` is nullable by model
    (``null`` → «Способ не указан» on the screen). No ``updated_at``.

    #913: ``payment_method_id``/``payment_method_name`` ride alongside
    ``method`` (both nullable — a legacy payment without a method keeps
    NULLs; the «Способ не указан» fallback label is a frontend concern,
    Task 11 — the backend just returns NULLs). The cabinet sees ONLY the
    method label — the ACCOUNT name, commission and balance never reach
    the client (#913 spec «API и безопасность»).
    """

    id: str
    amount: int
    payment_method_id: str | None = None
    payment_method_name: str | None = None
    method: PaymentMethod | None = None
    created_at: datetime
    record: MyPaymentRecordContext


class MyProfileUpdate(BaseModel):
    """PUT body — only sent keys apply; ``null`` clears a nullable field.

    ``first_name``/``last_name``/``avatar_url`` write the STAFF CARD and
    apply only while ``has_staff`` (a cardless/archived user's name
    writes are ignored, D7). The names are required-and-non-empty when
    present — the card columns are NOT NULL, so a ``null``/blank value
    is a 422 (null-clears applies to nullable columns only).
    ``specialties`` is accepted-but-ignored (read-only, #266 D5).
    """

    model_config = ConfigDict(extra="forbid")

    first_name: str | None = Field(
        default=None, min_length=1, max_length=100
    )
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    avatar_url: str | None = Field(default=None, max_length=2048)
    # Read-only in this endpoint — schema accepts it for round-tripping
    # the response shape, the service never applies it.
    specialties: list[str] | None = None
    patronymic: str | None = Field(default=None, max_length=100)
    birth_date: date | None = None
    residence_address: str | None = Field(default=None, max_length=255)
    birth_place: str | None = Field(default=None, max_length=255)
    passport_series_number: str | None = Field(default=None, max_length=30)
    passport_issued_date: date | None = None
    passport_issued_by: str | None = Field(default=None, max_length=255)
    registration_address: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def _names_reject_explicit_null(self) -> Self:
        """``null`` clears only NULLABLE columns — the card names are NOT
        NULL, so an explicit ``first_name/last_name: null`` is a 422 (an
        OMITTED key stays ``None`` here and simply means "keep").
        """
        for field in ("first_name", "last_name"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(
                    f"{field} обязателен — укажите значение или уберите ключ"
                )
        return self
