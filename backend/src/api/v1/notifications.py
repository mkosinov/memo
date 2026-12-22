"""Admin-only notification journal and manual send endpoints (#486)."""

from collections.abc import Iterator
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from src.auth.permissions import require_admin, verify_fetch_metadata
from src.core.config import settings
from src.db import SessionDep
from src.errors import ErrorCode, ErrorDetail
from src.events.audit import current_actor
from src.models.audit_log import AuditLog
from src.notification.assembly import RenderError, preview_template
from src.notification.deliveries import get_delivery, list_deliveries
from src.notification.models import NotificationTemplate
from src.notification.queue import FakeQueue, NotificationQueue, TaskPayload
from src.notification.queue_clear import (
    CLEAR_REQUIRES_PAUSE,
    QueueClearError,
    clear_queue,
)
from src.notification.redis_queue import RedisQueue
from src.notification.scenarios import ManualResendError, resend_notification
from src.notification.settings import get_sending_paused, set_sending_paused
from src.schemas.common import PaginatedResponse
from src.schemas.notification_delivery import (
    DeliveryDetail,
    DeliveryItem,
    DeliveryListParams,
    ResendBody,
    ResendResult,
)
from src.schemas.notification_settings import (
    NotificationSettingsResponse,
    NotificationSettingsWriteBody,
    QueueClearResult,
)
from src.schemas.notification_template import (
    TemplateListParams,
    TemplatePreviewBody,
    TemplatePreviewResponse,
    TemplateResponse,
    TemplateSample,
    TemplateWriteBody,
)

router = APIRouter(tags=["notifications"], dependencies=[Depends(require_admin)])


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status, detail=ErrorDetail(code=code, message=message).model_dump()
    )


class _LazyRedisQueue:
    """Delay transport creation until the first queue touch — a valid
    resend has been committed, or an operator stop-crane endpoint needs
    the stream (the producer + operator seam only; the dispatcher half
    of the protocol lives in its own process)."""

    def __init__(self) -> None:
        self._queue: RedisQueue | None = None

    def _redis(self) -> RedisQueue:
        if self._queue is None:
            self._queue = RedisQueue(settings.REDIS_URL.get_secret_value())
        return self._queue

    def enqueue_task(self, payload: TaskPayload) -> str:
        return self._redis().enqueue_task(payload)

    def snapshot_task_records(self) -> list[tuple[str, TaskPayload]]:
        return self._redis().snapshot_task_records()

    def delete_task_records(self, entry_ids: list[str]) -> int:
        return self._redis().delete_task_records(entry_ids)

    def queue_length(self) -> int:
        return self._redis().queue_length()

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
        yield queue  # type: ignore[misc]  # Producer + operator seam only.
    finally:
        queue.close()


def _template_error(status: int, code: ErrorCode) -> HTTPException:
    messages = {
        ErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND: "Шаблон не найден",
        ErrorCode.NOTIFICATION_TEMPLATE_EXISTS: "Шаблон для этой пары уже существует",
        ErrorCode.NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED: "Дефолтный шаблон защищён",
        ErrorCode.NOTIFICATION_TEMPLATE_RENDER_ERROR: "Не удалось проверить текст шаблона",  # noqa: RUF001
    }
    return _error(status, code.value, messages[code])


def _check_template(body: str, channel: str | None) -> list[dict[str, str]]:
    try:
        return preview_template(body, channel)
    except RenderError as exc:
        raise _template_error(422, ErrorCode.NOTIFICATION_TEMPLATE_RENDER_ERROR) from exc


def _is_template_pair_conflict(exc: IntegrityError) -> bool:
    cause = exc.orig
    diagnostic = getattr(cause, "diag", None)
    if getattr(diagnostic, "constraint_name", None) == "uq_notification_templates_event_channel":
        return True
    return "uq_notification_templates_event_channel" in str(cause)


def _audit_template(session: SessionDep, action: str, row: NotificationTemplate) -> None:
    actor = current_actor()
    if actor is None:
        return
    session.add(
        AuditLog(
            user_id=actor.user_id,
            user_role=actor.roles[0] if actor.roles else None,
            action=action,
            entity="notification_templates",
            entity_id=row.id,
            entity_label=row.title[:255],
            changes={"event_type": row.event_type, "channel": row.channel},
        )
    )


@router.get("/templates", response_model=PaginatedResponse[TemplateResponse])
async def get_templates(
    session: SessionDep,
    params: Annotated[TemplateListParams, Query()],
) -> PaginatedResponse[TemplateResponse]:
    stmt = select(NotificationTemplate)
    if params.id is not None:
        stmt = stmt.where(NotificationTemplate.id.in_([str(value) for value in params.id]))
    if params.event is not None:
        stmt = stmt.where(NotificationTemplate.event_type == params.event)
    if params.channel == "universal":
        stmt = stmt.where(NotificationTemplate.channel.is_(None))
    elif params.channel is not None:
        stmt = stmt.where(NotificationTemplate.channel == params.channel)
    total = (await session.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (
        (
            await session.execute(
                stmt.order_by(
                    NotificationTemplate.event_type,
                    NotificationTemplate.channel,
                    NotificationTemplate.created_at,
                    NotificationTemplate.id,
                )
                .limit(params.per_page)
                .offset((params.page - 1) * params.per_page)
            )
        )
        .scalars()
        .all()
    )
    return PaginatedResponse(
        items=[TemplateResponse.model_validate(row) for row in rows],
        total=total,
        page=params.page,
        per_page=params.per_page,
    )


@router.post("/templates/preview", response_model=TemplatePreviewResponse)
async def preview_template_route(body: TemplatePreviewBody) -> TemplatePreviewResponse:
    samples = _check_template(body.body, body.channel)
    return TemplatePreviewResponse(
        samples=[TemplateSample.model_validate(sample) for sample in samples]
    )


@router.post(
    "/templates",
    status_code=201,
    response_model=TemplateResponse,
    dependencies=[Depends(verify_fetch_metadata)],
)
async def create_template(body: TemplateWriteBody, session: SessionDep) -> TemplateResponse:
    _check_template(body.body, body.channel)
    row = NotificationTemplate(**body.model_dump(), is_default=False)
    session.add(row)
    try:
        await session.flush()
        _audit_template(session, "create", row)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        if _is_template_pair_conflict(exc):
            raise _template_error(409, ErrorCode.NOTIFICATION_TEMPLATE_EXISTS) from exc
        raise
    return TemplateResponse.model_validate(row)


@router.put(
    "/templates/{template_id}",
    response_model=TemplateResponse,
    dependencies=[Depends(verify_fetch_metadata)],
)
async def update_template(
    template_id: UUID, body: TemplateWriteBody, session: SessionDep
) -> TemplateResponse:
    row = await session.get(NotificationTemplate, str(template_id))
    if row is None:
        raise _template_error(404, ErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND)
    if row.is_default and (body.event_type != row.event_type or body.channel != row.channel):
        raise _template_error(409, ErrorCode.NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED)
    _check_template(body.body, body.channel)
    for key, value in body.model_dump().items():
        setattr(row, key, value)
    try:
        await session.flush()
        _audit_template(session, "update", row)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        if _is_template_pair_conflict(exc):
            raise _template_error(409, ErrorCode.NOTIFICATION_TEMPLATE_EXISTS) from exc
        raise
    return TemplateResponse.model_validate(row)


@router.delete(
    "/templates/{template_id}", status_code=204, dependencies=[Depends(verify_fetch_metadata)]
)
async def delete_template(template_id: UUID, session: SessionDep) -> None:
    row = await session.get(NotificationTemplate, str(template_id))
    if row is None:
        raise _template_error(404, ErrorCode.NOTIFICATION_TEMPLATE_NOT_FOUND)
    if row.is_default:
        raise _template_error(409, ErrorCode.NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED)
    _audit_template(session, "delete", row)
    await session.delete(row)
    await session.commit()


@router.get("/deliveries", response_model=PaginatedResponse[DeliveryItem])
async def get_deliveries(
    session: SessionDep,
    params: Annotated[DeliveryListParams, Query()],
) -> PaginatedResponse[DeliveryItem]:
    if params.date_from and params.date_to and params.date_from > params.date_to:
        raise _error(422, "VALIDATION_ERROR", "date_from must not be after date_to")
    items, total = await list_deliveries(
        session,
        page=params.page,
        per_page=params.per_page,
        state=params.state,
        event_type=params.event,
        date_from=params.date_from,
        date_to=params.date_to,
    )
    return PaginatedResponse(
        items=[DeliveryItem.model_validate(item) for item in items],
        total=total,
        page=params.page,
        per_page=params.per_page,
    )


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


# ── Stop-crane settings + queue clear (#818, spec §3.5) ──────────────────────


@router.get("/settings", response_model=NotificationSettingsResponse)
async def get_settings_route(
    session: SessionDep,
    queue: Annotated[NotificationQueue, Depends(notification_queue)],
) -> NotificationSettingsResponse:
    # The pause state AND the queue counter N (the «Очистить очередь (N)»
    # button's unit — XLEN of notification:tasks via the queue seam).
    return NotificationSettingsResponse(
        sending_paused=await get_sending_paused(session),
        queue_length=queue.queue_length(),
    )


@router.patch("/settings", response_model=NotificationSettingsResponse)
async def update_settings_route(
    body: NotificationSettingsWriteBody,
    session: SessionDep,
    queue: Annotated[NotificationQueue, Depends(notification_queue)],
) -> NotificationSettingsResponse:
    # The answer reads the state from the WRITE RESULT (spec §3.5:
    # «состояние после PATCH читается из ответа»); the route owns the
    # commit (the settings accessors never commit).
    paused = await set_sending_paused(session, body.sending_paused)
    await session.commit()
    return NotificationSettingsResponse(sending_paused=paused, queue_length=queue.queue_length())


@router.post("/queue/clear", response_model=QueueClearResult)
async def clear_queue_route(
    session: SessionDep,
    queue: Annotated[NotificationQueue, Depends(notification_queue)],
) -> QueueClearResult:
    # The service commits its own closes (the combined DB+Redis canon)
    # and answers N — the same record unit the GET counter shows.
    try:
        cleared = await clear_queue(session, queue)
    except QueueClearError as exc:
        if exc.code == CLEAR_REQUIRES_PAUSE:
            raise _error(409, exc.code, "сначала поставьте паузу") from exc
        raise
    return QueueClearResult(cleared=cleared)
