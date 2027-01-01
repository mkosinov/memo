"""Pure payroll calculation. Prices and results are integer kopecks."""
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from src.schemas.payroll import PayrollRules, Rate


class PayrollInputError(ValueError):
    def __init__(self, source_id: str, field: str) -> None:
        self.source_id = source_id
        self.field = field
        super().__init__(f"{source_id}: {field}")


def local_day(value: datetime, zone: ZoneInfo) -> date:
    return value.astimezone(zone).date() if value.tzinfo else value.date()


def percentage(base: int, points: int) -> int:
    return (base * points + 5000) // 10000


def calculate(
    rule_id: str, day: date, versions: list[dict[str, Any]],
    visits: list[dict[str, Any]], sales: list[dict[str, Any]], *, now: datetime, timezone: str,
) -> dict[str, Any]:
    """Inputs are mappings supplied by the caller. Activity starts are business wall time."""
    zone = ZoneInfo(timezone)

    def version(on: date, source: str) -> tuple[str, PayrollRules]:
        available = [v for v in versions if v["rule_id"] == rule_id and v["starts_on"] <= on]
        if not available:
            raise PayrollInputError(source, "version")
        v = max(available, key=lambda x: x["starts_on"])
        return v["id"], PayrollRules.model_validate(v["rules"])

    groups: dict[str, list[dict[str, Any]]] = {}
    seen = set()
    for v in visits:
        if v["id"] in seen or v["status"] != "visited":
            continue
        seen.add(v["id"])
        start = v["start"]
        if local_day(start, zone) != day:
            continue
        wall_now = now.astimezone(zone).replace(tzinfo=None) if now.tzinfo else now
        wall_start = start.astimezone(zone).replace(tzinfo=None) if start.tzinfo else start
        if wall_start + timedelta(minutes=v["duration"]) > wall_now:
            continue
        if not v.get("service_id"):
            raise PayrollInputError(v["id"], "service_id")
        if v.get("remote") is None:
            raise PayrollInputError(v["activity_id"], "remote")
        groups.setdefault(v["activity_id"], []).append(v)

    rows: list[dict[str, Any]] = []
    total = 0
    remote = False
    for activity_id, members in groups.items():
        first = members[0]
        vid, rules = version(day, activity_id)
        remote |= first["remote"]
        fixed = None
        for v in members:
            rate = rules.services.get(v["service_id"])
            if rate is None and v.get("tariff_id") in rules.tariffs:
                rate = Rate(kind="percent", value=rules.tariffs[v["tariff_id"]])
            rate = rate or rules.standard
            if rate is None:
                raise PayrollInputError(activity_id, "standard")
            if rate.kind == "fixed":
                if fixed is None:
                    fixed = rate.value
                    rows.append(dict(activity_id=activity_id, source_id=activity_id, version_id=vid,
                                     kind="fixed", rate=rate.value, base_kopecks=None, amount_kopecks=rate.value))
                    total += rate.value
                continue
            if v.get("price") is None:
                raise PayrollInputError(v["id"], "price")
            base = v["price"] * 100
            amount = percentage(base, rate.value)
            rows.append(dict(activity_id=activity_id, source_id=v["id"], version_id=vid,
                             kind="percent", rate=rate.value, base_kopecks=base, amount_kopecks=amount))
            total += amount
    minimum = 0
    if groups:
        vid, rules = version(day, next(iter(groups)))
        grid = rules.remote if remote else rules.ordinary
        eligible = [t for t in grid if t.count <= len(groups)]
        if not eligible:
            raise PayrollInputError(next(iter(groups)), "threshold")
        minimum = max(eligible, key=lambda t: t.count).amount_kopecks
    royalties: list[dict[str, Any]] = []
    seen_sales = set()
    for sale in sales:
        if sale["id"] in seen_sales or not sale.get("author_id") or not sale.get("confirmed_at"):
            continue
        seen_sales.add(sale["id"])
        confirmed = sale["confirmed_at"]
        if confirmed.tzinfo is None:
            confirmed = confirmed.replace(tzinfo=UTC)
        on = local_day(confirmed, zone)
        if on != day:
            continue
        vid, rules = version(on, sale["id"])
        if sale.get("base_kopecks") is None:
            raise PayrollInputError(sale["id"], "base_kopecks")
        royalties.append(dict(source_id=sale["id"], version_id=vid, rate=rules.author_basis_points,
                              base_kopecks=sale["base_kopecks"],
                              amount_kopecks=percentage(sale["base_kopecks"], rules.author_basis_points)))
    supplement = max(0, minimum - total)
    return dict(day=day, visits=rows, workshops_kopecks=total, minimum_kopecks=minimum,
                supplement_kopecks=supplement, royalties=royalties,
                total_kopecks=total + supplement + sum(r["amount_kopecks"] for r in royalties))
