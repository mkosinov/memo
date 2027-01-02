"""Calculation contract for payroll rule versions."""
from datetime import date, datetime

import pytest

from src.domain.payroll import PayrollInputError, calculate

DAY = date(2027, 1, 1)
NOW = datetime(2027, 1, 2, 12)
RULES = {
    "name": "Основное", "starts_on": "2027-01-01",
    "standard": {"kind": "percent", "value": 2000},
    "services": {}, "tariffs": {},
    "ordinary": [{"count": 1, "amount_kopecks": 30000}, {"count": 2, "amount_kopecks": 50000}],
    "remote": [{"count": 1, "amount_kopecks": 40000}, {"count": 2, "amount_kopecks": 70000}],
    "author_basis_points": 1000,
}


def visit(id="v1", activity="a1", **changes):
    return {"id": id, "activity_id": activity, "service_id": "s1", "tariff_id": "t1",
            "price": 2000, "status": "visited", "start": datetime(2027, 1, 1, 10),
            "duration": 60, "remote": False, **changes}


def run(visits, sales=(), rules=RULES):
    return calculate("r", DAY, [{"id": "p", "rule_id": "r", "starts_on": DAY, "rules": rules}],
                     visits, sales, now=NOW, timezone="Europe/Moscow")


def test_base_and_individual_rounding():
    assert run([visit()])["visits"][0]["amount_kopecks"] == 40000
    assert run([visit(price=1500)])["visits"][0]["amount_kopecks"] == 30000
    rules = {**RULES, "standard": {"kind": "percent", "value": 50}}
    assert run([visit(price=1), visit("v2", price=1)], rules=rules)["workshops_kopecks"] == 2


def test_threshold_remote_dedup_and_royalty():
    result = run([visit(price=0), visit(price=0), visit("v2", "a2", remote=True, price=0),
                  visit("v3", status="waiting")],
                 [{"id": "sale", "author_id": "staff", "base_kopecks": 10000,
                   "confirmed_at": datetime(2026, 12, 31, 22)}])
    assert result["supplement_kopecks"] == 70000
    assert result["royalties"][0]["amount_kopecks"] == 1000
    assert result["total_kopecks"] == 71000


def test_service_priority_and_fixed_once():
    rules = {**RULES, "services": {"s1": {"kind": "fixed", "value": 12000}}, "tariffs": {"t1": 9000}}
    result = run([visit(), visit("v2")], rules=rules)
    assert result["workshops_kopecks"] == 12000
    assert len(result["visits"]) == 1
    assert result["supplement_kopecks"] == 18000


def test_missing_source_and_unfinished():
    with pytest.raises(PayrollInputError, match="v1: price"):
        run([visit(price=None)])
    assert run([visit(start=datetime(2027, 1, 1, 23), duration=10000)])["visits"] == []

def test_manual_tariff_uses_default_rate_and_ignores_client_price():
    rules = {**RULES, "tariffs": {"t1": 3000}}
    standard = run([visit(price=4500, tariff_id=None, custom_price=1000)], rules=rules)
    tariff = run([visit(price=4500, custom_price=1000)], rules=rules)
    assert standard["visits"][0]["amount_kopecks"] == 90000
    assert tariff["visits"][0]["amount_kopecks"] == 135000
