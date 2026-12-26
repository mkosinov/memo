"""Admin notification template API contract (#592)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from src.schemas.pagination import PaginationParams

#: Template event codes (#817): the legacy shared code plus one code per
#: recipient role (client | master | admin).
TemplateEventCode = Literal[
    "new_record", "new_record_client", "new_record_master", "new_record_admin"
]


class TemplateListParams(PaginationParams):
    event: TemplateEventCode | None = None
    channel: Literal["telegram", "universal"] | None = None


class TemplatePreviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_type: TemplateEventCode
    channel: Literal["telegram"] | None
    body: str = Field(min_length=1, max_length=16384)

    @field_validator("body")
    @classmethod
    def reject_blank_body(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("body must contain text")
        return value


class TemplateWriteBody(TemplatePreviewBody):
    title: str = Field(min_length=1, max_length=255)

    @field_validator("title", mode="before")
    @classmethod
    def strip_title(cls, value: str) -> str:
        if not isinstance(value, str):
            return value
        title = value.strip()
        if not title:
            raise ValueError("title must contain text")
        return title


class TemplateSample(BaseModel):
    render_mode: Literal["none", "html"]
    rendered_text: str


class TemplatePreviewResponse(BaseModel):
    samples: list[TemplateSample]


class TemplateResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    event_type: str
    channel: str | None
    title: str
    body: str
    is_default: bool
    created_at: datetime
    updated_at: datetime
