"""Pydantic schemas for the location domain."""

import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    HttpUrl,
    computed_field,
)

from src.models.enums import ArchiveStatus
from src.schemas.common import SortParams
from src.schemas.pagination import PaginationParams

_SHORT_TITLE_RE = re.compile(r"^[A-Za-z0-9-]{1,50}$")


def _normalize_short_title(value: object) -> object:
    """Edge-trim; an empty or whitespace-only value becomes «not set» (None)."""
    if not isinstance(value, str):
        return value
    return value.strip() or None


def _check_short_title(value: str | None) -> str | None:
    if value is not None and not _SHORT_TITLE_RE.fullmatch(value):
        raise ValueError(
            "short_title: latin letters, digits and hyphen only, 1-50 chars"
        )
    return value


#: The site link key (GH #708) — WRITE schemas only (the response schema keeps
#: the plain ``str | None`` so legacy rows keep parsing on reads).
ShortTitle = Annotated[
    str | None,
    BeforeValidator(_normalize_short_title),
    AfterValidator(_check_short_title),
]

def validate_payment_redirect_url(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    url = HttpUrl(value.strip())
    if url.scheme != "https" or url.username is not None or url.password is not None:
        raise ValueError("Payment provider URL must use HTTPS and contain no credentials")
    return str(url)


PaymentRedirectUrl = Annotated[str | None, AfterValidator(validate_payment_redirect_url)]


# Sort whitelist for GET /api/v1/locations (#205 Task 3, spec §4.5; #172:
# ``name`` → ``title`` — thing-title canon).
LocationSortBy = Literal[
    "title", "short_title", "capacity", "address", "location_hint",
    "description", "archived", "yandex_map_url", "created_at",
]


class LocationListParams(SortParams[LocationSortBy], PaginationParams):
    """Query parameters for GET /api/v1/locations (GH #371 §4.1).

    Composed of the live bricks: ``SortParams[LocationSortBy]`` (mechanics
    #367 — no fixed default here, the ``sort_by=None`` fallback order
    stays at the route) + ``PaginationParams`` (``page``/``per_page`` and
    the ``id`` set filter, #232: UUID-only values, dedup of repeats
    before the ≤MAX_LIST_IDS cap → 422). The router's former scalar
    query siblings ride along 1:1: ``status`` (ACTIVE default), ``q``
    (2..100). Injected as ``Annotated[LocationListParams, Query()]`` —
    scalar query siblings are banned (fastapi PR #12481; domain rule
    8, #371).
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE
    q: str | None = Field(default=None, min_length=2, max_length=100)


class LocationBase(BaseModel):
    """Shared fields for location creation and updates."""

    title: str
    kind: Literal["studio", "art_point"] = "studio"
    short_title: str | None = None
    address: str | None = None
    description: str | None = None
    # GH #854: payment-terms text for notification templates. No
    # normalization — stored as entered: an omitted/never-filled field
    # stays None, a cleared field keeps the empty string as-is (NOT None).
    # Inherited by Create/Update/Response; also declared on LocationPatch
    # (which does not inherit this base).
    payment: str | None = None
    payment_redirect_url: str | None = None
    capacity: int
    yandex_map_url: str | None = None
    review_url: str | None = None
    record_info: str | None = None
    image_url: str | None = None
    location_hint: str | None = None
    sort_order: int = 0
    # GH #601: web visibility — true = shown on the client site (default),
    # false = hidden from the site only. Inherited by Create/Update (the
    # modal's canonical PUT carries the current flag value) and Response.
    is_public: bool = True


class LocationCreate(LocationBase):
    """Request schema for creating a new location."""

    # GH #551 rev.3 (user decision 2026-11-13): capacity 0-99 on every
    # write path (прежний предел 500 отменён); 0 = «вместимость не
    # задана». Deliberately NOT on LocationBase — LocationResponse
    # inherits it and read schemas stay unbounded so legacy
    # out-of-range rows keep parsing.
    capacity: int = Field(ge=0, le=99)

    # GH #708: the site link key — WRITE-format only (see ``ShortTitle``).
    short_title: ShortTitle = None
    payment_redirect_url: PaymentRedirectUrl = None


class LocationUpdate(LocationBase):
    """Request schema for updating a location (full replacement via PUT).

    ``is_active`` is NOT accepted (#178 closed by Task 5): it's a lifecycle
    flag owned by the archive/restore POST endpoints (Task 11). A stray
    ``is_active`` is rejected with 422 via ``extra="forbid"``.
    """

    model_config = ConfigDict(extra="forbid")

    # Same 0-99 range as LocationCreate (GH #551); read schemas unbounded.
    capacity: int = Field(ge=0, le=99)

    # GH #708: the site link key — WRITE-format only (see ``ShortTitle``).
    short_title: ShortTitle = None
    payment_redirect_url: PaymentRedirectUrl = None

    # #913 (spec «Быстрая запись»): replaces the removed
    # ``quick_record_cashbox_ids`` — ONE default payment method for
    # quick records. Plain string, no format gate: the ONE save-time
    # rule (available in THIS location) is the service's, and an
    # unknown/malformed id fails with the SAME 422
    # ``DEFAULT_METHOD_UNAVAILABLE`` (#913 plan: one code for the whole
    # rule). ``null`` clears; ABSENT keeps the stored value (the
    # settings-preserve idiom of ``payment_redirect_url`` below — older
    # PUT clients must not blank the setting).
    default_payment_method_id: str | None = None


class LocationPatch(BaseModel):
    """Request schema for partial update (PATCH /api/v1/locations/{id}).

    All fields optional. None means 'don't change' — EXCEPT
    ``short_title`` (GH #708): an explicitly sent key (``null`` or
    ``""`` included) CLEARS it; an absent key leaves the stored value
    alone (the service keys off ``model_dump(exclude_unset=True)``).
    ``is_active`` is NOT accepted (#178 closed by Task 5): archive/restore
    is via the POST endpoints (Task 11). A stray ``is_active`` is rejected
    with 422 via ``extra="forbid"``.
    """

    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    kind: Literal["studio", "art_point"] | None = None
    # GH #708: the site link key — WRITE-format only (see ``ShortTitle``).
    short_title: ShortTitle = None
    payment_redirect_url: PaymentRedirectUrl = None
    address: str | None = None
    description: str | None = None
    # GH #854: declared separately — LocationPatch does NOT inherit
    # LocationBase. Same no-normalization contract: sent "" CLEARS to the
    # empty string (stays "" in the DB, NOT NULL); absent/None = don't
    # change.
    payment: str | None = None
    # #913: the default quick-record method — the ``exclude_unset``
    # patch semantics: ABSENT = don't change, explicit ``null`` CLEARS,
    # a non-null value is validated by the service (available in THIS
    # location, else 422 ``DEFAULT_METHOD_UNAVAILABLE`` — unknown id
    # included). NOT in the NOT NULL set: the column is nullable.
    default_payment_method_id: str | None = None
    # GH #551: 0-99 when sent; absent key leaves the stored value alone.
    capacity: int | None = Field(default=None, ge=0, le=99)
    yandex_map_url: str | None = None
    review_url: str | None = None
    record_info: str | None = None
    image_url: str | None = None
    location_hint: str | None = None
    sort_order: int | None = None
    # GH #601: web visibility (PATCH carries it separately — no Base
    # inheritance). None means 'don't change'.
    is_public: bool | None = None


class LocationDeleteBody(BaseModel):
    """DELETE /api/v1/locations/{id} body — the deferred-delete commit
    state (GH #345 §4.1, mirror of ``TagDeleteBody`` / #318 D2).

    * ``expected`` — id-sets per non-auto FK entity. Location's only
      non-auto dep is ``activities`` (blocked — never confirmed by the
      user, but its id-set still participates in the race gate); the
      clean/all-auto path sends ``{}``.
    * ``resolutions`` — the user's cascade choices; for Location every
      non-block dep is AUTO (location_tags, photos), so a successful
      commit never needs them (the full branch is still honored).

    Both optional at the schema level: ``?dry_run=true`` needs no body,
    and the execute-path requirement (``expected`` mandatory) is
    enforced in the route branch so the preview stays body-free.
    Unknown body keys are ignored (family semantics §16).
    """

    resolutions: dict[str, str] | None = None
    expected: dict[str, list[str]] | None = None


class LocationResponse(LocationBase):
    """Response schema with all location fields.

    ``is_active`` stays as the DB/ORM column but is ``exclude=True`` so it never
    serializes to JSON. The API exposes ``archived`` (inverted: ``archived = not
    is_active``, ``archived = true`` = in archive) via a computed field (#207 §3.1).
    """

    model_config = ConfigDict(from_attributes=True)

    print_hotel_logo_key: str | None = None
    print_studio_logo_key: str | None = None
    # #913 (spec «API и безопасность»): the default quick-record method
    # — read-back of the plain column; NULL = not set (the UI falls
    # back to the first alphabetical available method). A STALE value
    # (the method archived or unlinked after the save) reads back
    # as-is — the spec keeps it, the UI shows «Недоступен».
    default_payment_method_id: str | None = None
    id: str
    created_at: datetime
    updated_at: datetime
    is_active: bool = Field(..., exclude=True)

    # ``@computed_field`` over ``@property`` is pydantic's documented
    # pattern; mypy cannot type a decorator stacked on @property
    # (known limitation) — the pin is the honest suppression.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def archived(self) -> bool:
        return not self.is_active


class LocationPublicResponse(BaseModel):
    """Public location dictionary item — deliberately NOT LocationResponse (ADR-015).

    Audience schema for the anonymous dictionary
    ``GET /api/v1/public/locations`` (#601 spec §2.2, GH #708): exactly
    the 5 fields the web consumes — ``short_title`` is the site link key
    (``/?locations=<ключ>``), ``address``/``location_hint`` are nullable.
    Everything else (capacity, description, the URL trio, ``is_public``
    itself, timestamps) never leaves through this schema; archived and
    hidden rows are excluded server-side on the route.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    kind: Literal["studio", "art_point"]
    # GH #708: the site link key — read-only passthrough (NO format check:
    # legacy rows keep parsing; the format belongs to the write schemas).
    short_title: str | None = None
    address: str | None = None
    location_hint: str | None = None


class ReorderRequest(BaseModel):
    """Request body for reordering locations."""

    ids: list[str]
