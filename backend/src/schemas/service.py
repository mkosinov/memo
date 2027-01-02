"""Pydantic schemas for the services domain."""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, computed_field, model_validator

from src.models.enums import ArchiveStatus, TariffAudience, TariffType
from src.schemas.common import SortParams
from src.schemas.pagination import PaginationParams

# Sort whitelist for GET /api/v1/services (#205 Task 3, spec §4.5).
# ``material_hint`` removed by GH #223 Task 13 (spec §10) — retired field.
ServiceSortBy = Literal[
    "title", "duration", "age", "tariffs",
    "specialty", "archived", "created_at",
]


def _normalize_optional_text(value: object) -> object:
    if isinstance(value, str):
        return value.strip() or None
    return value


OnlineTitle = Annotated[
    Annotated[str, Field(max_length=200)] | None,
    BeforeValidator(_normalize_optional_text),
]


PrintAgeLabel = Annotated[
    Annotated[str, Field(max_length=120)] | None,
    BeforeValidator(_normalize_optional_text),
]


class ServiceListParams(SortParams[ServiceSortBy], PaginationParams):
    """Query parameters for GET /api/v1/services (GH #371 §4.1).

    Composed of the live bricks: ``SortParams[ServiceSortBy]`` (mechanics
    #367 — no fixed default here, the ``sort_by=None`` fallback order
    stays at the route) + ``PaginationParams`` (``page``/``per_page`` and
    the ``id`` set filter, #232). The router's former scalar query
    siblings ride along 1:1: ``status`` (ACTIVE default), ``q`` (2..100),
    ``material_id`` (UUID). Injected as
    ``Annotated[ServiceListParams, Query()]`` — scalar query siblings are
    banned (fastapi PR #12481; domain rule 8, #371).
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE
    q: str | None = Field(default=None, min_length=2, max_length=100)
    material_id: UUID | None = None


class TagResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str


class ServiceMaterialItem(BaseModel):
    """Nested material payload on ``ServiceResponse`` (GH #223 spec §4/§5).

    Built from association rows: the material's ``description`` travels with
    the link so clients render the ``note ?? description`` fallback without
    extra fetches. Ordered ``title ASC, id ASC`` (spec §3.3).
    """

    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    description: str
    note: str | None


class TariffBase(BaseModel):
    """Shared tariff fields (GH #284 Task 2).

    ``audience`` is typed by the ``TariffAudience`` enum (Task 1): absent →
    ``all`` (backward compat with pre-#284 clients), unknown string → 422
    instead of a silent junk write. ``tariff_type`` (GH #676/#678) mirrors
    the same recipe: absent → ``group`` (backward compat), unknown string
    → 422. Subclasses (Create/Update/Response) inherit both.
    """

    title: str
    description: str | None = None
    price: int
    audience: TariffAudience = TariffAudience.ALL
    tariff_type: TariffType = TariffType.GROUP
    show_in_web: bool = True


class TariffCreate(TariffBase):
    """Create-shape of a nested tariff.

    Deliberately has NO ``id`` (GH #357 spec §«Технические изменения» п.1):
    the identifier is not accepted at creation — a stray ``id`` in the
    payload is ignored (extra keys don't parse into the model).
    """


class TariffUpdate(TariffBase):
    """Update-shape of a nested tariff (GH #357 Task 1).

    ``id`` is the diff key on Service update: present → the row with this
    id is updated in place; absent → a new row is inserted. Duplicate ids
    inside one list are rejected on the parent Service schema (ambiguous
    diff key).
    """

    id: str | None = None


def _check_tariff_ids_unique(tariffs: list[TariffUpdate] | None) -> None:
    """Reject a repeated tariff ``id`` in one request list (GH #357 Task 1).

    A duplicate id is an ambiguous diff key (which row to UPDATE?), so the
    request is rejected at the schema level — FastAPI maps the pydantic
    ``ValueError`` to 422 ``VALIDATION_ERROR``. The message names the index
    of the offending (repeated) row, pydantic-``loc`` style (``tariffs[i]``).
    ``None`` ids never collide: two id-less rows are two INSERTs.
    """
    if not tariffs:
        return
    seen: set[str] = set()
    for index, tariff in enumerate(tariffs):
        if tariff.id is None:
            continue
        if tariff.id in seen:
            raise ValueError(
                f"tariffs[{index}]: duplicate tariff id '{tariff.id}'"
            )
        seen.add(tariff.id)


class TariffResponse(TariffBase):
    model_config = ConfigDict(from_attributes=True)
    id: str
    service_id: str


class ServiceMaterialLinkIn(BaseModel):
    """Write-shape of one service→material link (GH #223 spec §4).

    ``note`` is optional: omitted/null → stored as NULL → display falls back
    to the material's ``description`` (spec §2 decision 3). Whitespace-only
    notes normalize to NULL server-side on write (spec §4).
    """

    material_id: str
    note: str | None = None


class ServiceBase(BaseModel):
    # GH #599 §4.3: the direction is a dictionary REFERENCE — the input
    # shape carries the id (unknown id → 422 prevalidation in the
    # service layer, the materials #223 pattern); the DISPLAY title
    # string returns as the read-only ``ServiceResponse.specialty``.
    specialty_id: UUID
    title: str
    use_online_title: bool = False
    online_title: OnlineTitle = None
    description: str
    image_url: str
    min_age: int
    max_age: int | None = None
    print_age_label: PrintAgeLabel = None
    duration: int
    record_info: str
    # GH #606: web visibility — true = shown on the client site
    # (default), false = hidden from the site only. Inherited by
    # Create/Update (the modal's canonical PUT carries the current flag
    # value) and Response. Mirror of #601 (spec §3.6).
    is_public: bool = True


class ServiceCreate(ServiceBase):
    tariffs: list[TariffCreate] = []
    tag_ids: list[str] = []
    materials: list[ServiceMaterialLinkIn] = []


class ServiceUpdate(ServiceBase):
    """Request schema for updating a service (full replacement via PUT).

    ``is_active`` is NOT accepted (#178 closed by Task 5): it's a lifecycle
    flag owned by the archive/restore POST endpoints (Task 11). A stray
    ``is_active`` is rejected with 422 via ``extra="forbid"``.

    ``tariffs`` rows carry an optional ``id`` — the diff key (GH #357):
    duplicate ids in one list are rejected with 422 (ambiguous diff key).
    """

    model_config = ConfigDict(extra="forbid")

    tariffs: list[TariffUpdate] = []
    tag_ids: list[str] = []
    materials: list[ServiceMaterialLinkIn] = []

    @model_validator(mode="after")
    def _tariff_ids_unique(self) -> Self:
        _check_tariff_ids_unique(self.tariffs)
        return self


class ServicePatch(BaseModel):
    """Request schema for partial update (PATCH /api/v1/services/{id}).

    All fields optional. None means 'don't change'.

    ``tag_ids``: if sent → hard-replace all tag links. If not sent → preserve existing.
    ``tariffs``: if sent → hard-replace all tariffs. If not sent → preserve existing.
    Rows carry an optional ``id`` diff key (GH #357): duplicate ids in one
    list are rejected with 422 (ambiguous diff key).
    ``materials`` (GH #223 spec §4): absent/null → preserve existing links;
    sent (incl. ``[]``) → hard-replace; ``[]`` clears all — the same
    exclude_unset idiom as ``tag_ids``.

    ``is_active`` is NOT accepted (#178 closed by Task 5): archive/restore is
    via the POST endpoints (Task 11). A stray ``is_active`` is rejected with
    422 via ``extra="forbid"``.
    """

    model_config = ConfigDict(extra="forbid")

    specialty_id: UUID | None = None
    title: str | None = None
    use_online_title: bool | None = None
    online_title: OnlineTitle = None
    description: str | None = None
    image_url: str | None = None
    min_age: int | None = None
    max_age: int | None = None
    print_age_label: PrintAgeLabel = None
    duration: int | None = None
    record_info: str | None = None
    # GH #606: web visibility (PATCH carries it separately — no Base
    # inheritance, mirror of #601). None means 'don't change'.
    is_public: bool | None = None
    tag_ids: list[str] | None = None
    tariffs: list[TariffUpdate] | None = None
    materials: list[ServiceMaterialLinkIn] | None = None

    @model_validator(mode="after")
    def _tariff_ids_unique(self) -> Self:
        _check_tariff_ids_unique(self.tariffs)
        return self

    @model_validator(mode="after")
    def _specialty_id_never_null(self) -> Self:
        """GH #599 §4.3: EXPLICIT ``null`` → 422 (обнуление невозможно —
        NOT NULL FK). Absent → preserve the current direction; a sent
        valid id moves the service. Unlike the other NOT NULL scalars
        (silently stripped by the service layer) the rejection is
        explicit — the client must not think a blanked direction was
        applied. ``model_fields_set`` separates the absent field from
        the explicit null."""
        if "specialty_id" in self.model_fields_set and self.specialty_id is None:
            raise ValueError(
                "specialty_id: null is not allowed — the direction is required; "
                "omit the field to keep the current one"
            )
        return self


class ServiceDeleteBody(BaseModel):
    """DELETE /api/v1/services/{id} body — the deferred-delete commit
    state (GH #345 §4.1, mirror of ``TagDeleteBody`` / #318 D2).

    * ``expected`` — id-sets per non-auto FK entity. Service's only
      non-auto dep is ``activities`` (blocked — never confirmed by the
      user, but its id-set still participates in the race gate: an
      activity appearing mid-window on a "clean" service must 409, not
      fall through as a blocked-422); the clean/all-auto path sends
      ``{}``.
    * ``resolutions`` — the user's cascade choices; for Service every
      non-block dep is AUTO, so a successful commit never needs them
      (the full branch is still honored for API consumers and races).

    Both optional at the schema level: ``?dry_run=true`` needs no body,
    and the execute-path requirement (``expected`` mandatory) is
    enforced in the route branch so the preview stays body-free.
    Unknown body keys are ignored (family semantics §16).
    """

    resolutions: dict[str, str] | None = None
    expected: dict[str, list[str]] | None = None


class ServiceResponse(ServiceBase):
    """Response schema for a service.

    ``is_active`` stays as the DB/ORM column but is ``exclude=True`` so it never
    serializes to JSON. The API exposes ``archived`` (inverted: ``archived = not
    is_active``, ``archived = true`` = in archive) via a computed field (#207 §3.1).

    GH #599 §4.3: ``specialty: str`` is the read-only DISPLAY string —
    the linked dictionary title (the ORM ``Service.specialty`` property
    over the eagerly-loaded relationship); ``specialty_id`` (inherited
    from ``ServiceBase``) carries the reference itself.
    """

    model_config = ConfigDict(from_attributes=True)
    id: str
    created_at: datetime
    updated_at: datetime
    specialty: str
    is_active: bool = Field(..., exclude=True)
    tariffs: list[TariffResponse] = []
    tags: list[TagResponse] = []
    materials: list[ServiceMaterialItem] = []

    # ``@computed_field`` over ``@property`` is pydantic's documented
    # pattern; mypy cannot type a decorator stacked on @property
    # (known limitation) — the pin is the honest suppression.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def archived(self) -> bool:
        return not self.is_active


class ServicePublicTariff(BaseModel):
    """Nested tariff of ``ServicePublicResponse`` (GH #606 spec §3.2).

    The showcase quartet (GH #676/#678) — the price range / the tariff
    choice at booking plus ``tariff_type`` (web filters group contexts by
    it positively). ``tariff_type`` is REQUIRED with no default (the #284
    canon for ``audience`` in api-client: required, so a degraded response
    fails loudly) — an old backend against new web is a loud parse error,
    never a silent wrong price range. ``description`` travels since
    07.12.2026 (owner decision): the booking form shows it under the
    tariff title. Staff-only ``audience``/``service_id`` still never
    leave through the anonymous dictionary.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    description: str | None = None
    price: int
    tariff_type: TariffType


class ServicePublicMaterial(BaseModel):
    """Nested material of ``ServicePublicResponse`` (GH #606 spec §3.2).

    The "what to bring" list: the link ``note`` travels with the
    material's ``description`` (the ``note ?? description`` fallback,
    #223). The staff-contract ``id`` is dropped — the web never keys
    materials.
    """

    model_config = ConfigDict(from_attributes=True)

    title: str
    description: str
    note: str | None = None


class ServicePublicResponse(BaseModel):
    """Public services dictionary item — deliberately NOT
    ServiceResponse (ADR-015, #606 spec §3.2).

    Audience schema for the anonymous showcase dictionary
    ``GET /api/v1/public/services``: exactly the 10 showcase fields —
    the web-form fields (``title``, ``description``, ``image_url``,
    ``specialty``, ages) plus the nested transport (tariffs,
    materials, tags). ``max_age`` is the only nullable scalar (null =
    no upper age limit); ``description``/``image_url`` stay non-empty
    strings as at the source (empty string = none). Staff-only fields
    (``duration``, ``record_info``, ``archived``, ``is_public``,
    timestamps) never leave through this schema; archived and hidden
    rows are excluded server-side on the route. ``tags`` are plain
    title STRINGS sorted server-side (the ``PhotoPublicResponse``
    #493 precedent — assembled by an explicit mapper, never
    ``model_validate`` over ORM tags).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    description: str
    image_url: str
    specialty: str
    min_age: int
    max_age: int | None = None
    tariffs: list[ServicePublicTariff] = []
    group_booking_unavailable: bool = False
    materials: list[ServicePublicMaterial] = []
    tags: list[str] = []


class IndividualBookingTariff(BaseModel):
    id: str
    price: int


class IndividualBookingService(BaseModel):
    service_id: str
    title: str
    duration_minutes: int
    tariff: IndividualBookingTariff
    # GH #832: the group tariffs the ADDITIONAL guests pay — null when the
    # service holds no active group tariff of that audience (the form hides
    # that counter; the booking refuses such guests server-side).
    adult_tariff: IndividualBookingTariff | None = None
    kid_tariff: IndividualBookingTariff | None = None


class IndividualBookingLocation(BaseModel):
    """GH #832: the guest ceiling of a studio for the individual form —
    ``capacity`` deliberately never rides the public locations dictionary
    (ADR-015, the 5-field rows), so the booking's own read model carries it."""

    id: str
    capacity: int


class IndividualBookingSchedule(BaseModel):
    """The schedule rules of the site individual booking (GH #761 §1) — the
    ``SITE_BOOKING_*`` settings as the site consumes them."""
    work_start: str
    work_end: str
    slot_minutes: int
    lead_minutes: int


class IndividualBookingOptionsResponse(BaseModel):
    """``GET /api/v1/public/individual-booking-options`` (GH #761 §2)."""

    services: list[IndividualBookingService]
    locations: list[IndividualBookingLocation]
    schedule: IndividualBookingSchedule
