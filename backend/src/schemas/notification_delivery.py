"""Administrator notification delivery journal wire contract (#486)."""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from src.schemas.pagination import PaginationParams

DeliveryState = Literal["sent", "not_sent", "unknown", "in_flight", "skipped"]


class DeliveryListParams(PaginationParams):
    state: DeliveryState | None = None
    event: str | None = None
    date_from: date | None = None
    date_to: date | None = None


class DeliveryEvent(BaseModel):
    type: str
    occurred_at: datetime


class DeliveryClient(BaseModel):
    id: UUID
    name: str | None
    phone: str | None


class DeliveryAttempt(BaseModel):
    channel: str
    stage: str
    outcome: str | None
    error: str | None
    text: str | None
    occurred_at: datetime


class DeliveryChainTask(BaseModel):
    id: UUID
    channel: str | None
    status: str
    created_at: datetime
    last_error: str | None
    attempts: list[DeliveryAttempt]


class DeliveryMessage(BaseModel):
    channel: str
    source: str
    sent_at: datetime
    recipient_status: str | None
    recipient_status_supported: bool
    supported_receipts: list[str]
    status_observed_at: datetime | None
    status_source: str | None


class DeliveryItem(BaseModel):
    id: UUID
    created_at: datetime
    event: DeliveryEvent
    client: DeliveryClient | None
    address: str | None
    channels: list[str]
    state: DeliveryState
    skip_reason: str | None
    last_error: str | None
    recipient_status: str | None
    recipient_status_supported: bool
    status_observed_at: datetime | None
    status_source: str | None
    is_legacy: bool


class DeliveryDetail(DeliveryItem):
    text: str | None
    chain: list[DeliveryChainTask]
    messages: list[DeliveryMessage]


class ResendBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delivery_id: UUID


class ResendResult(BaseModel):
    id: UUID
