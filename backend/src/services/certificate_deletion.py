"""Protect active certificate payments during record and activity deletion."""

from collections.abc import Sequence

from aiosqlite import Connection as SQLiteConnection
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.models.certificate import CertificateOperation
from src.models.record import Record


class ActiveCertificatePaymentError(Exception):
    code = "record_has_active_certificate_payment"


async def ensure_no_active_certificate_payments(
    session: AsyncSession, *, record_ids: Sequence[str] = (), activity_id: str | None = None,
    deleting: bool = False,
) -> None:
    if deleting:
        # Reserve SQLite's writer slot before reading the ledger. A debit
        # either finishes before this check or retries against the deleted row.
        connection = await session.connection()
        driver = (await connection.get_raw_connection()).driver_connection
        if not isinstance(driver, SQLiteConnection):
            raise TypeError("certificate deletion requires an aiosqlite connection")
        if not driver.in_transaction:
            await connection.exec_driver_sql("BEGIN IMMEDIATE")

    debit = aliased(CertificateOperation)
    refund = aliased(CertificateOperation)
    targets = record_ids if activity_id is None else select(Record.id).where(
        Record.activity_id == activity_id,
    )
    active = select(debit.id).where(
        debit.kind == "debit", debit.target_kind == "record", debit.target_id.in_(targets),
        ~exists(select(refund.id).where(refund.reversal_of_id == debit.id)),
    )
    if await session.scalar(select(active.exists())):
        raise ActiveCertificatePaymentError()
