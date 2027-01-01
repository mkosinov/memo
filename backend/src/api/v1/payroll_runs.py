# ruff: noqa: RUF001
"""Period payroll register and employee timesheets."""

from datetime import date
from sqlite3 import SQLITE_BUSY, SQLITE_LOCKED
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from src.auth.permissions import AuthedUser, require_admin, require_session, verify_fetch_metadata
from src.db import SessionDep
from src.domain.payroll import PayrollInputError
from src.models.enums import UserRole
from src.models.payroll import PayrollClaim, PayrollRun
from src.models.staff import Staff
from src.schemas.payroll import RevisionInput
from src.services.payroll_runs import build_snapshot
from src.util.business_time import business_now
from src.util.utc import utc_now

router = APIRouter(tags=["payroll"])
WRITE = [Depends(require_admin), Depends(verify_fetch_metadata)]
Reader = Annotated[AuthedUser, Depends(require_session)]
Admin = Annotated[AuthedUser, Depends(require_admin)]


class Period(BaseModel):
    starts_on: date
    ends_on: date


async def writer_lock(session: SessionDep) -> None:
    try:
        # Acquire the SQLite write lock before reading overlaps, revisions or inputs.
        await session.execute(text("BEGIN IMMEDIATE"))
    except OperationalError as error:
        if getattr(error.orig, "sqlite_errorcode", 0) & 0xFF not in (SQLITE_BUSY, SQLITE_LOCKED):
            raise
        raise HTTPException(409, "Идёт другое изменение. Повторите операцию.") from error


async def scope(session: SessionDep, reader: AuthedUser) -> str | None:
    if reader.role == UserRole.ADMIN.value:
        return None
    staff_id = await session.scalar(select(Staff.id).where(Staff.user_id == reader.id))
    if staff_id is None:
        raise HTTPException(403, "Учётная запись не связана с сотрудником")
    return staff_id


def visible_staff(run: PayrollRun, staff_id: str | None) -> list[dict[str, Any]]:
    return [entry for entry in run.snapshot["staff"] if staff_id is None or entry["staff_id"] == staff_id]


def view(run: PayrollRun, staff: list[dict[str, Any]], *, detail: bool = False, admin: bool = False) -> dict[str, Any]:
    result: dict[str, Any] = {
        "id": run.id, "starts_on": run.starts_on, "ends_on": run.ends_on,
        "revision": run.revision, "approved_at": run.approved_at,
        "total_kopecks": sum(entry["total_kopecks"] for entry in staff),
    }
    if detail:
        result["staff"] = staff
        if admin:
            result["warnings"] = run.snapshot["warnings"]
            result["pending_workshops"] = run.snapshot["pending_workshops"]
    return result


@router.get("")
async def list_runs(
    session: SessionDep, reader: Reader, response: Response, before: Annotated[date | None, Query()] = None,
) -> list[dict[str, Any]]:
    staff_id = await scope(session, reader)
    response.headers["Cache-Control"] = "no-store"
    query = select(PayrollRun).order_by(PayrollRun.starts_on.desc())
    if before is not None:
        query = query.where(PayrollRun.starts_on < before)
    if staff_id is not None:
        query = query.where(PayrollRun.approved_at.is_not(None))
    results = []
    stream = await session.stream_scalars(query.execution_options(yield_per=20))
    try:
        async for run in stream:
            staff = visible_staff(run, staff_id)
            if staff_id is None or staff:
                results.append(view(run, staff))
            if len(results) == 20:
                break
    finally:
        await stream.close()
    return results


@router.get("/{run_id}")
async def get_run(run_id: UUID, session: SessionDep, reader: Reader, response: Response) -> dict[str, Any]:
    staff_id = await scope(session, reader)
    run = await session.get(PayrollRun, str(run_id))
    if run is None or (staff_id is not None and run.approved_at is None):
        raise HTTPException(404, "Расчёт не найден")
    staff = visible_staff(run, staff_id)
    if staff_id is not None and not staff:
        raise HTTPException(404, "Расчёт не найден")
    response.headers["Cache-Control"] = "no-store"
    return view(run, staff, detail=True, admin=staff_id is None)


async def snapshot(session: SessionDep, start: date, end: date) -> dict[str, Any]:
    try:
        result = await build_snapshot(session, start, end)
    except PayrollInputError as error:
        raise HTTPException(422, f"Не удалось рассчитать начисление ({error.source_id}, {error.field})") from error
    # Chunk the lookup independently of the size of the selected period.
    keys = result["claims"]
    for offset in range(0, len(keys), 500):
        claimed = await session.scalar(
            select(PayrollClaim.source_key).where(PayrollClaim.source_key.in_(keys[offset:offset + 500])).limit(1)
        )
        if claimed:
            raise HTTPException(409, f"Начисление уже включено в утверждённый расчёт ({claimed})")
    return result


@router.post("", dependencies=WRITE, status_code=201)
async def create_run(data: Period, session: SessionDep) -> dict[str, Any]:
    if not date.min < data.starts_on <= data.ends_on <= business_now().date():
        raise HTTPException(422, "Выберите корректный период без будущих дат")
    await writer_lock(session)
    overlap = await session.scalar(
        select(PayrollRun.id).where(PayrollRun.starts_on <= data.ends_on, PayrollRun.ends_on >= data.starts_on).limit(1)
    )
    if overlap:
        raise HTTPException(409, "Период пересекается с существующим расчётом")
    run = PayrollRun(
        **data.model_dump(), revision=1, snapshot=await snapshot(session, data.starts_on, data.ends_on),
    )
    session.add(run)
    await session.flush()
    return view(run, visible_staff(run, None), detail=True, admin=True)


async def draft(session: SessionDep, run_id: UUID, revision: int) -> PayrollRun:
    await writer_lock(session)
    run = await session.get(PayrollRun, str(run_id))
    if run is None:
        raise HTTPException(404, "Расчёт не найден")
    if run.approved_at is not None:
        raise HTTPException(409, "Расчёт уже утверждён")
    if run.revision != revision:
        raise HTTPException(409, "Расчёт изменился. Откройте его заново.")
    return run


@router.post("/{run_id}/recalculate", dependencies=WRITE)
async def recalculate(run_id: UUID, data: RevisionInput, session: SessionDep) -> dict[str, Any]:
    run = await draft(session, run_id, data.revision)
    run.snapshot = await snapshot(session, run.starts_on, run.ends_on)
    run.revision += 1
    await session.flush()
    return view(run, visible_staff(run, None), detail=True, admin=True)


@router.post("/{run_id}/approve", dependencies=WRITE)
async def approve(run_id: UUID, data: RevisionInput, session: SessionDep, admin: Admin) -> dict[str, Any]:
    run = await draft(session, run_id, data.revision)
    if run.ends_on >= business_now().date():
        raise HTTPException(409, "Утверждение доступно после окончания периода")
    current = await snapshot(session, run.starts_on, run.ends_on)
    if current["pending_workshops"]:
        raise HTTPException(409, "Дождитесь окончания мастер-классов за этот период")
    if current != run.snapshot:
        raise HTTPException(409, "Исходные данные изменились. Пересчитайте черновик.")
    run.approved_by = admin.id
    run.approved_at = utc_now()
    run.revision += 1
    session.add_all(PayrollClaim(run_id=run.id, source_key=key) for key in current["claims"])
    await session.flush()
    return view(run, visible_staff(run, None), detail=True, admin=True)


@router.delete("/{run_id}", dependencies=WRITE, status_code=204)
async def delete_run(run_id: UUID, session: SessionDep, revision: Annotated[int, Query(ge=1)]) -> Response:
    run = await draft(session, run_id, revision)
    await session.delete(run)
    await session.flush()
    return Response(status_code=204)
