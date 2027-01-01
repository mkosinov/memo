"""Payroll rule version payloads."""
from datetime import date
from typing import Annotated, Literal, Self

from pydantic import BaseModel, Field, model_validator

Nonnegative = Annotated[int, Field(ge=0)]
Percent = Annotated[int, Field(ge=0, le=10000)]


class Rate(BaseModel):
    kind: Literal["percent", "fixed"]
    value: Nonnegative

    @model_validator(mode="after")
    def check_percent(self) -> Self:
        if self.kind == "percent" and self.value > 10000:
            raise ValueError("Процент должен быть от 0 до 100")
        return self


class Threshold(BaseModel):
    count: Annotated[int, Field(ge=1)]
    amount_kopecks: Nonnegative


class PayrollRules(BaseModel):
    name: str = Field(default="", max_length=200)
    starts_on: date | None = None
    standard: Rate | None = None
    services: dict[str, Rate] = Field(default_factory=dict)
    tariffs: dict[str, Percent] = Field(default_factory=dict)
    ordinary: list[Threshold] = Field(default_factory=list)
    remote: list[Threshold] = Field(default_factory=list)
    author_basis_points: Percent = 0


class DraftInput(BaseModel):
    rules: PayrollRules
    revision: int | None = Field(default=None, ge=1)


class RevisionInput(BaseModel):
    revision: int = Field(ge=1)


class PayrollAssignmentInput(BaseModel):
    starts_on: date
    rule_id: str = Field(min_length=1, max_length=36)
    remote_location_ids: list[Annotated[str, Field(min_length=1, max_length=36)]] = Field(default_factory=list)
