"""Anonymous shop API schemas."""

from datetime import datetime
from typing import Annotated, Literal
from unicodedata import category
from uuid import UUID

from pydantic import UUID4, BaseModel, ConfigDict, Field, StringConstraints, field_validator

PositiveRubles = Annotated[int, Field(strict=True, gt=0)]
PositiveDays = Annotated[int, Field(strict=True, gt=0)]


class CertificateTerms(BaseModel):
    nominal_rub: int
    validity_days: int | None


class ShopOfferView(BaseModel):
    id: UUID
    kind: Literal["certificate"] = "certificate"
    currency: Literal["RUB"] = "RUB"
    price_rub: int
    price_kopecks: int
    details: CertificateTerms


class CertificateSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_nominal_rub: PositiveRubles
    expected_validity_days: PositiveDays | None
    inscription: Annotated[str, StringConstraints(strict=True, max_length=200)] = ""

    @field_validator("inscription")
    @classmethod
    def validate_inscription(cls, value: str) -> str:
        if any(char != "\n" and category(char) in {"Cc", "Cs"} for char in value):
            raise ValueError("Invalid inscription characters")
        return value


class ShopSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    offer_id: UUID
    kind: Annotated[str, StringConstraints(strict=True)]
    expected_price_rub: PositiveRubles
    details: CertificateSelection


class ShopCheckout(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID4
    items: Annotated[list[ShopSelection], Field(min_length=1, max_length=20)]


class CertificateSnapshot(BaseModel):
    nominal_rub: int
    validity_days: int
    inscription: str


class ShopItemView(BaseModel):
    id: UUID
    offer_id: UUID
    kind: Literal["certificate"]
    price_rub: float
    price_kopecks: int
    details: CertificateSnapshot


class ShopOrderView(BaseModel):
    id: UUID
    currency: Literal["RUB"]
    total_rub: float
    total_kopecks: int
    payment_configured: bool
    created_at: datetime
    status: Literal["pending_payment", "paid"]
    items: list[ShopItemView]
