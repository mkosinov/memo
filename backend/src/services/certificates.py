"""Transactional certificate operations with amounts in whole rubles."""

import asyncio
import logging
import re
import secrets
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from sqlite3 import SQLITE_BUSY
from string import ascii_letters, digits
from uuid import UUID

from aiosqlite import Connection as SQLiteConnection
from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import InstrumentedAttribute

from src.models.certificate import Certificate, CertificateOperation
from src.util.utc import utc_now

logger = logging.getLogger(__name__)

_NUMBER_ALPHABET = ascii_letters + digits
_NUMBER_PATTERN = re.compile(r"[A-Za-z0-9]{6}")
_NUMBER_ATTEMPTS = 8
_TRANSACTION_ATTEMPTS = 3


class CertificateErrorCode(StrEnum):
    INVALID_AMOUNT = "invalid_amount"
    NOT_FOUND = "certificate_not_found"
    INVALID_EXPIRY = "invalid_expiry"
    INVALID_NUMBER = "invalid_certificate_number"
    NUMBER_TAKEN = "certificate_number_taken"
    EXPIRED = "certificate_expired"
    INSUFFICIENT_BALANCE = "insufficient_balance"
    ISSUE_SOURCE_CONFLICT = "issue_source_conflict"
    DEBIT_KEY_CONFLICT = "debit_key_conflict"
    REVERSAL_TARGET_CONFLICT = "certificate_reversal_target_conflict"
    ALREADY_REVERSED = "certificate_debit_already_reversed"
    BALANCE_INVARIANT = "certificate_balance_invariant"
    RETRYABLE = "certificate_retryable"


class CertificateError(Exception):
    def __init__(self, code: CertificateErrorCode) -> None:
        self.code = code
        super().__init__(code.value)


class CertificateTransactionRetryError(CertificateError):
    """The owner must roll back and replay the whole transaction with the same keys."""

    def __init__(self) -> None:
        super().__init__(CertificateErrorCode.RETRYABLE)


class DebitChannel(StrEnum):
    ADMIN = "admin"
    ONLINE = "online"


class DebitTarget(StrEnum):
    RECORD = "record"
    SALE = "sale"


@dataclass(frozen=True)
class DebitContext:
    channel: DebitChannel
    target_kind: DebitTarget
    target_id: str
    actor_id: str | None = None


@dataclass(frozen=True)
class DebitResult:
    operation_id: int
    certificate_id: str
    amount: int
    balance_after: int


def _validate_ruble_amount(amount: int) -> None:
    if type(amount) is not int or not 0 < amount <= 2**63 - 1:
        raise CertificateError(CertificateErrorCode.INVALID_AMOUNT)


def _normalize_expiry(expires_at: datetime) -> datetime:
    # The application stores naive UTC. Also accept an explicitly UTC value.
    if not isinstance(expires_at, datetime) or (
        expires_at.tzinfo is not None and expires_at.utcoffset() != timedelta(0)
    ):
        raise CertificateError(CertificateErrorCode.INVALID_EXPIRY)
    return expires_at.replace(tzinfo=None)


def _generate_number() -> str:
    return "".join(secrets.choice(_NUMBER_ALPHABET) for _ in range(6))


def _sqlite_busy(error: OperationalError) -> bool:
    # Extended codes, including SQLITE_BUSY_SNAPSHOT, share the low byte.
    return getattr(error.orig, "sqlite_errorcode", 0) & 0xFF == SQLITE_BUSY


@asynccontextmanager
async def _ledger_write(session: AsyncSession) -> AsyncIterator[None]:
    try:
        connection = await session.connection()
        # Reserve the SQLite writer before reading the ledger so a competing
        # debit waits before taking a snapshot. An explicit outer transaction
        # also prevents the first SAVEPOINT from committing on release.
        driver = (await connection.get_raw_connection()).driver_connection
        if not isinstance(driver, SQLiteConnection):
            raise TypeError("certificate ledger requires an aiosqlite connection")
        if not driver.in_transaction:
            await connection.exec_driver_sql("BEGIN IMMEDIATE")
        async with session.begin_nested():
            yield
    except IntegrityError as error:
        if str(error.orig) == "certificate operation already exists":
            raise CertificateTransactionRetryError() from error
        raise
    except OperationalError as error:
        if _sqlite_busy(error):
            raise CertificateTransactionRetryError() from error
        raise


async def run_certificate_transaction[T](
    sessions: async_sessionmaker[AsyncSession],
    operation: Callable[[AsyncSession], Awaitable[T]],
) -> T:
    """Run an owner's entire replayable transaction, including any related writes.

    Create request UUIDs and the issuance snapshot outside the callback.
    With a caller-managed transaction, handle CertificateTransactionRetryError
    by rolling back before replaying or reading the winning operation.
    """
    for attempt in range(_TRANSACTION_ATTEMPTS):
        try:
            async with sessions(expire_on_commit=False) as session, session.begin():
                return await operation(session)
        except CertificateTransactionRetryError:
            if attempt + 1 == _TRANSACTION_ATTEMPTS:
                raise CertificateError(CertificateErrorCode.RETRYABLE) from None
        except OperationalError as error:
            if not _sqlite_busy(error):
                raise
            if attempt + 1 == _TRANSACTION_ATTEMPTS:
                raise CertificateError(CertificateErrorCode.RETRYABLE) from error
        await asyncio.sleep(0.01 * (attempt + 1))
    raise AssertionError("certificate transaction requires at least one attempt")


async def generate_certificate_number(session: AsyncSession) -> str:
    """Find a number candidate without reserving it."""
    for _ in range(_NUMBER_ATTEMPTS):
        number = _generate_number()
        if await session.scalar(select(Certificate.id).where(Certificate.number == number)) is None:
            return number
    raise CertificateError(CertificateErrorCode.RETRYABLE)


async def issue_sale_certificate(
    session: AsyncSession, *, sale_id: str, nominal: int, inscription: str, expires_at: datetime,
) -> Certificate:
    return await _issue(
        session, source_column=Certificate.legacy_sale_id, source_id=sale_id, number=None,
        nominal=nominal, inscription=inscription, expires_at=expires_at, actor_id=None,
    )


async def issue_shop_certificate(
    session: AsyncSession, *, item_id: str, nominal: int, inscription: str, expires_at: datetime,
) -> Certificate:
    return await _issue(
        session, source_column=Certificate.shop_order_item_id, source_id=item_id, number=None,
        nominal=nominal, inscription=inscription, expires_at=expires_at, actor_id=None,
    )


async def issue_manual_certificate(
    session: AsyncSession, *, request_id: UUID, number: str, nominal: int,
    inscription: str, expires_at: datetime, actor_id: str,
) -> Certificate:
    if not isinstance(number, str) or not _NUMBER_PATTERN.fullmatch(number):
        raise CertificateError(CertificateErrorCode.INVALID_NUMBER)
    return await _issue(
        session, source_column=Certificate.manual_request_id, source_id=str(request_id), number=number,
        nominal=nominal, inscription=inscription, expires_at=expires_at, actor_id=actor_id,
    )


async def _issue(
    session: AsyncSession, *, source_column: InstrumentedAttribute[str | None], source_id: str,
    number: str | None, nominal: int, inscription: str, expires_at: datetime, actor_id: str | None,
) -> Certificate:
    _validate_ruble_amount(nominal)
    expiry = _normalize_expiry(expires_at)
    source = source_column == source_id
    async with _ledger_write(session):
        existing = await session.scalar(
            select(Certificate).where(source).execution_options(populate_existing=True),
        )
        if existing is not None:
            if (existing.nominal, existing.inscription, existing.expires_at) != (
                nominal, inscription, expiry,
            ):
                raise CertificateError(CertificateErrorCode.ISSUE_SOURCE_CONFLICT)
            if source_column is Certificate.manual_request_id:
                issued_by = await session.scalar(
                    select(CertificateOperation.actor_id).where(
                        CertificateOperation.certificate_id == existing.id,
                        CertificateOperation.kind == "issue",
                    ),
                )
                if existing.number != number or issued_by != actor_id:
                    raise CertificateError(CertificateErrorCode.ISSUE_SOURCE_CONFLICT)
            return existing

        issued_at = utc_now()
        if expiry <= issued_at:
            raise CertificateError(CertificateErrorCode.INVALID_EXPIRY)
        for _ in range(_NUMBER_ATTEMPTS):
            certificate = await session.scalar(
                insert(Certificate).values(
                    number=number if number is not None else _generate_number(),
                    **{source_column.key: source_id},
                    nominal=nominal, balance=nominal, inscription=inscription,
                    issued_at=issued_at, expires_at=expiry,
                ).on_conflict_do_nothing(index_elements=[Certificate.number]).returning(Certificate),
            )
            if certificate is not None:
                session.add(CertificateOperation(
                    certificate_id=certificate.id, kind="issue", amount=nominal,
                    balance_after=nominal, operation_at=issued_at, actor_id=actor_id,
                ))
                await session.flush()
                return certificate
            if number is not None:
                raise CertificateError(CertificateErrorCode.NUMBER_TAKEN)
        raise CertificateError(CertificateErrorCode.RETRYABLE)


async def certificate_history(
    session: AsyncSession, certificate_id: str,
) -> Sequence[CertificateOperation]:
    return (await session.scalars(
        select(CertificateOperation)
        .where(CertificateOperation.certificate_id == certificate_id)
        .order_by(CertificateOperation.id),
    )).all()


def _debit_result(operation: CertificateOperation) -> DebitResult:
    return DebitResult(
        operation.id, operation.certificate_id, operation.amount, operation.balance_after,
    )


async def _replay_debit(
    session: AsyncSession, certificate_id: str, request_id: str, amount: int, context: DebitContext,
) -> DebitResult | None:
    operation = await session.scalar(select(CertificateOperation).where(
        CertificateOperation.certificate_id == certificate_id,
        CertificateOperation.request_id == request_id,
    ))
    if operation is None:
        return None
    if (operation.amount, operation.channel, operation.target_kind, operation.target_id,
        operation.actor_id) != (
        -amount, context.channel, context.target_kind, context.target_id, context.actor_id,
    ):
        raise CertificateError(CertificateErrorCode.DEBIT_KEY_CONFLICT)
    return _debit_result(operation)


async def debit_certificate(
    session: AsyncSession, *, certificate_id: str, amount: int,
    request_id: UUID, context: DebitContext,
) -> DebitResult:
    _validate_ruble_amount(amount)
    key = str(request_id)
    async with _ledger_write(session):
        replay = await _replay_debit(session, certificate_id, key, amount, context)
        if replay is not None:
            return replay

        operation_at = utc_now()
        balance = await session.scalar(
            update(Certificate)
            .where(
                Certificate.id == certificate_id,
                Certificate.balance >= amount,
                Certificate.expires_at > operation_at,
            )
            .values(balance=Certificate.balance - amount)
            .returning(Certificate.balance),
        )
        if balance is None:
            certificate = await session.get(Certificate, certificate_id, populate_existing=True)
            if certificate is None:
                raise CertificateError(CertificateErrorCode.NOT_FOUND)
            replay = await _replay_debit(session, certificate_id, key, amount, context)
            if replay is not None:
                return replay
            if certificate.expires_at <= operation_at:
                raise CertificateError(CertificateErrorCode.EXPIRED)
            if certificate.balance < amount:
                raise CertificateError(CertificateErrorCode.INSUFFICIENT_BALANCE)
            raise CertificateTransactionRetryError()

        operation = await session.scalar(
            insert(CertificateOperation).values(
                certificate_id=certificate_id, kind="debit", amount=-amount,
                balance_after=balance, operation_at=operation_at, request_id=key,
                channel=context.channel, target_kind=context.target_kind,
                target_id=context.target_id, actor_id=context.actor_id,
            ).on_conflict_do_nothing(
                index_elements=[CertificateOperation.certificate_id, CertificateOperation.request_id],
            ).returning(CertificateOperation),
        )
        if operation is None:
            raise CertificateTransactionRetryError()
        return _debit_result(operation)


async def reverse_admin_record_debit(
    session: AsyncSession, *, record_id: str, debit_id: int,
    request_id: UUID, actor_id: str,
) -> DebitResult:
    key = str(request_id)
    async with _ledger_write(session):
        debit = await session.get(CertificateOperation, debit_id)
        if debit is None:
            raise CertificateError(CertificateErrorCode.NOT_FOUND)
        if (debit.kind, debit.channel, debit.target_kind, debit.target_id) != (
            "debit", DebitChannel.ADMIN, DebitTarget.RECORD, record_id,
        ):
            raise CertificateError(CertificateErrorCode.REVERSAL_TARGET_CONFLICT)

        replay = await session.scalar(select(CertificateOperation).where(
            CertificateOperation.certificate_id == debit.certificate_id,
            CertificateOperation.request_id == key,
        ))
        if replay is not None:
            if replay.reversal_of_id != debit_id or replay.actor_id != actor_id:
                raise CertificateError(CertificateErrorCode.DEBIT_KEY_CONFLICT)
            return _debit_result(replay)

        existing = await session.scalar(select(CertificateOperation.id).where(
            CertificateOperation.reversal_of_id == debit_id,
        ))
        if existing is not None:
            raise CertificateError(CertificateErrorCode.ALREADY_REVERSED)

        amount = -debit.amount
        balance = await session.scalar(
            update(Certificate)
            .where(
                Certificate.id == debit.certificate_id,
                Certificate.balance <= Certificate.nominal - amount,
            )
            .values(balance=Certificate.balance + amount)
            .returning(Certificate.balance),
        )
        if balance is None:
            logger.error("Certificate refund exceeds nominal for debit %s", debit_id)
            raise CertificateError(CertificateErrorCode.BALANCE_INVARIANT)

        refund = CertificateOperation(
            certificate_id=debit.certificate_id, kind="refund", amount=amount,
            balance_after=balance, operation_at=utc_now(), request_id=key,
            channel=DebitChannel.ADMIN, target_kind=DebitTarget.RECORD,
            target_id=record_id, actor_id=actor_id, reversal_of_id=debit_id,
        )
        session.add(refund)
        await session.flush()
        return _debit_result(refund)
