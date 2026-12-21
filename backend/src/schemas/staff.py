"""Pydantic schemas for the staff directory (GH #266 D5/D6/D8).

Composite card contract: the person (``staff``) carries an optional master
section (``master: {specialty, color} | null`` — the 1:0..1 ``masters``
extension), a list of position ids (M2M ``staff_positions``), and — on
create only — an account-creation flag (``create_user: {phone} | false``
— passwordless since #348; the password is set by the owner via the
one-time setup link). ``StaffResponse`` inverts ``is_active`` into
``archived`` like every archive-aware entity; the embedded ``master``
view carries its own ``archived`` (the schedule flag, D3).
"""

from __future__ import annotations

from datetime import datetime  # noqa: TC003 — pydantic resolves field types at runtime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, computed_field, model_validator

from src.models.enums import ArchiveStatus, UserRole
from src.schemas.common import SortParams
from src.schemas.pagination import PaginationParams

# Sort whitelist for GET /api/v1/staff (#266 «API (после)»): position is
# EXCLUDED — a person holds several positions (M2M), server-side sort over
# the join is ambiguous. Keys = the StaffTable column keys.
StaffSortBy = Literal["name", "specialty", "color", "avatar", "status"]


class StaffListParams(SortParams[StaffSortBy], PaginationParams):
    """Query parameters for GET /api/v1/staff (GH #371 §4.1).

    Composed of the live bricks: ``SortParams[StaffSortBy]`` (mechanics
    #367 — no fixed default here, the ``sort_by=None`` fallback order
    stays at the route) + ``PaginationParams`` (``page``/``per_page``
    and the ``id`` set filter, #232). The router's former scalar query
    siblings ride along 1:1: ``status`` (ACTIVE default), ``q`` (2..100
    — substring on first_name/last_name or exact full-UUID id).
    Injected as ``Annotated[StaffListParams, Query()]`` — scalar query
    siblings are banned (fastapi PR #12481; domain rule 8, #371).
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE
    q: str | None = Field(default=None, min_length=2, max_length=100)


class MasterSection(BaseModel):
    """Master section of the card (D5): specialty set + color.

    GH #599: ``specialty_ids`` — the hard-replace direction set (the M2M
    ``staff_specialties``); duplicates are deduped, >50 distinct ids →
    422, an unknown id → 422 (existence is validated at the SERVICE
    level, the ``position_ids`` pattern — so the schema deliberately
    accepts an empty list and the empty-set-on-live-section case raises
    ``SPECIALTY_REQUIRED`` there, not as a generic VALIDATION_ERROR).

    ``archived`` (T8 Gap A): optional schedule-archive request — ``None``
    (absent) = don't touch ``masters.is_active``; ``True`` = archive the
    section (row kept, D7); ``False`` = restore the acting schedule state.
    """

    model_config = ConfigDict(extra="forbid")

    specialty_ids: list[UUID] = []
    color: str = ""
    archived: bool | None = None


class MasterSectionView(BaseModel):
    """Master-section projection in ``StaffResponse`` (schedule side).

    GH #599: ``specialty`` is the DISPLAY string — the linked dictionary
    titles joined «, » alphabetically (never input order); the ids ride
    along in the SAME title order. Both are filled by the serializer
    from the pre-fetched links (explicit construction — the ORM ``Master``
    row no longer carries a specialty column).
    """

    model_config = ConfigDict(from_attributes=True)

    specialty: str
    specialty_ids: list[str] = []
    color: str
    is_active: bool = Field(exclude=True)
    created_at: datetime
    updated_at: datetime

    # ``@computed_field`` over ``@property`` is pydantic's documented
    # pattern; mypy cannot type a decorator stacked on @property
    # (known limitation) — the pin is the honest suppression.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def archived(self) -> bool:
        """Schedule-archive flag, inverted like every archive-aware entity."""
        return not self.is_active


class CreateUserSection(BaseModel):
    """Account-creation checkbox (D6): phone, create-only — #348 breaking.

    The PASSWORD field is REMOVED (#348, spec §5): the admin only enters
    the phone; the account lands passwordless (``password_hash`` NULL)
    and the owner sets the password via the one-time setup link the
    admin hands over. The dev CLI surface (``usecases/user.py::
    create_user``) keeps direct password entry — not a user flow.

    ``role`` (GH #263 D10): the manual role override. ``None`` (absent) →
    the service fills the role from the position template; a sent value
    always wins (ручная правка роли остаётся).
    """

    model_config = ConfigDict(extra="forbid")

    phone: str = Field(min_length=1, max_length=20)
    role: UserRole | None = None


class StaffAccountPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    phone: str = Field(min_length=1, max_length=20)


class StaffAccountCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    phone: str
    role: UserRole | None
    is_active: bool
    password_is_set: bool
    staff_id: str | None
    staff_name: str | None
    client_name: str | None


class StaffAccountPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    suggested_role: UserRole
    candidate: StaffAccountCandidate | None


class StaffAccountAttachRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    phone: str = Field(min_length=1, max_length=20)
    role: UserRole
    expected_user_id: str | None
    expected_role: UserRole | None

    @model_validator(mode="after")
    def validate_expectations(self) -> StaffAccountAttachRequest:
        if self.expected_user_id is None and self.expected_role is not None:
            raise ValueError("expected_role должен быть null без expected_user_id")
        if self.expected_role is not None and self.role != self.expected_role:
            raise ValueError("role должен совп\u0430д\u0430ть \u0441 непустым expected_role")
        return self


class StaffBase(BaseModel):
    """Shared person fields for create/update."""

    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    avatar_url: str | None = None
    sort_order: int = 0


class StaffCreate(StaffBase):
    """Request schema for creating a staff card (D6 flags included).

    ``create_user`` is CREATE-ONLY: it never appears on update (an account
    is created exactly once, with the card or later via #263).
    """

    model_config = ConfigDict(extra="forbid")

    master: MasterSection | None = None
    position_ids: list[str] = []
    create_user: CreateUserSection | Literal[False] = False


class StaffUpdate(StaffBase):
    """Request schema for full update via PUT — card + sections, atomically.

    ``master``: section payload = upsert; ``null`` = remove (blocked by
    activities, D7). ``position_ids`` = full replace. ``is_active`` is NOT
    accepted (#178/#207 pattern): lifecycle goes through the archive/restore
    POST endpoints.
    """

    model_config = ConfigDict(extra="forbid")

    master: MasterSection | None = None
    position_ids: list[str] = []
    # GH #263 D10: the manual role override for the linked account — a sent
    # value beats the position template; absent → the template decides (and
    # applies only when the position set is part of the update).
    role: UserRole | None = None


class StaffPatch(BaseModel):
    """Request schema for partial update (PATCH) — only sent keys apply.

    ``master`` is three-state here: absent = keep the section as is;
    ``null`` = remove; payload = upsert. ``position_ids`` applies only when
    sent (full replace of the set).
    """

    model_config = ConfigDict(extra="forbid")

    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    avatar_url: str | None = None
    sort_order: int | None = None
    master: MasterSection | None = None
    position_ids: list[str] | None = None
    # GH #263 D10: manual role override for the linked account (wins over
    # the position template).
    role: UserRole | None = None


class StaffAccountView(BaseModel):
    """The card's current account block (#348 spec §5).

    ``{id, phone, role, password_is_set, is_active, link_expires_at}`` —
    the «Учётка» card block. Built by the staff serializer over the linked
    ``users`` row (``staff_id`` UNIQUE ⇒ at most one) LEFT JOINed with
    its LIVE setup token: ``link_expires_at`` is the expiry of the
    live link (``used_at IS NULL`` and unexpired) or ``None`` — a used
    or expired link carries no date. ``is_active = false`` = the
    account is archived (the block STAYS — the frontend renders it
    read-only). ``password_is_set`` derives from the stored hash
    (NULL = passwordless, #348) via the ``UserAccountResponse``
    computed-field precedent.

    ``id`` is the account's own ``users.id`` — the addressable key the
    frontend uses for the users-vertical calls (``PATCH /users/{id}``,
    ``POST /users/{id}/password-link``). ``staff.id`` ≠ ``users.id``
    (different tables), and the block is the only frontend source: the
    admin UI must not guess or probe. Additive-only change (#348 Task 7
    wiring decision, option (a)).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    phone: str
    # #611 (spec §3.1): nullable — a linked account may carry no staff
    # role (a client-only user linked to the card whose position maps to
    # no role); the field mirrors ``users.role`` AS-IS.
    role: str | None
    is_active: bool
    # Source attribute for the derived flag — never on the wire.
    password_hash: str | None = Field(exclude=True)
    link_expires_at: datetime | None = None

    # Same pydantic-on-@property stacking as MasterSectionView above.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def password_is_set(self) -> bool:
        """True when the account has a password hash (NULL = passwordless)."""
        return self.password_hash is not None


class StaffResponse(StaffBase):
    """Response schema for a staff card (master section + positions filled).

    ``archived`` = person archive (``staff.is_active`` inverted, #207 §3.1
    pattern); ``master.archived`` = schedule flag (D3) — independent.
    ``has_user`` (T8 Gap B): a users row is linked to the card — ANY
    ``is_active`` (an archived account still counts: the D6 dismissal
    checkbox «Архивировать учётку» is shown when an account exists at all).
    ``account`` (#348 spec §5): the linked account's projection incl. the
    live setup-link expiry — ``None`` when the card has no account at all.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    master: MasterSectionView | None = None
    position_ids: list[str] = []
    has_user: bool = False
    account: StaffAccountView | None = None
    created_at: datetime
    updated_at: datetime
    is_active: bool = Field(exclude=True)

    # Same pydantic-on-@property stacking as MasterSectionView above.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def archived(self) -> bool:
        return not self.is_active


class StaffArchiveRequest(BaseModel):
    """Body of POST /staff/{id}/archive — D6 dismissal checkboxes.

    Defaults ``true`` mirror the preselected dialog checkboxes: an archive
    call without a body = consent to the preselected choice (D6).
    """

    model_config = ConfigDict(extra="forbid")

    archive_master: bool = True
    archive_user: bool = True


class StaffDeleteBody(BaseModel):
    """DELETE /api/v1/staff/{id} body — the deferred-delete commit
    state (GH #345 §4.1, mirror of ``TagDeleteBody`` / #318 D2).

    * ``expected`` — id-sets per non-auto FK entity. Staff's only
      non-auto dep is ``activities`` (blocked — never confirmed by the
      user, but its id-set still participates in the race gate: an
      activity that appeared mid-window must 409, not 422); the
      clean/all-auto path sends ``{}``.
    * ``resolutions`` — the user's cascade choices; every non-block
      Staff dep is AUTO (users, masters, master_tags, staff_positions),
      so a successful commit never needs them (the full branch is still
      honored — contract for API consumers and races, spec §4.4).

    Both optional at the schema level: ``?dry_run=true`` needs no body,
    and the execute-path requirement (``expected`` mandatory) is
    enforced in the route branch so the preview stays body-free.
    Unknown body keys are ignored (family semantics §16).
    """

    resolutions: dict[str, str] | None = None
    expected: dict[str, list[str]] | None = None
