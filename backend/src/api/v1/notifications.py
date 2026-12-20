"""Admin-only notification journal and manual send endpoints (#486)."""

from collections.abc import Iterator
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from src.auth.permissions import require_admin
from src.core.config import settings
from src.db import SessionDep
from src.errors import ErrorDetail
from src.notification.deliveries import get_delivery, list_deliveries
from src.notification.queue import FakeQueue, NotificationQueue, TaskPayload
from src.notification.redis_queue import RedisQueue
from src.notification.scenarios import ManualResendError, resend_notification
from src.schemas.common import PaginatedResponse
from src.schemas.notification_delivery import (
    DeliveryDetail,
    DeliveryItem,
    DeliveryListParams,
    ResendBody,
    ResendResult,
)

router = APIRouter(tags=["notifications"], dependencies=[Depends(require_admin)])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail=ErrorDetail(code=code, message=message).model_dump())


class _LazyRedisQueue:
    """Delay transport creation until a valid resend has been committed."""

    def __init__(self) -> None:
        self._queue: RedisQueue | None = None

    def enqueue_task(self, payload: TaskPayload) -> None:
        if self._queue is None:
            self._queue = RedisQueue(settings.REDIS_URL.get_secret_value())
        self._queue.enqueue_task(payload)

    def close(self) -> None:
        if self._queue is not None:
            self._queue.close()


def notification_queue() -> Iterator[NotificationQueue]:
    """Request producer; injectable in tests without an external transport."""
    # Dependencies run before the route body. Keep the disabled stack's
    # response independent of REDIS_URL, which may be unset in that mode.
    if not settings.NOTIFICATION_ENABLED or settings.ENV == "testing":
        yield FakeQueue()
        return
    queue = _LazyRedisQueue()
    try:
        yield queue  # type: ignore[misc]  # Producer needs only enqueue_task.
    finally:
        queue.close()


@router.get("/deliveries", response_model=PaginatedResponse[DeliveryItem])
async def get_deliveries(
    session: SessionDep,
    params: Annotated[DeliveryListParams, Query()],
) -> PaginatedResponse[DeliveryItem]:
    if params.date_from and params.date_to and params.date_from > params.date_to:
        raise _error(422, "VALIDATION_ERROR", "date_from must not be after date_to")
    items, total = await list_deliveries(
        session, page=params.page, per_page=params.per_page,
        state=params.state, event_type=params.event,
        date_from=params.date_from, date_to=params.date_to,
    )
    return PaginatedResponse(items=[DeliveryItem.model_validate(item) for item in items],
                             total=total, page=params.page, per_page=params.per_page)


@router.get("/deliveries/{root_id}", response_model=DeliveryDetail)
async def get_delivery_detail(root_id: UUID, session: SessionDep) -> DeliveryDetail:
    item = await get_delivery(session, str(root_id))
    if item is None:
        raise _error(404, "NOTIFICATION_DELIVERY_NOT_FOUND", "Доставка не найдена")
    return DeliveryDetail.model_validate(item)


@router.post("/send", status_code=201, response_model=ResendResult)
async def send_again(
    body: ResendBody,
    session: SessionDep,
    queue: Annotated[NotificationQueue, Depends(notification_queue)],
) -> ResendResult:
    if not settings.NOTIFICATION_ENABLED:
        raise _error(503, "NOTIFICATION_STACK_DISABLED", "Отправка уведомлений отключена")
    try:
        task = await resend_notification(session, queue, str(body.delivery_id))
    except ManualResendError as exc:
        status = 404 if exc.code == "NOTIFICATION_DELIVERY_NOT_FOUND" else 409
        raise _error(status, exc.code, exc.code) from exc
    return ResendResult(id=UUID(task.id))
