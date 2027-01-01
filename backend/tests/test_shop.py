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
        offer = ShopOffer(kind="certificate", price_kopecks=240000, nominal_rub=2500, published=True)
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
        cheaper = ShopOffer(kind="certificate", nominal_rub=1000, price_kopecks=80000, published=True)
        same_nominal = ShopOffer(
            kind="certificate", nominal_rub=2500, price_kopecks=300000, published=True
        )
        hidden = ShopOffer(kind="certificate", nominal_rub=50, price_kopecks=5000, published=False)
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
    assert result["total_kopecks"] == 480000
    assert result["currency"] == "RUB"
    assert result["status"] == "pending_payment"
    assert [row["details"]["inscription"] for row in result["items"]] == [
        "  С днём рождения!\n🎨",
        "",
    ]
    assert len({row["id"] for row in result["items"]}) == 2

    async with sessions.begin() as session:
        current = await session.get(ShopOffer, offer.id)
        current.price_kopecks = 250000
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
        assert order.total_kopecks == sum(row.price_kopecks for row in positions)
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
            await session.execute(text("UPDATE shop_order_items SET price_kopecks = 1"))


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


async def test_modulbank_checkout_and_atomic_fulfillment(shop, monkeypatch):
    from datetime import UTC, datetime

    from pydantic import SecretStr

    from src.core.config import settings
    from src.models.cashbox import Cashbox
    from src.models.shop import ShopPaymentAttempt, ShopPaymentNotice
    from src.services import shop_payments
    from src.services.modulbank import (
        GatewayError,
        Modulbank,
        format_kopecks,
        parse_kopecks,
        signature,
    )
    from src.services.shop_payments import reconcile, reconcile_due

    api, sessions = shop
    monkeypatch.setattr(db_manager, "async_session", sessions)
    monkeypatch.setattr(settings, "SHOP_PAYMENTS_ENABLED", True)
    monkeypatch.setattr(settings, "SHOP_PAYMENT_ORIGIN", "https://shop.example")
    monkeypatch.setattr(settings, "MODULBANK_CALLBACK_URL", "https://shop.example/callback")
    monkeypatch.setattr(settings, "MODULBANK_TEST_SECRET", SecretStr("test-profile-secret"))
    monkeypatch.setattr(settings, "MODULBANK_MERCHANT", "test-store")
    monkeypatch.setattr(settings, "MODULBANK_TIMEZONE", "UTC")
    offer = await _seed(sessions)
    async with sessions() as session:
        cashbox = await session.scalar(select(Cashbox).limit(1))
        assert cashbox is not None
    monkeypatch.setattr(settings, "SHOP_PAYMENT_CASHBOX_ID", cashbox.id)
    checkout = _cart(offer)
    order = (await api.post(ORDERS, json=checkout)).json()
    payload = {"key": checkout["request_id"]}
    origin = {"Origin": "https://shop.example"}
    route = f"{ORDERS}/{order['id']}"
    calls = []

    async def create_bill(self, fields):
        calls.append(fields)
        return {
            "id": "test-bill", "merchant": "test-store", "testing": 1,
            "currency": "RUB", "amount": fields["amount"],
            "description": fields["description"], "url": "https://pay.modulbank.ru/bill-test",
        }

    async def bill(self, bill_id):
        return {
            "id": bill_id, "merchant": "test-store", "testing": 1, "currency": "RUB",
            "amount": calls[0]["amount"], "description": calls[0]["description"], "paid": 1,
            "transaction": {"transaction_id": "test-transaction"},
        }

    async def transaction(self, transaction_id):
        return {
            "transaction_id": transaction_id, "testing": 1, "currency": "RUB",
            "amount": "4800.00", "original_amount": "4800.00", "state": "COMPLETE",
            "completed_datetime": datetime.now(UTC).isoformat(), "refunds": [],
        }

    monkeypatch.setattr(Modulbank, "create_bill", create_bill)
    monkeypatch.setattr(Modulbank, "bill", bill)
    monkeypatch.setattr(Modulbank, "transaction", transaction)
    assert (await api.post(f"{route}/pay", json=payload)).status_code == 403
    assert (await api.post(f"{route}/pay", json={}, headers=origin)).status_code == 404
    response = await api.post(f"{route}/pay", json=payload, headers=origin)
    assert response.status_code == 200 and response.json()["status"] == "pending"
    assert (await api.post(f"{route}/pay", json=payload, headers=origin)).json() == response.json()
    assert len(calls) == 1 and calls[0]["amount"] == "4800.00"
    async with sessions() as session:
        attempt = await session.scalar(select(ShopPaymentAttempt))
        assert attempt is not None
    assert format_kopecks(499950) == "4999.50"
    assert parse_kopecks("4999.50") == 499950
    with pytest.raises(GatewayError):
        parse_kopecks("4999.501")

    issue = shop_payments.issue_shop_certificate
    issue_count = 0

    async def fail_second_issue(*args, **kwargs):
        nonlocal issue_count
        issue_count += 1
        if issue_count == 2:
            raise RuntimeError("Injected second-position failure")
        return await issue(*args, **kwargs)

    monkeypatch.setattr(shop_payments, "issue_shop_certificate", fail_second_issue)
    async with sessions() as session:
        staged = await session.scalar(select(ShopPaymentAttempt))
        assert staged is not None
    with pytest.raises(RuntimeError, match="second-position failure"):
        await reconcile(staged)
    async with sessions() as session:
        assert await session.scalar(select(func.count()).select_from(Payment)) == 0
        assert await session.scalar(select(func.count()).select_from(CashboxOperation)) == 0
        assert await session.scalar(select(func.count()).select_from(Certificate).where(
            Certificate.shop_order_item_id.is_not(None),
        )) == 0
        assert (await session.get(ShopOrder, order["id"])).status == "pending_payment"
    monkeypatch.setattr(shop_payments, "issue_shop_certificate", issue)

    callback_url = "/api/v1/public/shop/modulbank/callback"
    notice = {
        "merchant": "test-store", "testing": 1, "transaction_id": "test-transaction",
        "meta": {"bill_id": "test-bill"},
    }
    assert (await api.post(callback_url, json=notice)).status_code == 403
    notice["signature"] = signature(notice, "test-profile-secret")
    assert (await api.post(callback_url, json=notice)).status_code == 200
    assert (await api.post(callback_url, json=notice)).status_code == 200
    async with sessions() as session:
        assert await session.scalar(select(func.count()).select_from(ShopPaymentNotice)) == 1

    # A worker already reading the gateway must retain a fresh event.
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed_bill(self, bill_id):
        entered.set()
        await release.wait()
        return await bill(self, bill_id)

    monkeypatch.setattr(Modulbank, "bill", delayed_bill)
    worker = asyncio.create_task(reconcile_due())
    await asyncio.wait_for(entered.wait(), timeout=5)
    extra = {**notice, "transaction_id": "second-transaction"}
    extra["signature"] = signature(extra, "test-profile-secret")
    assert (await api.post(callback_url, json=extra)).status_code == 200
    release.set()
    await worker
    async with sessions() as session:
        assert await session.scalar(select(func.count()).select_from(ShopPaymentNotice)) == 2

    await asyncio.gather(reconcile(attempt), reconcile(attempt))
    paid = await api.post(f"{route}/payment-status", json=payload, headers=origin)
    assert paid.json() == {"order_id": order["id"], "status": "paid"}
    async with sessions() as session:
        payment = await session.scalar(select(Payment).where(Payment.sale_id == order["id"]))
        assert payment is not None and payment.amount_kopecks == 480000
        issued = (await session.scalars(select(Certificate).where(
            Certificate.shop_order_item_id.is_not(None),
        ))).all()
        assert len(issued) == 2 and all(certificate.balance == 2500 for certificate in issued)
        assert await session.scalar(select(func.count()).select_from(CashboxOperation).where(
            CashboxOperation.payment_source_id == payment.id,
            CashboxOperation.amount_kopecks == 480000,
        )) == 1


def test_painting_migration_keeps_existing_offers_and_order_items(tmp_path):
    path = tmp_path / "catalog-migration.db"
    config = _cfg(path)
    command.upgrade(config, "915ab785a0d1")
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO shop_offers (id,kind,nominal_rub,price_kopecks,published) "
            "VALUES ('old-offer','certificate',3000,270000,1)"
        )
        db.execute(
            "INSERT INTO shop_orders (id,request_digest,items_digest,created_at,currency,total_kopecks,status) "
            "VALUES ('old-order','req','items','2026-01-01','RUB',270000,'pending_payment')"
        )
        db.execute(
            "INSERT INTO shop_order_items (id,order_id,position,offer_id,kind,price_kopecks,details) "
            "VALUES ('old-item','old-order',0,'old-offer','certificate',270000,?)",
            ('{"nominal_rub":3000,"inscription":"Подарок","validity_days":30}',),
        )
    command.upgrade(config, "head")
    with sqlite3.connect(path) as db:
        assert db.execute(
            "SELECT id,nominal_rub,price_kopecks,published,revision FROM shop_offers"
        ).fetchone() == ("old-offer", 3000, 270000, 1, 1)
        assert db.execute("SELECT id,offer_id,price_kopecks FROM shop_order_items").fetchone() == (
            "old-item", "old-offer", 270000,
        )
        assert db.execute("SELECT count(*) FROM shop_paintings").fetchone() == (0,)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
