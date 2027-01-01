"""Build the period snapshot from the current schedule and confirmed sales."""

from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.config import settings
from src.domain.payroll import calculate, local_day
from src.models.activity import Activity
from src.models.payroll import PayrollAssignment, PayrollVersion
from src.models.record import Record
from src.models.service import Service
from src.models.shop import ShopPainting
from src.models.staff import Staff
from src.models.visit import Visit
from src.models.visitor import Visitor


async def build_snapshot(session: AsyncSession, start: date, end: date) -> dict[str, Any]:
    now = datetime.now(UTC)
    zone = ZoneInfo(settings.BUSINESS_TIMEZONE)
    visits: dict[tuple[str, date], list[dict[str, Any]]] = defaultdict(list)
    sales: dict[tuple[str, date], list[dict[str, Any]]] = defaultdict(list)
    rows = await session.execute(
        select(Activity, Visit, Service.title, Visitor.name)
        .join(Record, Record.activity_id == Activity.id)
        .join(Visit, Visit.record_id == Record.id)
        .join(Service, Service.id == Activity.service_id)
        .outerjoin(Visitor, Visitor.id == Visit.visitor_id)
        .where(
            Visit.status == "visited",
            Activity.start.between(datetime.combine(start, time.min), datetime.combine(end, time.max)),
        )
        .order_by(Activity.start, Activity.id, Visit.id)
    )
    pending = set()
    wall_now = now.astimezone(zone).replace(tzinfo=None)
    for activity, visit, title, visitor in rows:
        if activity.start + timedelta(minutes=activity.duration) > wall_now:
            pending.add(activity.id)
            continue
        day = activity.start.date()
        visits[activity.master_id, day].append({
            "id": visit.id, "status": visit.status, "activity_id": activity.id,
            "service_id": activity.service_id, "location_id": activity.location_id,
            "start": activity.start, "duration": activity.duration, "tariff_id": visit.tariff_id,
            "price": visit.price, "title": title, "visitor": visitor,
        })

    def utc_boundary(day: date, boundary: time) -> datetime:
        return datetime.combine(day, boundary, zone).astimezone(UTC).replace(tzinfo=None)

    paintings = await session.scalars(
        select(ShopPainting)
        .where(ShopPainting.sale_confirmed_at.between(utc_boundary(start, time.min), utc_boundary(end, time.max)))
        .order_by(ShopPainting.sale_confirmed_at, ShopPainting.offer_id)
    )
    for painting in paintings:
        confirmed = painting.sale_confirmed_at
        author = painting.sale_author_id
        if confirmed is not None and author is not None:
            sales[author, local_day(confirmed.replace(tzinfo=UTC), zone)].append({
                "id": painting.offer_id, "author_id": author, "title": painting.title,
                "confirmed_at": confirmed, "base_kopecks": painting.sale_base_kopecks,
            })

    keys = sorted(visits.keys() | sales.keys())
    staff_ids = {staff_id for staff_id, _ in keys}
    assignments: dict[str, list[PayrollAssignment]] = defaultdict(list)
    for item in await session.scalars(
        select(PayrollAssignment)
        .where(PayrollAssignment.staff_id.in_(staff_ids), PayrollAssignment.starts_on <= end)
        .order_by(PayrollAssignment.starts_on.desc())
    ):
        assignments[item.staff_id].append(item)
    rule_ids = {item.rule_id for items in assignments.values() for item in items}
    versions = [
        {"id": row.id, "rule_id": row.rule_id, "starts_on": row.starts_on, "rules": row.rules}
        for row in await session.scalars(
            select(PayrollVersion).where(
                PayrollVersion.rule_id.in_(rule_ids), PayrollVersion.state == "published",
                PayrollVersion.starts_on <= end,
            )
        )
    ]
    names = {
        row.id: f"{row.first_name} {row.last_name}"
        for row in await session.scalars(select(Staff).where(Staff.id.in_(staff_ids)))
    }
    staff: dict[str, dict[str, Any]] = {}
    warnings: list[dict[str, str]] = []
    claims = set()
    for staff_id, day in keys:
        members = visits[staff_id, day]
        sale_rows = sales[staff_id, day]
        assignment = next((item for item in assignments[staff_id] if item.starts_on <= day), None)
        name = names.get(staff_id, staff_id)
        if assignment is None:
            warnings.append({"staff_name": name, "day": day.isoformat()})
            continue
        for member in members:
            member["remote"] = member["location_id"] in assignment.remote_location_ids
        result = calculate(
            assignment.rule_id, day, versions, members, sale_rows,
            now=now, timezone=settings.BUSINESS_TIMEZONE,
        )
        workshops: dict[str, dict[str, Any]] = {}
        member_by_id = {member["id"]: member for member in members}
        activity_by_id = {member["activity_id"]: member for member in members}
        individual_visits = set()
        for row in result.pop("visits"):
            activity_id = row["activity_id"]
            activity = activity_by_id[activity_id]
            workshop = workshops.setdefault(activity_id, {
                "id": activity_id, "title": activity["title"], "start": activity["start"].isoformat(),
                "remote": activity["remote"], "total_kopecks": 0, "rows": [],
            })
            visit = member_by_id.get(row["source_id"])
            if visit is not None:
                individual_visits.add(visit["id"])
            row["visitor"] = visit["visitor"] if visit else None
            workshop["rows"].append(row)
            workshop["total_kopecks"] += row["amount_kopecks"]
        if not workshops and not result["royalties"]:
            continue
        for member in members:
            if member["activity_id"] in workshops:
                claims.add(f"activity:{member['activity_id']}")
                claims.add(f"visit:{member['id']}")
                workshop = workshops[member["activity_id"]]
                if member["id"] not in individual_visits:
                    workshop["rows"].append({
                        "source_id": member["id"], "visitor": member["visitor"],
                        "kind": "included", "amount_kopecks": 0,
                    })
        titles = {sale["id"]: sale["title"] for sale in sale_rows}
        for royalty in result["royalties"]:
            source_id = royalty["source_id"]
            royalty["title"] = titles[source_id]
            claims.add(f"painting:{source_id}")
        result["day"] = day.isoformat()
        result["workshops"] = sorted(workshops.values(), key=lambda workshop: (workshop["start"], workshop["id"]))
        entry = staff.setdefault(staff_id, {"staff_id": staff_id, "name": name, "days": [], "total_kopecks": 0})
        entry["days"].append(result)
        entry["total_kopecks"] += result["total_kopecks"]
    return {
        "staff": sorted(staff.values(), key=lambda item: (item["name"], item["staff_id"])),
        "warnings": warnings,
        "claims": sorted(claims),
        "pending_workshops": len(pending),
    }
