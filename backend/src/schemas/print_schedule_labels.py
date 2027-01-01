"""Shared labels for printed schedules."""

import re
from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

MonthLabel = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12)]
Audience = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
AgePattern = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
AGE_PLACEHOLDER = re.compile(r"\{(audience|min|max|unit)\}")


class PrintScheduleLabels(BaseModel):
    model_config = ConfigDict(frozen=True, str_strip_whitespace=True)

    months: tuple[MonthLabel, ...]
    children: Audience
    adults: Audience
    mixed: Audience
    from_age: AgePattern
    up_to_age: AgePattern
    age_range: AgePattern
    exact_age: AgePattern

    @model_validator(mode="after")
    def validate_labels(self) -> Self:
        if len(self.months) != 12:
            raise ValueError("Укажите 12 сокращений месяцев")
        patterns = (
            (self.from_age, {"min"}),
            (self.up_to_age, {"max"}),
            (self.age_range, {"min", "max"}),
            (self.exact_age, {"min", "max"}),
        )
        for pattern, ages in patterns:
            literal = AGE_PLACEHOLDER.sub("", pattern)
            fields = set(AGE_PLACEHOLDER.findall(pattern))
            if "{" in literal or "}" in literal or not fields <= ages | {"audience", "unit"}:
                raise ValueError("Проверьте подстановки аудитории, возраста и единицы измерения")
        return self
