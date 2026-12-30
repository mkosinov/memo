"""SQL expression for effective record payments in whole rubles."""

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.sql.elements import ColumnElement

from src.models.certificate import CertificateOperation
from src.models.payment import Payment
from src.models.record import Record


def record_paid_amount() -> ColumnElement[Any]:
    money = (
        select(func.coalesce(func.sum(Payment.amount), 0))
        .where(Payment.record_id == Record.id)
        .correlate(Record)
        .scalar_subquery()
    )
    certificate = (
        select(func.coalesce(-func.sum(CertificateOperation.amount), 0))
        .where(
            CertificateOperation.target_kind == "record",
            CertificateOperation.target_id == Record.id,
            CertificateOperation.kind.in_(("debit", "refund")),
        )
        .correlate(Record)
        .scalar_subquery()
    )
    return money + certificate
