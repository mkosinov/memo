"""Internal certificate scenarios on a migrated, file-backed WAL database."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from shutil import copyfile
from uuid import uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from alembic import command
from src.models import CashboxOperation, Certificate, CertificateOperation, Payment
from src.services import certificates as ledger
from src.services.certificates import (
    CertificateError,
    CertificateErrorCode,
    DebitChannel,
    DebitContext,
    DebitTarget,
)
from tests.test_migration_cashboxes import _cfg

pytestmark = pytest.mark.pure_unit  # The shared schema must stay free of certificate data.

NOW = datetime(2026, 12, 29, 10)
EXPIRY = NOW + timedelta(days=3)
ADMIN = DebitContext(DebitChannel.ADMIN, DebitTarget.RECORD, "record-1", "admin-1")
ONLINE = DebitContext(DebitChannel.ONLINE, DebitTarget.SALE, "sale-2")
NOMINAL = 5_000


@pytest.fixture(scope="module")
def migrated_certificate_db(tmp_path_factory):
    path = tmp_path_factory.mktemp("certificate-schema") / "template.db"
    command.upgrade(_cfg(path), "head")
    return path


@pytest.fixture
async def sessions(tmp_path, monkeypatch, migrated_certificate_db):
    path = tmp_path / "certificates.db"
    copyfile(migrated_certificate_db, path)
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    monkeypatch.setattr(ledger, "utc_now", lambda: NOW)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def _issue(sessions, **overrides):
    args = dict(sale_id="sale-1", nominal=NOMINAL, inscription="Подарок <&> 🎨", expires_at=EXPIRY)
    args.update(overrides)
    return await ledger.run_certificate_transaction(
        sessions, lambda session: ledger.issue_sale_certificate(session, **args),
    )


async def _manual(sessions, **overrides):
    args = dict(request_id=uuid4(), number="aBC123", nominal=12345,
                inscription="", expires_at=EXPIRY, actor_id="admin-1")
    args.update(overrides)
    return await ledger.run_certificate_transaction(
        sessions, lambda session: ledger.issue_manual_certificate(session, **args),
    )


async def _debit(sessions, certificate, **overrides):
    args = dict(certificate_id=certificate.id, request_id=uuid4(), amount=1_500, context=ADMIN)
    args.update(overrides)
    return await ledger.run_certificate_transaction(
        sessions, lambda session: ledger.debit_certificate(session, **args),
    )


async def _assert_ledger(sessions, certificate, *amounts):
    async with sessions() as session:
        history = await ledger.certificate_history(session, certificate.id)
        assert [row.amount for row in history] == list(amounts)
        assert [row.id for row in history] == sorted(row.id for row in history)
        stored = await session.get(Certificate, certificate.id)
        assert stored is not None
        assert stored.balance == sum(amounts) == history[-1].balance_after


@pytest.mark.parametrize("concurrent", [False, True])
async def test_certificate_issue_once(sessions, concurrent):
    if concurrent:
        first, second = await asyncio.gather(_issue(sessions), _issue(sessions))
    else:
        first, second = await _issue(sessions), await _issue(sessions)
    assert first.id == second.id and first.number == second.number
    assert len(first.number) == 6 and first.number.isalnum() and first.number.isascii()
    assert first.inscription == "Подарок <&> 🎨"
    with pytest.raises(CertificateError, match="issue_source_conflict"):
        await _issue(sessions, inscription="different")
    await _assert_ledger(sessions, first, NOMINAL)


async def test_automatic_number_collisions(sessions, monkeypatch):
    first = await _manual(sessions)
    numbers = iter((first.number, "Xa1234"))
    monkeypatch.setattr(ledger, "_generate_number", lambda: next(numbers))
    assert (await _issue(sessions, inscription="")).number == "Xa1234"

    monkeypatch.setattr(ledger, "_generate_number", lambda: first.number)
    with pytest.raises(CertificateError, match="certificate_retryable"):
        await _issue(sessions, sale_id="other-sale")
    async with sessions() as session:
        assert await session.scalar(select(func.count()).select_from(Certificate)) == 2
        assert await session.scalar(select(func.count()).select_from(CertificateOperation)) == 2


async def test_issue_rollback_and_initial_credit_failure(sessions):
    async with sessions() as session, session.begin():
        await ledger.issue_sale_certificate(
            session, sale_id="sale-1", nominal=NOMINAL, inscription="", expires_at=EXPIRY,
        )
        await session.rollback()
    async with sessions.begin() as session:
        assert await session.scalar(select(func.count()).select_from(Certificate)) == 0
        assert await session.scalar(select(func.count()).select_from(CertificateOperation)) == 0
        await session.execute(text("""
            CREATE TRIGGER fail_credit BEFORE INSERT ON certificate_operations
            WHEN NEW.kind = 'issue' BEGIN SELECT RAISE(ABORT, 'credit failed'); END
        """))
    # Even if the caller handles the exception and commits, the savepoint removes the issue.
    async with sessions.begin() as session:
        with pytest.raises(IntegrityError, match="credit failed"):
            await ledger.issue_sale_certificate(
                session, sale_id="sale-1", nominal=NOMINAL, inscription="", expires_at=EXPIRY,
            )
        assert await session.scalar(select(func.count()).select_from(Certificate)) == 0
        assert await session.scalar(select(func.count()).select_from(CertificateOperation)) == 0
        await session.execute(text("DROP TRIGGER fail_credit"))
    await _assert_ledger(sessions, await _issue(sessions), NOMINAL)


async def test_certificate_manual_issue_once(sessions, monkeypatch):
    key = uuid4()
    async with sessions() as session:
        candidate = await ledger.generate_certificate_number(session)
        assert len(candidate) == 6 and candidate.isascii() and candidate.isalnum()
        assert await session.scalar(select(func.count()).select_from(Certificate)) == 0
        assert await session.scalar(select(func.count()).select_from(CertificateOperation)) == 0
    first, replay = await asyncio.gather(
        _manual(sessions, request_id=key, number=candidate, expires_at=EXPIRY.replace(tzinfo=UTC)),
        _manual(sessions, request_id=key, number=candidate),
    )
    assert first.id == replay.id and first.number == replay.number == candidate
    assert first.nominal == 12345 and first.expires_at == EXPIRY and first.inscription == ""
    async with sessions() as session:
        history = await ledger.certificate_history(session, first.id)
        assert [row.actor_id for row in history] == ["admin-1"]
        assert await session.scalar(select(func.count()).select_from(Payment)) == 0
        assert await session.scalar(select(func.count()).select_from(CashboxOperation)) == 0

    with pytest.raises(CertificateError, match="issue_source_conflict"):
        await _manual(sessions, request_id=key, number=candidate, nominal=12346)
    with pytest.raises(CertificateError, match="issue_source_conflict"):
        await _manual(sessions, request_id=key, number=candidate, actor_id="admin-2")
    with pytest.raises(CertificateError, match="certificate_number_taken"):
        await _manual(sessions, number=candidate)
    monkeypatch.setattr(ledger, "_generate_number", lambda: "abc123")
    purchase = await _issue(sessions)
    with pytest.raises(CertificateError, match="certificate_number_taken"):
        await _manual(sessions, number=purchase.number)


@pytest.mark.parametrize(("overrides", "code"), [
    ({"number": ""}, CertificateErrorCode.INVALID_NUMBER),
    ({"number": "abc12!"}, CertificateErrorCode.INVALID_NUMBER),
    ({"number": "абв123"}, CertificateErrorCode.INVALID_NUMBER),
    ({"nominal": 0}, CertificateErrorCode.INVALID_AMOUNT),
    ({"nominal": -1}, CertificateErrorCode.INVALID_AMOUNT),
    ({"nominal": 1.5}, CertificateErrorCode.INVALID_AMOUNT),
    ({"nominal": True}, CertificateErrorCode.INVALID_AMOUNT),
    ({"nominal": 2**63}, CertificateErrorCode.INVALID_AMOUNT),
    ({"expires_at": NOW}, CertificateErrorCode.INVALID_EXPIRY),
    ({"expires_at": None}, CertificateErrorCode.INVALID_EXPIRY),
    ({"expires_at": EXPIRY.replace(tzinfo=timezone(timedelta(hours=3)))}, CertificateErrorCode.INVALID_EXPIRY),
])
async def test_manual_issue_invalid_inputs(sessions, overrides, code):
    with pytest.raises(CertificateError) as error:
        await _manual(sessions, **overrides)
    assert error.value.code == code


async def test_certificate_debit_once(sessions):
    first = await _issue(sessions)
    key = uuid4()
    movement = await _debit(sessions, first, request_id=key)
    assert (movement.amount, movement.balance_after) == (-1_500, 3_500)
    assert await _debit(sessions, first, amount=3_500) == ledger.DebitResult(
        movement.operation_id + 1, first.id, -3_500, 0,
    )
    assert await _debit(sessions, first, request_id=key) == movement
    for changes in ({"amount": 1}, {"context": replace(ADMIN, actor_id="admin-2")}, {"context": ONLINE}):
        with pytest.raises(CertificateError, match="debit_key_conflict"):
            await _debit(sessions, first, request_id=key, **changes)
    for amount in (0, -1, 1500.5, True, 2**63):
        with pytest.raises(CertificateError, match="invalid_amount"):
            await _debit(sessions, first, amount=amount)
    with pytest.raises(CertificateError, match="certificate_not_found"):
        await _debit(sessions, first, certificate_id="missing")
    await _assert_ledger(sessions, first, NOMINAL, -1_500, -3_500)


async def test_debit_insert_failure_rolls_back_balance(sessions):
    certificate = await _issue(sessions)
    async with sessions.begin() as session:
        await session.execute(text("""
            CREATE TRIGGER fail_debit BEFORE INSERT ON certificate_operations
            WHEN NEW.kind = 'debit' BEGIN SELECT RAISE(ABORT, 'debit failed'); END
        """))
    async with sessions.begin() as session:
        with pytest.raises(IntegrityError, match="debit failed"):
            await ledger.debit_certificate(
                session, certificate_id=certificate.id, amount=1_500,
                request_id=uuid4(), context=ADMIN,
            )
    await _assert_ledger(sessions, certificate, NOMINAL)


@pytest.mark.parametrize("same_key", [False, True])
async def test_certificate_concurrent_debit(sessions, same_key):
    certificate = await _issue(sessions)
    key = uuid4()
    outcomes = await asyncio.gather(
        _debit(sessions, certificate, amount=3_000, request_id=key),
        _debit(sessions, certificate, amount=3_000, request_id=key if same_key else uuid4()),
        return_exceptions=True,
    )
    if same_key:
        assert isinstance(outcomes[0], ledger.DebitResult) and outcomes[0] == outcomes[1]
    else:
        assert sum(isinstance(outcome, ledger.DebitResult) for outcome in outcomes) == 1
        assert [error.code for error in outcomes if isinstance(error, CertificateError)] == [
            CertificateErrorCode.INSUFFICIENT_BALANCE,
        ]
    await _assert_ledger(sessions, certificate, NOMINAL, -3_000)


async def test_busy_retries_exhausted_then_same_key_succeeds(sessions):
    certificate = await _issue(sessions)
    key = uuid4()

    async def debit_with_short_timeout(session):
        await session.execute(text("PRAGMA busy_timeout=1"))
        return await ledger.debit_certificate(
            session, certificate_id=certificate.id, amount=1_500, request_id=key, context=ADMIN,
        )

    async with sessions() as writer:
        await writer.execute(text("BEGIN IMMEDIATE"))
        with pytest.raises(CertificateError, match="certificate_retryable"):
            await ledger.run_certificate_transaction(sessions, debit_with_short_timeout)

    assert (await _debit(sessions, certificate, request_id=key)).balance_after == 3_500
    await _assert_ledger(sessions, certificate, NOMINAL, -1_500)


async def test_busy_snapshot_replays_in_fresh_transaction_with_new_clock(sessions, monkeypatch):
    certificate = await _issue(sessions)
    key = uuid4()
    attempts = 0
    clock = NOW
    monkeypatch.setattr(ledger, "utc_now", lambda: clock)

    async def debit_with_stale_snapshot(session):
        nonlocal attempts, clock
        attempts += 1
        if attempts == 1:
            await session.execute(text("BEGIN"))
            await session.get(Certificate, certificate.id)
            await _debit(sessions, certificate, amount=10)
        else:
            clock += timedelta(seconds=1)
        return await ledger.debit_certificate(
            session, certificate_id=certificate.id, amount=1_500, request_id=key, context=ADMIN,
        )

    result = await ledger.run_certificate_transaction(sessions, debit_with_stale_snapshot)
    assert attempts == 2 and result.balance_after == 3_490
    async with sessions() as session:
        history = await ledger.certificate_history(session, certificate.id)
        assert history[-1].operation_at == NOW + timedelta(seconds=1)


async def test_certificate_debit_for_sale(sessions):
    certificate = await _issue(sessions)
    key = uuid4()
    movement = await _debit(sessions, certificate, request_id=key, context=ONLINE)
    assert await _debit(sessions, certificate, request_id=key, context=ONLINE) == movement
    async with sessions() as session:
        posted = (await ledger.certificate_history(session, certificate.id))[-1]
        assert (posted.channel, posted.target_kind, posted.target_id) == ("online", "sale", "sale-2")
    with pytest.raises(CertificateError, match="debit_key_conflict"):
        await _debit(sessions, certificate, request_id=key, context=replace(ONLINE, target_id="s3"))
    await _assert_ledger(sessions, certificate, NOMINAL, -1_500)


async def test_certificate_expiry(sessions, monkeypatch):
    certificate = await _issue(sessions)
    key = uuid4()
    monkeypatch.setattr(ledger, "utc_now", lambda: EXPIRY - timedelta(microseconds=1))
    original = await _debit(sessions, certificate, request_id=key)
    for clock in (EXPIRY, EXPIRY + timedelta(days=1)):
        monkeypatch.setattr(ledger, "utc_now", lambda clock=clock: clock)
        with pytest.raises(CertificateError, match="certificate_expired"):
            await _debit(sessions, certificate)
        assert await _debit(sessions, certificate, request_id=key) == original
        assert (await _issue(sessions)).id == certificate.id
        await _assert_ledger(sessions, certificate, NOMINAL, -1_500)
    with pytest.raises(CertificateError, match="invalid_expiry"):
        await _issue(sessions, sale_id="expired-new")
    with pytest.raises(CertificateError, match="certificate_number_taken"):
        await _manual(sessions, number=certificate.number, expires_at=EXPIRY + timedelta(days=2))


@pytest.mark.parametrize("same_key", [False, True])
async def test_admin_record_refund_once_even_after_expiry(sessions, monkeypatch, same_key):
    certificate = await _issue(sessions)
    debit = await _debit(sessions, certificate)
    monkeypatch.setattr(ledger, "utc_now", lambda: EXPIRY + timedelta(days=1))
    first_key = uuid4()
    second_key = first_key if same_key else uuid4()

    async def reverse(key):
        return await ledger.run_certificate_transaction(
            sessions, lambda session: ledger.reverse_admin_record_debit(
                session, record_id=ADMIN.target_id, debit_id=debit.operation_id,
                request_id=key, actor_id="admin-1",
            ),
        )

    results = await asyncio.gather(reverse(first_key), reverse(second_key), return_exceptions=True)
    successes = [(key, result) for key, result in zip((first_key, second_key), results, strict=True)
                 if isinstance(result, ledger.DebitResult)]
    assert len(successes) == (2 if same_key else 1)
    key, returned = successes[0]
    assert returned.amount == 1500
    assert returned.balance_after == NOMINAL
    assert await reverse(key) == returned
    if not same_key:
        assert any(
            isinstance(result, CertificateError) and result.code == CertificateErrorCode.ALREADY_REVERSED
            for result in results
        )
    await _assert_ledger(sessions, certificate, NOMINAL, -1500, 1500)
    with pytest.raises(CertificateError, match="certificate_expired"):
        await _debit(sessions, certificate)
