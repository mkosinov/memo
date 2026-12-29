"""Anonymous shop API, migration, and checkout transaction tests."""

import asyncio
import json
import sqlite3
from copy import deepcopy
from hashlib import sha256
from uuid import uuid1, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from alembic import command
from src.db import db_manager
from src.main import create_app
from src.models import (
    CashboxOperation,
    Certificate,
    CertificateOperation,
    CertificateSettings,
    Payment,
    ShopOffer,
    ShopOrder,
    ShopOrderItem,
)
from tests.test_migration_cashboxes import _cfg

pytestmark = pytest.mark.pure_unit
OFFERS = "/api/v1/public/shop/offers"
ORDERS = "/api/v1/public/shop/orders"


@pytest.fixture
async def shop(tmp_path):
    path = tmp_path / "shop.db"
    config = _cfg(path)
    command.upgrade(config, "2a646eaa293e")
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO certificates VALUES "
            "('old', 'aBC234', NULL, 'manual-old', 500, 500, '', "
            "'2026-01-01 00:00:00.000000', '2027-01-01 00:00:00.000000')"
        )
    command.upgrade(config, "head")
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def session_provider():
        async with sessions() as session:
            yield session

    app = create_app()
    app.dependency_overrides[db_manager.get_db_session] = session_provider
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
            yield api, sessions
    finally:
        await engine.dispose()


async def _seed(sessions, validity_days=30):
    async with sessions.begin() as session:
        offer = ShopOffer(kind="certificate", price_rub=2400, nominal_rub=2500, published=True)
        session.add_all([offer, CertificateSettings(validity_days=validity_days)])
    return offer


def _cart(offer, validity_days=30):
    return {
        "request_id": str(uuid4()),
        "items": [
            {
                "offer_id": offer.id,
                "kind": "certificate",
                "expected_price_rub": 2400,
                "details": {
                    "expected_nominal_rub": 2500,
                    "expected_validity_days": validity_days,
                    "inscription": inscription,
                },
            }
            for inscription in ("  С днём рождения!\n🎨", "<Подарок>")
        ],
    }


async def test_catalog_publication_and_order(shop):
    api, sessions = shop
    assert (await api.get(OFFERS)).json() == []
    offer = await _seed(sessions, None)
    async with sessions.begin() as session:
        cheaper = ShopOffer(kind="certificate", nominal_rub=1000, price_rub=800, published=True)
        same_nominal = ShopOffer(
            kind="certificate", nominal_rub=2500, price_rub=3000, published=True
        )
        hidden = ShopOffer(kind="certificate", nominal_rub=50, price_rub=50, published=False)
        session.add_all([cheaper, same_nominal, hidden])
    response = await api.get(OFFERS)
    assert response.headers["cache-control"] == "no-store"
    assert [row["id"] for row in response.json()] == [
        cheaper.id,
        *sorted([offer.id, same_nominal.id]),
    ]
    assert all(row["details"]["validity_days"] is None for row in response.json())
    for published in (False, True):
        async with sessions.begin() as session:
            stored = await session.get(ShopOffer, offer.id)
            stored.published = published
        assert (offer.id in [row["id"] for row in (await api.get(OFFERS)).json()]) is published


async def test_checkout_snapshot_and_idempotency(shop):
    api, sessions = shop
    offer = await _seed(sessions)
    payload = _cart(offer)
    payload["items"][1]["details"].pop("inscription")
    response = await api.post(ORDERS, json=payload)
    assert response.status_code == 201, response.text
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["total_rub"] == 4800
    assert result["currency"] == "RUB"
    assert result["status"] == "pending_payment"
    assert [row["details"]["inscription"] for row in result["items"]] == [
        "  С днём рождения!\n🎨",
        "",
    ]
    assert len({row["id"] for row in result["items"]}) == 2

    async with sessions.begin() as session:
        current = await session.get(ShopOffer, offer.id)
        current.price_rub = 2500
        current.nominal_rub = 3000
        current.published = False
        validity = await session.get(CertificateSettings, 1)
        validity.validity_days = 99
    payload["items"][1]["details"]["inscription"] = ""
    replay = await api.post(ORDERS, json=payload)
    assert replay.status_code == 200 and replay.json() == result
    payload["items"].reverse()
    conflict = await api.post(ORDERS, json=payload)
    assert conflict.status_code == 409 and conflict.json()["detail"]["code"] == "request_conflict"

    async with sessions() as session:
        order = await session.get(ShopOrder, result["id"])
        positions = list(
            await session.scalars(select(ShopOrderItem).order_by(ShopOrderItem.position))
        )
        assert [row.id for row in positions] == [row["id"] for row in result["items"]]
        assert order.total_rub == sum(row.price_rub for row in positions)
        assert [row.details for row in positions] == [row["details"] for row in result["items"]]
        assert order.request_digest == sha256(payload["request_id"].encode()).hexdigest()
        certificate = await session.get(Certificate, "old")
        assert certificate is not None
        assert (certificate.nominal, certificate.balance) == (5, 5)
        for model, count in (
            (Payment, 0),
            (CashboxOperation, 0),
            (Certificate, 1),
            (CertificateOperation, 0),
            (ShopOrder, 1),
        ):
            assert await session.scalar(select(func.count()).select_from(model)) == count
        with pytest.raises(DBAPIError, match="immutable"):
            await session.execute(text("UPDATE shop_order_items SET price_rub = 1"))


@pytest.mark.parametrize(
    ("field", "value", "code", "index"),
    [
        ("kind", "painting", "offer_changed", 1),
        ("expected_price_rub", 1, "offer_changed", 1),
        ("expected_nominal_rub", 1, "offer_changed", 1),
        ("expected_validity_days", 1, "offer_changed", 1),
        ("offer_id", "23d4985e-4128-4ec5-9341-9e83b921c921", "offer_unavailable", 1),
        ("settings", None, "certificate_validity_not_configured", 0),
    ],
)
async def test_conflicts_leave_no_order(shop, field, value, code, index):
    api, sessions = shop
    offer = await _seed(sessions, None if field == "settings" else 30)
    payload = _cart(offer)
    if field.startswith("expected_") and field != "expected_price_rub":
        payload["items"][1]["details"][field] = value
    elif field != "settings":
        payload["items"][1][field] = value
    response = await api.post(ORDERS, json=payload)
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == code
    assert response.json()["detail"]["item_index"] == index
    async with sessions() as session:
        for model in ShopOrder, ShopOrderItem:
            assert await session.scalar(select(func.count()).select_from(model)) == 0


async def test_checkout_validation_and_origin(shop):
    api, sessions = shop
    payload = _cart(await _seed(sessions))
    inputs = []
    for key, value in (
        ("items", []),
        ("items", payload["items"] * 11),
        ("request_id", str(uuid1())),
        ("unexpected", True),
    ):
        inputs.append({**payload, key: value})
    for key, value in (
        ("inscription", "🎨" * 201),
        ("inscription", "\t"),
        ("inscription", "\ud800"),
        ("nominal_rub", 1),
        ("expected_validity_days", True),
        ("expected_nominal_rub", "2500"),
        ("expected_nominal_rub", 2500.5),
    ):
        invalid = deepcopy(payload)
        invalid["items"][0]["details"][key] = value
        inputs.append(invalid)
    for invalid in inputs:
        response = await api.post(
            ORDERS, content=json.dumps(invalid), headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 422, response.text
        assert response.headers["cache-control"] == "no-store"
        assert invalid["request_id"] not in response.text
    response = await api.post(ORDERS, json=payload, headers={"Origin": "https://foreign.invalid"})
    assert response.status_code == 403
    payload["items"][0]["details"]["inscription"] = "🎨" * 200
    assert (await api.post(ORDERS, json=payload)).status_code == 201


async def test_concurrent_checkout_replays_one_order(shop):
    api, sessions = shop
    payload = _cart(await _seed(sessions))
    first, second = await asyncio.gather(
        api.post(ORDERS, json=payload),
        api.post(ORDERS, json=payload),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 201]
    assert first.json() == second.json()


async def test_busy_checkout_retries_and_returns_503(shop, monkeypatch):
    api, sessions = shop
    payload = _cart(await _seed(sessions))
    calls = 0

    async def busy(*args, **kwargs):
        nonlocal calls
        calls += 1
        from sqlalchemy.exc import OperationalError

        original = sqlite3.OperationalError("locked")
        original.sqlite_errorcode = sqlite3.SQLITE_BUSY
        raise OperationalError("BEGIN", None, original)

    from sqlalchemy.ext.asyncio import AsyncSession

    monkeypatch.setattr(AsyncSession, "execute", busy)
    response = await api.post(ORDERS, json=payload)
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert calls == 3
