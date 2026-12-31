"""Pydantic schemas for photos."""

import re
from datetime import datetime
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from src.schemas.common import SortOrder, SortParams
from src.schemas.pagination import PaginationParams

PhotoSortBy = Literal["filename", "is_public", "created_at"]

#: A photo is owned by at most ONE of these (GH #211 4-owner model;
#: enforced by ``ck_photos_single_owner`` at the DB level).
OWNER_FIELDS = ("client_id", "service_id", "activity_id", "location_id")

_FILENAME_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def _sanitize_filename(value: str) -> str:
    """``BeforeValidator`` for ``filename`` (GH #517): strip outer whitespace,
    reject control characters (U+0000..U+001F, U+007F) → 422. Junk must not
    be stored: the web gallery URL allowlist normalizes too, but the contract
    should not ship such values in the first place."""
    cleaned = value.strip()
    if _FILENAME_CONTROL_CHARS.search(cleaned):
        raise ValueError("filename must not contain control characters")
    return cleaned


FilenameStr = Annotated[str, BeforeValidator(_sanitize_filename)]


def _reject_multiple_owners(values: dict[str, Any]) -> dict[str, Any]:
    """``mode="before"`` validator: at most one non-null owner per payload."""
    owners = [f for f in OWNER_FIELDS if values.get(f) is not None]
    if len(owners) > 1:
        raise ValueError(f"photo may have at most one owner; got: {', '.join(owners)}")
    return values


class _PhotoSource(BaseModel):
    filename: FilenameStr | None = None
    image_id: str | None = Field(default=None, min_length=1, max_length=80)

    @model_validator(mode="after")
    def require_one_source(self) -> Self:
        if (self.filename is None) == (self.image_id is None):
            raise ValueError("provide either filename or image_id")
        return self


def photo_variant_urls(photo_id: str, prefix: str) -> dict[str, str]:
    return {
        "preview_url": f"{prefix}/{photo_id}/file/preview",
        "large_url": f"{prefix}/{photo_id}/file/large",
    }


class PhotoVariantURLs(BaseModel):
    preview_url: str | None = Field(default=None, exclude_if=lambda value: value is None)
    large_url: str | None = Field(default=None, exclude_if=lambda value: value is None)


class PhotoCreate(_PhotoSource):
    """Request schema for creating a photo."""

    client_id: str | None = None
    service_id: str | None = None
    activity_id: str | None = None
    location_id: str | None = None
    is_public: bool = False
    tag_ids: list[str] = []
    _owners = model_validator(mode="before")(_reject_multiple_owners)


class PhotoUpdate(_PhotoSource):
    """Request schema for updating a photo (full replacement via PUT).

    Provide one source and the publicity flag.
    """

    client_id: str | None = None
    service_id: str | None = None
    activity_id: str | None = None
    location_id: str | None = None
    is_public: bool
    tag_ids: list[str] | None = None
    _owners = model_validator(mode="before")(_reject_multiple_owners)


class PhotoPatch(BaseModel):
    """Request schema for partial update (PATCH /api/v1/photos/{id}).
    All fields optional. None means 'don't change'.

    No multiple-owner payload validator here: PATCH semantics need the
    MERGED field set (payload + stored row), so the check lives in the
    service (GH #211 Task 3).

    ``tag_ids``: if sent → hard-replace all tag links. If not sent → preserve existing.
    """

    filename: FilenameStr | None = None
    image_id: str | None = Field(default=None, min_length=1, max_length=80)
    client_id: str | None = None
    service_id: str | None = None
    activity_id: str | None = None
    location_id: str | None = None
    is_public: bool | None = None
    tag_ids: list[str] | None = None


    @model_validator(mode="after")
    def validate_source(self) -> Self:
        if self.image_id is not None and "filename" in self.model_fields_set:
            raise ValueError("provide either filename or image_id")
        if "image_id" in self.model_fields_set and self.image_id is None:
            raise ValueError("image_id cannot be null")
        return self


class PhotoTagResponse(BaseModel):
    """Tag reference in photo response."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str


class PhotoListParams(SortParams[PhotoSortBy], PaginationParams):
    """Query parameters for GET /api/v1/photos (#211).

    Injected as ``Annotated[PhotoListParams, Query()]`` (Query, not
    Depends: this model is the sole query-param carrier for the photos
    list handler — no scalar-param mixing; fastapi #12481).

    Sort (GH #367): inherits the shared ``SortParams`` brick; the
    ``created_at``/``desc`` defaults are re-declared here per the spec
    §4.1 defaults rule — **the desc default is load-bearing**: the photo
    table shows newest first, flipping it to asc would invert the table.
    """

    q: str | None = Field(default=None, min_length=2, max_length=100)
    client_id: str | None = None
    location_id: str | None = None
    activity_id: str | None = None
    service_id: str | None = None
    # GH #479 Изменение 4: publicity filter — the /web showcase successor
    # (None = no filter; the web gallery sends is_public=true).
    is_public: bool | None = None
    tag_id: list[str] | None = Field(
        default=None,
        description="repeatable; AND semantics — photo must have ALL selected tags",
    )
    sort_by: PhotoSortBy = "created_at"
    sort_order: SortOrder = "desc"


class PublicPhotoListParams(PaginationParams):
    """Query params for ``GET /api/v1/public/photos`` — the #576 brick.

    Deliberately NOT ``PhotoListParams``: that schema carries the admin
    filter surface (``q`` / ``tag_id`` / ``is_public`` / ``sort_by`` …,
    see the fields above) — wiring it into the anonymous showcase route
    would activate those filters for anonymous callers (surface
    widening, ADR-015). The showcase adds exactly ONE filter on top of
    pagination: ``service_id`` (#576), typed per the ``client_id``
    precedent in ``PhotoListParams`` — a plain optional string whose
    value is discriminated by the query itself, not by UUID validation.
    Injected ONLY as ``Annotated[PublicPhotoListParams, Query()]`` — no
    scalar-param siblings (fastapi #12481, domain rule 8).
    """

    service_id: str | None = None


class PhotoResponse(PhotoVariantURLs):
    """Response schema for a photo."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    filename: str
    image_id: str | None = Field(default=None, exclude_if=lambda value: value is None)
    client_id: str | None = None
    service_id: str | None = None
    activity_id: str | None = None
    location_id: str | None = None
    is_public: bool = False
    tags: list[PhotoTagResponse] = []
    client_name: str | None = None
    created_at: datetime
    updated_at: datetime


class PhotoPublicResponse(PhotoVariantURLs):
    """Public gallery photo — deliberately NOT PhotoResponse (ADR-015).

    Audience schema for the anonymous showcase ``GET /api/v1/public/photos``:
    only what the web gallery consumes. Tags resolve to plain title strings
    server-side (the ``MyPhotoItem`` convention, ``schemas/my.py``).
    Owner/service fields, timestamps and ``is_public`` never leave through
    this schema — ``is_public`` is a forced constant on the route.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    filename: str
    tags: list[str] = []
