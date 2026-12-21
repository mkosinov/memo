"""Account preview and atomic link scenarios for an existing staff card."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import select, update

from src.domain.phones import validate_phone
from src.events.emitter import mark_changed
from src.models.client import Client
from src.models.enums import UserRole
from src.models.staff import Staff
from src.models.user import User
from src.schemas.staff import (
    StaffAccountAttachRequest,
    StaffAccountCandidate,
    StaffAccountPreview,
    StaffResponse,
)
from src.services.decorators import transactional
from src.services.staff import get_staff_service
from src.services.user import get_user_service, resolve_account_role
from src.services.user_settings import UserSettingsService

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


class StaffAccountError(Exception):
    """Expected usecase failure; ``code`` and ``status`` are API mapped."""

    def __init__(self, code: str, status: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


async def _staff(session: AsyncSession, staff_id: str) -> Staff | None:
    return await session.get(Staff, staff_id)


async def preview_staff_account(
    session: AsyncSession, staff_id: str, phone: str
) -> StaffAccountPreview:
    """Read a minimal account candidate and server-derived role suggestion."""
    phone = validate_phone(phone)
    card = await get_staff_service().get(db_session=session, id=staff_id)
    if card is None:
        raise StaffAccountError("STAFF_NOT_FOUND", 404, "Сотрудник не найден")
    if card.archived:
        raise StaffAccountError("STAFF_ARCHIVED", 422, "Сначала восстановите сотрудника")

    user = await get_user_service().get_by_phone(session, phone)
    candidate = None
    if user is not None:
        holder = await session.execute(select(Staff).where(Staff.user_id == user.id))
        staff_holder = holder.scalar_one_or_none()
        client_result = await session.execute(
            select(Client.name).where(Client.user_id == user.id).limit(1)
        )
        client_name = client_result.scalar_one_or_none()
        candidate = StaffAccountCandidate(
            id=user.id,
            phone=user.phone,
            role=UserRole(user.role) if user.role is not None else None,
            is_active=user.is_active,
            password_is_set=user.password_hash is not None,
            staff_id=staff_holder.id if staff_holder is not None else None,
            staff_name=(
                f"{staff_holder.first_name} {staff_holder.last_name}"
                if staff_holder is not None
                else None
            ),
            client_name=client_name,
        )
    suggested = resolve_account_role(
        candidate.role if candidate is not None else None,
        card.position_ids,
        has_master_section=card.master is not None,
    )
    return StaffAccountPreview(suggested_role=suggested, candidate=candidate)


@transactional
async def attach_staff_account(
    db_session: AsyncSession, staff_id: str, data: StaffAccountAttachRequest
) -> StaffResponse:
    """Create/reuse one User and conditionally link it to an existing Staff."""
    phone = validate_phone(data.phone)
    staff = await _staff(db_session, staff_id)
    if staff is None:
        raise StaffAccountError("STAFF_NOT_FOUND", 404, "Сотрудник не найден")
    if not staff.is_active:
        raise StaffAccountError("STAFF_ARCHIVED", 422, "Сначала восстановите сотрудника")

    user_service = get_user_service()
    user = await user_service.get_by_phone(db_session, phone)
    if user is not None and not user.is_active:
        raise StaffAccountError("ACCOUNT_DEACTIVATED", 422, "Учётка деактивирована")

    if staff.user_id is not None:
        linked = await user_service.get_by_id(db_session, staff.user_id)
        if linked is None or linked.phone != phone:
            raise StaffAccountError(
                "STAFF_ACCOUNT_CONFLICT", 409, "\u0423 сотрудника уже подключена другая учётная запись"
            )
        if data.expected_user_id not in (None, linked.id):
            raise StaffAccountError(
                "STAFF_ACCOUNT_CONFLICT", 409, "\u0423 сотрудника уже подключена другая учётная запись"
            )
        if linked.role == data.role.value:
            result = await get_staff_service().get(db_session=db_session, id=staff_id)
            assert result is not None
            return result
        raise StaffAccountError(
            "STAFF_ACCOUNT_STALE", 409, "Данные изменились. Проверьте телефон ещё раз"
        )

    actual_id = user.id if user is not None else None
    actual_role = user.role if user is not None else None
    if actual_id != data.expected_user_id or actual_role != (
        data.expected_role.value if data.expected_role is not None else None
    ):
        raise StaffAccountError(
            "STAFF_ACCOUNT_STALE", 409, "Данные изменились. Проверьте телефон ещё раз"
        )

    if user is not None:
        holder_result = await db_session.execute(
            select(Staff.id).where(Staff.user_id == user.id)
        )
        holder_id = holder_result.scalar_one_or_none()
        if holder_id is not None and holder_id != staff_id:
            raise StaffAccountError(
                "STAFF_ACCOUNT_CONFLICT", 409, "Учётная запись подключена к другому сотруднику"
            )
        if user.role is None:
            changed_user = await db_session.execute(
                update(User)
                .where(User.id == user.id, User.role.is_(None))
                .values(role=data.role.value)
            )
            if int(cast("Any", changed_user).rowcount) != 1:
                raise StaffAccountError(
                    "STAFF_ACCOUNT_STALE", 409, "Данные изменились. Проверьте телефон ещё раз"
                )
            mark_changed("users")
            from src.events.audit import mark_audit

            mark_audit(
                entity="users",
                action="update",
                entity_id=user.id,
                changes={"role": [None, data.role.value]},
            )
        else:
            # Keep the reviewed role pinned through the write transaction.
            # A concurrent role update makes this conditional write lose and
            # returns STALE instead of attaching under unreviewed privileges.
            assert data.expected_role is not None
            unchanged_role = await db_session.execute(
                update(User)
                .where(User.id == user.id, User.role == data.expected_role.value)
                .values(role=data.role.value)
            )
            if int(cast("Any", unchanged_role).rowcount) != 1:
                raise StaffAccountError(
                    "STAFF_ACCOUNT_STALE", 409, "Данные изменились. Проверьте телефон ещё раз"
                )
    else:
        user = User(phone=phone, password_hash=None, role=data.role.value)
        db_session.add(user)
        await db_session.flush()
        mark_changed("users")
        from src.events.audit import mark_audit

        mark_audit(
            entity="users",
            action="create",
            entity_id=user.id,
            changes={"phone": [None, user.phone], "role": [None, data.role.value]},
        )

    link = await db_session.execute(
        update(Staff)
        .where(Staff.id == staff_id, Staff.user_id.is_(None))
        .values(user_id=user.id)
    )
    if int(cast("Any", link).rowcount) != 1:
        raise StaffAccountError(
            "STAFF_ACCOUNT_CONFLICT", 409, "\u0423 сотрудника уже подключена другая учётная запись"
        )
    await UserSettingsService.insert_defaults(db_session, user.id)
    await db_session.flush()
    staff.user_id = user.id
    mark_changed("staff")
    from src.events.audit import diff_pairs, mark_audit

    mark_audit(
        entity="staff",
        action="update",
        entity_id=staff.id,
        changes=diff_pairs(("user_id",), {"user_id": None}, staff),
    )
    response = await get_staff_service().get(db_session=db_session, id=staff_id)
    assert response is not None
    return response
