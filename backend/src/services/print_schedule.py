"""Select printable public studio events in the business wall clock."""

import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Literal
from urllib.parse import urlencode, urlsplit

from pydantic import BaseModel, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.config import settings
from src.models.activity import Activity
from src.models.location import Location
from src.models.service import Service


class PrintScheduleParams(BaseModel):
    location_id: str
    mode: Literal["week", "period"]
    start: date
    days: int | None = None
    format: Literal["pdf", "jpg"]
    include_date: bool = True

    @field_validator("start", mode="before")
    @classmethod
    def validate_date(cls, value: str) -> str:
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("Укажите дату в формате YYYY-MM-DD")
        return value

    @field_validator("days", mode="before")
    @classmethod
    def validate_number_of_days(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[0-9]{1,2}", str(value)):
            raise ValueError("Укажите целое количество дней от 1 до 31")
        return value

    @model_validator(mode="after")
    def validate_interval(self) -> "PrintScheduleParams":
        if self.mode == "week":
            if self.start.weekday() != 0 or self.days is not None:
                raise ValueError("Неделя должна начинаться в понедельник и длиться семь дней")
        elif self.days is None or not 1 <= self.days <= 31:
            raise ValueError("Укажите целое количество дней от 1 до 31")
        if self.start > date.max - timedelta(days=self.duration):
            raise ValueError("Дата окончания выходит за пределы календаря")
        return self

    @property
    def duration(self) -> int:
        return self.days if self.days is not None else 7


@dataclass(frozen=True)
class PrintEvent:
    start: datetime
    title: str
    min_age: int
    max_age: int | None
    print_age_label: str | None = None


async def get_printable_studio(session: AsyncSession, location_id: str) -> Location | None:
    result = await session.scalars(
        select(Location).where(
            Location.id == location_id,
            Location.is_active.is_(True),
            Location.is_public.is_(True),
        )
    )
    return result.one_or_none()


async def get_printable_events(
    session: AsyncSession,
    params: PrintScheduleParams,
) -> list[PrintEvent]:
    # Activity.start is stored as naive local time in BUSINESS_TIMEZONE.
    start = datetime.combine(params.start, time.min)
    end = start + timedelta(days=params.duration)
    rows = await session.execute(
        select(
            Activity.start,
            Service.title,
            Service.use_online_title,
            Service.online_title,
            Service.min_age,
            Service.max_age,
            Service.print_age_label,
        )
        .join(Service, Activity.service_id == Service.id)
        .where(
            Activity.location_id == params.location_id,
            Activity.start >= start,
            Activity.start < end,
            Activity.is_private.is_not(True),
            Service.is_active.is_(True),
            Service.is_public.is_(True),
        )
        .order_by(Activity.start, Activity.id)
    )
    return [
        PrintEvent(
            row.start,
            (row.online_title if row.use_online_title else None) or row.title,
            row.min_age,
            row.max_age,
            row.print_age_label,
        )
        for row in rows
    ]


def studio_booking_link(short_title: str) -> str:
    origin = settings.PUBLIC_WEB_BASE_URL
    if not origin or any(character.isspace() or ord(character) < 32 for character in origin):
        raise ValueError("Missing or invalid public web origin")
    url = urlsplit(origin)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.password is not None
        or url.path
        or any(character in origin for character in "?#\\")
        or url.port == 0
    ):
        raise ValueError("Expected an HTTPS origin")
    return f"{origin}/?{urlencode({'locations': short_title})}"
