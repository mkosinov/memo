"""Administrative offers and public painting catalog."""
from decimal import Decimal
from typing import Annotated, Literal
from unicodedata import category
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from src.schemas.pagination import MAX_LIST_IDS, PaginationParams


class ShopOfferListParams(PaginationParams):
    per_page: int = Field(default=24, ge=1, le=MAX_LIST_IDS)


class PaintingListParams(ShopOfferListParams):
    materials: str = Field(default="", max_length=1000)


def validate_title(value: str) -> str:
    if any(category(char) == "Cc" for char in value):
        raise ValueError("Invalid title")
    return value


def validate_materials(value: str) -> str:
    if any(char != "\n" and category(char) == "Cc" for char in value):
        raise ValueError("Invalid materials")
    return value


Price = Annotated[int, Field(strict=True, gt=0, le=90_071_992_547_409)]
Nominal = Annotated[int, Field(strict=True, gt=0, le=9_007_199_254_740_991)]
Size = Annotated[Decimal, Field(gt=0, allow_inf_nan=False)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(validate_title)]
Materials = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000), AfterValidator(validate_materials)]


class CertificateCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["certificate"]
    price_rub: Price
    nominal_rub: Nominal


class PaintingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["painting"]
    price_rub: Price
    title: Title
    materials: Materials
    width_cm: Size
    height_cm: Size
    studio_id: UUID
    photo_ids: list[UUID] = Field(default_factory=list)


OfferCreate = Annotated[CertificateCreate | PaintingCreate, Field(discriminator="kind")]


class OfferPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: Annotated[int, Field(strict=True, ge=1)]
    price_rub: Price | None = None
    nominal_rub: Nominal | None = None
    title: Title | None = None
    materials: Materials | None = None
    width_cm: Size | None = None
    height_cm: Size | None = None
    studio_id: UUID | None = None
    photo_ids: list[UUID] | None = None
    published: bool | None = None
    sold: bool | None = None
    sale_author_id: UUID | None = None


class StudioView(BaseModel):
    id: str
    title: str
    address: str | None


class PaintingDetails(BaseModel):
    title: str
    materials: str
    width_cm: Decimal
    height_cm: Decimal
    sold: bool
    studio: StudioView
    photo_urls: list[str]


class PaintingView(BaseModel):
    id: str
    kind: Literal["painting"] = "painting"
    currency: Literal["RUB"] = "RUB"
    price_rub: int
    price_kopecks: int
    details: PaintingDetails


class AdminOfferView(BaseModel):
    id: str
    kind: Literal["certificate", "painting"]
    price_rub: int
    nominal_rub: int | None
    published: bool
    revision: int
    title: str | None = None
    materials: str | None = None
    width_cm: Decimal | None = None
    height_cm: Decimal | None = None
    sold: bool | None = None
    sale_author_id: str | None = None
    studio_id: str | None = None
    studio_title: str | None = None
    photo_ids: list[str] = Field(default_factory=list)
    exclusion_reason: str | None = None
