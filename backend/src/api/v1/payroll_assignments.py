"""Administrative staff payroll assignments."""

from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError, OperationalError

from src.auth.permissions import require_admin, verify_fetch_metadata
from src.db import SessionDep
from src.models.location import Location
from src.models.payroll import PayrollAssignment, PayrollRule, PayrollVersion
from src.models.staff import Staff
from src.schemas.payroll import PayrollAssignmentInput

router = APIRouter(tags=["payroll"], dependencies=[Depends(require_admin)])


def assignment_view(assignment: PayrollAssignment) -> PayrollAssignmentInput:
    return PayrollAssignmentInput(
        starts_on=assignment.starts_on,
        rule_id=assignment.rule_id,
        remote_location_ids=assignment.remote_location_ids,
    )


@router.get("/{staff_id}")
async def history(staff_id: str, session: SessionDep) -> dict[str, Any]:
    if not await session.get(Staff, staff_id):
        raise HTTPException(404, detail="Сотрудник не найден")
    assignments = await session.scalars(
        select(PayrollAssignment)
        .where(PayrollAssignment.staff_id == staff_id)
        .order_by(PayrollAssignment.starts_on.desc())
    )
    rules = await session.execute(
        select(PayrollRule.id, PayrollRule.name, func.min(PayrollVersion.starts_on))
        .join(PayrollVersion, PayrollVersion.rule_id == PayrollRule.id)
        .where(PayrollVersion.state == "published")
        .group_by(PayrollRule.id, PayrollRule.name)
        .order_by(PayrollRule.name, PayrollRule.id)
    )
    locations = await session.scalars(select(Location).order_by(Location.title, Location.id))
    return {
        "assignments": [assignment_view(item) for item in assignments],
        "rules": [{"id": key, "name": name, "starts_on": begins} for key, name, begins in rules],
        "locations": [{"id": loc.id, "title": loc.title, "is_active": loc.is_active} for loc in locations],
    }


@router.get("/{staff_id}/effective")
async def effective_assignment(staff_id: str, on: date, session: SessionDep) -> PayrollAssignmentInput | None:
    if not await session.get(Staff, staff_id):
        raise HTTPException(404, detail="Сотрудник не найден")
    assignment = await session.scalar(
        select(PayrollAssignment)
        .where(PayrollAssignment.staff_id == staff_id, PayrollAssignment.starts_on <= on)
        .order_by(PayrollAssignment.starts_on.desc())
        .limit(1)
    )
    return assignment_view(assignment) if assignment else None


@router.post("/{staff_id}", dependencies=[Depends(verify_fetch_metadata)], status_code=201)
async def assign(staff_id: str, data: PayrollAssignmentInput, session: SessionDep) -> PayrollAssignmentInput:
    if not await session.get(Staff, staff_id):
        raise HTTPException(404, detail="Сотрудник не найден")

    published = await session.scalar(
        select(PayrollVersion.id)
        .where(
            PayrollVersion.rule_id == data.rule_id,
            PayrollVersion.state == "published",
            PayrollVersion.starts_on <= data.starts_on,
        )
        .limit(1)
    )
    if not published:
        raise HTTPException(422, detail="Опубликованная версия правила недоступна на дату назначения")

    remote_ids = sorted(set(data.remote_location_ids))
    if remote_ids:
        known = await session.scalars(select(Location.id).where(Location.id.in_(remote_ids)))
        if set(known) != set(remote_ids):
            raise HTTPException(422, detail="Выбрана неизвестная локация")

    assignment = PayrollAssignment(
        staff_id=staff_id, starts_on=data.starts_on, rule_id=data.rule_id, remote_location_ids=remote_ids,
    )
    session.add(assignment)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise HTTPException(409, detail="Назначение на эту дату уже существует или данные изменились") from exc
    except OperationalError as exc:
        if not any(word in str(exc.orig).lower() for word in ("locked", "busy")):
            raise
        raise HTTPException(409, detail="Данные изменились. Обновите карточку и повторите") from exc
    return assignment_view(assignment)
