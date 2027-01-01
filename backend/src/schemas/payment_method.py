"""Pydantic schemas for the payment-methods directory (#913 Task 3).

Vertical canon mirror of the accounts dictionary (schemas → service →
router): a paginated admin list (``name ASC, id ASC`` fixed order, the
archive-status filter riding the ``PaginationParams`` brick), the
create/patch pair, the edit-form detail read and the bare ``/active``
choice list (admin AND master — the old cashbox ``/active`` payload
boundary moved here with the vertical: the master's shape carries
id/name/account_id and NO commission/visibility fields).

The write-side contract (#913 spec «API и безопасность»): POST/PATCH
accept ``name``, ``account_id``, ``location_ids`` (FULL replacement of
the location links; an EMPTY list = available in every location),
``show_to_client``, ``client_description``. ``extra="forbid"`` keeps
the shapes strict: ``legacy_code`` (the built-in-methods bridge column)
and ``is_active`` (moves only through archive/restore) are schema-level
422s before any DB round-trip.

``name`` normalization reuses the specialties ``NormalizedTitle``
validator (single source — trim + internal-whitespace collapse + NFC),
so the stored name matches what the partial active-name uniqueness
index (``ux_payment_methods_active_lower_name`` — ``lower(trim(name))``
WHERE is_active = 1) and the service-level 409 rule key on.

The commission periods ride BOTH ways since step 2: the list embeds the
current-today period (the business-timezone date), the detail embeds
ALL periods (the edit-form source), the ``/{id}/commissions`` routes
carry the period CRUD, and POST of a method REQUIRES the first period
(``commission`` block — the #850 rate validation idiom: the kind picks
the ONE meaningful value field, ``extra="forbid"`` keeps the pairing
strict). The DATE rules (start today-or-later, no duplicate start
dates, the used-period lock) are SERVICE-level — they need the
business clock and the payments table, not payload shape.
"""

from __future__ import annotations

from datetime import date, datetime  # noqa: TC003
from uuid import UUID  # noqa: TC003

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.models.enums import ArchiveStatus, CommissionKind
from src.schemas.pagination import PaginationParams
from src.schemas.specialty import NormalizedTitle  # noqa: TC001

MAX_BASIS_POINTS = 10000
"""Percent ceiling — 10000 bp = 100 % (the #850 cashbox contract;
250 = 2.50 %)."""


class PaymentMethodListParams(PaginationParams):
    """Query parameters for GET /api/v1/payment-methods (#913 spec «API
    и безопасность»).

    The brick carries ``page``/``per_page`` (``per_page`` > 100 → 422 via
    the shared ``MAX_LIST_IDS`` ceiling) and the ``?id=`` set filter;
    the entity's own filter is the archive status (ACTIVE default —
    ``archived``/``all`` widen it, the accounts brick carried over). NO
    ``sort_by`` — the order is fixed by contract (``name ASC, id ASC``).
    Injected as ``Annotated[PaymentMethodListParams, Query()]``.
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE


class ActiveLocationParams(BaseModel):
    """Query parameters for GET /api/v1/payment-methods/active.

    ``location_id`` is OPTIONAL: without it every active method matches;
    with it the choice narrows to the methods available in THAT location
    (a method with an EMPTY location list is available everywhere, one
    with rows — only in the listed ones; #913 spec «Локации»).
    Injected as ``Annotated[ActiveLocationParams, Query()]``.
    """

    location_id: UUID | None = None


class PaymentMethodCreate(BaseModel):
    """Request schema for POST /api/v1/payment-methods.

    A method names HOW the client pays: a name, the ONE account money
    posts to (unknown id → 404 ``ACCOUNT_NOT_FOUND`` — the archived-
    account rejection joins in the next Task-3 dispatch), the location
    links (absent/empty = all locations), client visibility, the
    client-facing text and the MANDATORY first commission period
    (#913 spec «Данные и инварианты»: a method is never commission-less
    — creating without the block is a schema-level 422). When the
    passed period starts strictly in the future, the server ALSO seeds
    a today/0 % percent period so the method is usable immediately
    (the service's rule, step 2).
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle = Field(min_length=1, max_length=100)
    account_id: str
    # ``exclude=True`` — an INPUT-ONLY field: it validates into
    # ``data.location_ids`` (the service writes the links with its own
    # full-replacement call) but never enters ``model_dump()`` — the
    # repository's ``table(**obj.model_dump())`` must not see a
    # non-column key (PaymentMethod carries no ``location_ids``
    # column).
    location_ids: list[str] = Field(default_factory=list, exclude=True)
    show_to_client: bool = True
    client_description: str | None = None
    # Same input-only contract (``exclude=True``, REQUIRED — the spec's
    # «не меньше одного периода»): the first period validates through
    # :class:`PaymentMethodCommissionCreate` (the #850 rate idiom); the
    # service reads it off the attribute and writes the period rows
    # itself — the method dump never sees a ``commission`` key.
    commission: PaymentMethodCommissionCreate = Field(exclude=True)


class PaymentMethodPatch(BaseModel):
    """Request schema for PATCH /api/v1/payment-methods/{id}.

    Every field optional (absent = keep). ``location_ids`` present in
    the payload REPLACES the whole link set — the FULL-replacement
    contract (#913 spec «API и безопасность»); an empty list = all
    locations. ``name``/``account_id``/``show_to_client`` are NOT NULL
    columns — an explicit ``null`` means "don't change" (the generic
    NOT NULL stripping idiom); ``client_description`` is nullable — an
    explicit ``null`` clears it. ``legacy_code`` and ``is_active`` are
    NOT writable fields (schema-level 422 — see the module docstring).
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle | None = Field(default=None, min_length=1, max_length=100)
    account_id: str | None = None
    # Same input-only contract as on the create schema (``exclude=True``):
    # the service detects the field via ``model_fields_set`` (present =
    # FULL replacement, empty list = all locations) and reads it off the
    # attribute — a ``null`` means "don't change" and never reaches the
    # dump the generic patch applies.
    location_ids: list[str] | None = Field(default=None, exclude=True)
    show_to_client: bool | None = None
    client_description: str | None = None


class PaymentMethodCommissionCreate(BaseModel):
    """Request schema for a commission period — POST of a method (the
    mandatory first period) AND POST ``/{id}/commissions`` (a new
    period).

    The #850 rate-validation idiom carried over verbatim:
    ``commission_kind`` picks the ONE meaningful value field — percent →
    ``commission_basis_points`` (defaults 0 = no commission), fixed →
    ``commission_fixed_kopecks`` REQUIRED (a fixed rule without an
    amount is an incomplete rule, not a zero one) and the inactive rate
    field must be ABSENT. ``extra="forbid"`` keeps the shapes strict.
    The start-date rules (business-today floor, no duplicate dates) are
    the SERVICE's — they need the business clock and the DB.
    """

    model_config = ConfigDict(extra="forbid")

    commission_kind: CommissionKind
    commission_basis_points: int = Field(default=0, ge=0, le=MAX_BASIS_POINTS)
    commission_fixed_kopecks: int | None = Field(default=None, ge=0)
    effective_from: date

    @model_validator(mode="after")
    def _rate_matches_kind(self) -> PaymentMethodCommissionCreate:
        """The kind/field pairing — the inactive rate field must be absent.

        Field-level checks cannot see sibling fields, so the pairing
        lives in a model validator (a BODY model's ValueError maps to
        422 by pydantic's normal request-validation path). An explicit
        ``null`` rate field fails the same way: either the type error on
        the non-optional ``commission_basis_points`` or the "requires an
        amount" branch below.
        """
        sent = self.model_fields_set
        if self.commission_kind is CommissionKind.FIXED:
            if self.commission_fixed_kopecks is None:
                raise ValueError(
                    "a fixed commission requires commission_fixed_kopecks"
                )
            if "commission_basis_points" in sent:
                raise ValueError(
                    "a fixed commission must not carry commission_basis_points"
                )
        else:
            if "commission_fixed_kopecks" in sent:
                raise ValueError(
                    "a percent commission must not carry commission_fixed_kopecks"
                )
        return self


class PaymentMethodCommissionPatch(BaseModel):
    """Request schema for PATCH ``/{id}/commissions/{commission_id}``.

    Every field optional (absent = keep). The #850 PATCH idiom: an
    explicit ``null`` on a rate field is REJECTED (a rate is never
    nullable — null means "don't change" is stripped nowhere, the
    service re-resolves the pair from stored values); one request may
    touch at most ONE rate field, matching the kind WHEN the kind is
    sent. A rate field that mismatches the STORED kind (kind not sent)
    is the service's 422 — the schema cannot see the row.

    ``effective_from`` moves follow the POST date rules (today-or-later,
    no duplicate start date) — service-level like everything that needs
    the clock.
    """

    model_config = ConfigDict(extra="forbid")

    commission_kind: CommissionKind | None = None
    commission_basis_points: int | None = Field(default=None, ge=0, le=MAX_BASIS_POINTS)
    commission_fixed_kopecks: int | None = Field(default=None, ge=0)
    effective_from: date | None = None

    @model_validator(mode="after")
    def _rate_exclusivity(self) -> PaymentMethodCommissionPatch:
        """One request may touch at most ONE rate field, matching the kind.

        Distinguishes sent-vs-absent via ``model_fields_set`` (a plain
        ``is None`` check cannot tell an explicit ``null`` from an
        omitted field). The kind/value pairing when the kind IS sent
        mirrors the create schema; a sent field against a NOT-sent kind
        resolves against the stored row in the service.
        """
        sent = self.model_fields_set
        bp_sent = "commission_basis_points" in sent
        fx_sent = "commission_fixed_kopecks" in sent
        if bp_sent and self.commission_basis_points is None:
            raise ValueError("commission_basis_points must not be null")
        if fx_sent and self.commission_fixed_kopecks is None:
            raise ValueError("commission_fixed_kopecks must not be null")
        if bp_sent and fx_sent:
            raise ValueError("send only the one rate field matching commission_kind")
        if bp_sent and self.commission_kind is CommissionKind.FIXED:
            raise ValueError(
                "a fixed commission takes commission_fixed_kopecks, not basis points"
            )
        if fx_sent and self.commission_kind is CommissionKind.PERCENT:
            raise ValueError(
                "a percent commission takes commission_basis_points, not the fixed amount"
            )
        return self


class PaymentMethodCommissionPersist(BaseModel):
    """Service-internal persist shape for ONE period row — the RESOLVED
    kind/value pair (percent → basis points with the fixed amount
    forced ``None``, fixed → kopecks with 0 basis points) plus the
    method link. The generic repository persists it
    (``table(**model_dump())``) and the same dump feeds the auto-collected
    audit ``create`` snapshot — never a raw payload with a stale
    opposite-kind value left in the row.
    """

    model_config = ConfigDict(extra="forbid")

    payment_method_id: str
    commission_kind: CommissionKind
    commission_basis_points: int = Field(ge=0, le=MAX_BASIS_POINTS)
    commission_fixed_kopecks: int | None = None
    effective_from: date


class PaymentMethodAccountLink(BaseModel):
    """The ONE account money posts to — id + live name (the admin list
    and detail both carry it; the join is many-to-one, no row
    multiplication)."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str


class PaymentMethodCommissionView(BaseModel):
    """ONE commission period as the directory surfaces it.

    Raw stored fields (the #850 list carried the same trio): ``kind``
    picks the meaningful value — ``commission_basis_points`` (0..10000,
    250 = 2.50 %) for ``percent``, ``commission_fixed_kopecks`` for
    ``fixed`` — and ``effective_from`` is the inclusive start date the
    period takes force on (business timezone). The textual snapshot
    («2,50 %») is the LEDGER's posting-time snapshot, Task 4's engine
    concern — not this view's.
    """

    model_config = ConfigDict(from_attributes=True)

    commission_kind: str
    commission_basis_points: int
    commission_fixed_kopecks: int | None = None
    effective_from: date


class PaymentMethodView(BaseModel):
    """Response schema for a directory row (read shape, #913 spec «API
    и безопасность»).

    ``location_ids`` is the availability list — an EMPTY list reads as
    «доступен во всех локациях»; ``all_locations`` is the same fact as
    a flag for the UI column («доступен во всех» либо число локаций).
    ``commission`` is
    the CURRENT-TODAY period — the latest ``effective_from`` not later
    than the business-timezone date; ``None`` when no period is in
    force yet (a fresh method from this dispatch, or one whose periods
    all start in the future).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    account: PaymentMethodAccountLink
    location_ids: list[str] = Field(default_factory=list)
    all_locations: bool = True
    commission: PaymentMethodCommissionView | None = None
    show_to_client: bool = True
    client_description: str | None = None
    is_active: bool
    created_at: datetime
    updated_at: datetime


class PaymentMethodDetailView(PaymentMethodView):
    """``GET /api/v1/payment-methods/{id}`` — the edit-form source.

    The directory row PLUS every commission period (newest first —
    ``effective_from DESC, id DESC``), so the edit modal builds its
    «Комиссии» table from one read; the dedicated period CRUD rides the
    ``/{id}/commissions`` routes (step 2).
    """

    commissions: list[PaymentMethodCommissionView] = Field(default_factory=list)


class PaymentMethodActiveItem(BaseModel):
    """One row of ``GET /api/v1/payment-methods/active`` — the payment-
    form choice list (admin AND master).

    Deliberately MINIMAL (the payload boundary is the separate route,
    the old cashbox ``/active`` idiom): id/name for the picker,
    ``account_id`` because the posting target derives from the method.
    NO commission and NO visibility fields — masters never see them.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    account_id: str
