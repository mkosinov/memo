"""Administrative payroll rule versions."""
from typing import Any, cast

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Executable

from src.auth.permissions import AuthedUser, require_admin, verify_fetch_metadata
from src.db import SessionDep
from src.models.payroll import PayrollRule, PayrollVersion
from src.schemas.payroll import DraftInput, PayrollRules, RevisionInput
from src.util.utc import utc_now

router = APIRouter(tags=["payroll"], dependencies=[Depends(require_admin)])
write = [Depends(verify_fetch_metadata)]


def conflict() -> HTTPException:
    return HTTPException(409, detail="Версия изменилась или дата публикации занята")


def view(v: PayrollVersion) -> dict[str, Any]:
    return {"id": v.id, "rule_id": v.rule_id, "state": v.state, "revision": v.revision,
            "starts_on": v.starts_on, "rules": v.rules, "published_at": v.published_at,
            "published_by": v.published_by}


async def draft(session: AsyncSession, rule_id: str) -> PayrollVersion | None:
    return cast("PayrollVersion | None", await session.scalar(select(PayrollVersion).where(
        PayrollVersion.rule_id == rule_id, PayrollVersion.state == "draft")))


async def execute_write(session: AsyncSession, statement: Executable) -> CursorResult[Any]:
    try:
        return cast("CursorResult[Any]", await session.execute(statement))
    except OperationalError as exc:
        if "locked" in str(exc.orig).lower() or "busy" in str(exc.orig).lower():
            raise conflict() from exc
        raise


async def change(session: AsyncSession, rule_id: str, revision: int | None, values: dict[str, Any]) -> None:
    if revision is None:
        raise HTTPException(422, detail="Требуется revision")
    result = await execute_write(session, update(PayrollVersion).where(
        PayrollVersion.rule_id == rule_id, PayrollVersion.state == "draft",
        PayrollVersion.revision == revision,
    ).values(**values, revision=revision + 1).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        raise conflict()


@router.get("")
async def list_rules(session: SessionDep) -> list[dict[str, Any]]:
    rules = (await session.scalars(select(PayrollRule).order_by(PayrollRule.name, PayrollRule.id))).all()
    versions = (await session.scalars(select(PayrollVersion).order_by(PayrollVersion.starts_on.desc()))).all()
    return [{"id": r.id, "name": r.name,
             "draft": next((view(v) for v in versions if v.rule_id == r.id and v.state == "draft"), None),
             "published": next((view(v) for v in versions if v.rule_id == r.id and v.state == "published"), None)}
            for r in rules]


@router.get("/{rule_id}/versions")
async def history(rule_id: str, session: SessionDep) -> list[dict[str, Any]]:
    return [view(v) for v in (await session.scalars(select(PayrollVersion).where(
        PayrollVersion.rule_id == rule_id).order_by(PayrollVersion.starts_on.desc()))).all()]


@router.post("", dependencies=write, status_code=201)
async def create(data: DraftInput, session: SessionDep) -> dict[str, Any]:
    rule = PayrollRule(name=data.rules.name.strip() or "Черновик")
    session.add(rule)
    await session.flush()
    v = PayrollVersion(rule_id=rule.id, state="draft", revision=1, rules=data.rules.model_dump(mode="json"))
    session.add(v)
    await session.flush()
    return view(v)


@router.post("/{rule_id}/draft", dependencies=write)
async def open_draft(rule_id: str, session: SessionDep) -> dict[str, Any]:
    if not await session.get(PayrollRule, rule_id):
        raise HTTPException(404)
    existing = await draft(session, rule_id)
    if existing:
        return view(existing)
    last = await session.scalar(select(PayrollVersion).where(
        PayrollVersion.rule_id == rule_id, PayrollVersion.state == "published"
    ).order_by(PayrollVersion.starts_on.desc()))
    v = PayrollVersion(rule_id=rule_id, state="draft", revision=1,
                       rules=last.rules if last else PayrollRules().model_dump(mode="json"))
    session.add(v)
    try:
        await session.flush()
    except (IntegrityError, OperationalError) as exc:
        if isinstance(exc, OperationalError) and not any(
            word in str(exc.orig).lower() for word in ("locked", "busy")
        ):
            raise
        raise conflict() from exc
    return view(v)


@router.put("/{rule_id}/draft", dependencies=write)
async def save(rule_id: str, data: DraftInput, session: SessionDep) -> dict[str, Any]:
    await change(session, rule_id, data.revision, {"rules": data.rules.model_dump(mode="json")})
    v = await draft(session, rule_id)
    if v is None:
        raise conflict()
    return view(v)


@router.delete("/{rule_id}/draft", dependencies=write)
async def remove(rule_id: str, data: RevisionInput, session: SessionDep) -> dict[str, bool]:
    result = await execute_write(session, delete(PayrollVersion).where(
        PayrollVersion.rule_id == rule_id, PayrollVersion.state == "draft",
        PayrollVersion.revision == data.revision))
    if result.rowcount != 1:
        raise conflict()
    return {"ok": True}


@router.post("/{rule_id}/publish", dependencies=write)
async def publish(rule_id: str, data: RevisionInput, session: SessionDep,
                  actor: AuthedUser = Depends(require_admin)) -> dict[str, bool]:
    v = await draft(session, rule_id)
    if not v or v.revision != data.revision:
        raise conflict()
    rules = PayrollRules.model_validate(v.rules)
    errors = []
    for field in ("name", "starts_on", "standard", "ordinary", "remote"):
        if not getattr(rules, field):
            errors.append({"field": field, "message": "Обязательное поле"})
    for field in ("ordinary", "remote"):
        counts = [x.count for x in getattr(rules, field)]
        if counts and (counts[0] != 1 or counts != sorted(set(counts))):
            errors.append({"field": field, "message": "Пороги должны возрастать от 1"})
    if errors:
        raise HTTPException(422, detail=errors)
    try:
        await change(session, rule_id, data.revision, {
            "state": "published", "starts_on": rules.starts_on,
            "published_at": utc_now(), "published_by": actor.id,
        })
        await session.execute(update(PayrollRule).where(PayrollRule.id == rule_id).values(name=rules.name))
    except IntegrityError as exc:
        raise conflict() from exc
    return {"ok": True}
