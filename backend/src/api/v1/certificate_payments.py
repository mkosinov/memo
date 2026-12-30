"""Certificate payments on saved records."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth.permissions import (
    AuthedUser,
    require_client_session,
    require_permission,
    require_session,
    verify_fetch_metadata,
)
from src.auth.scope import ScopeContext, get_scope
from src.db import SessionDep, db_manager
from src.models.certificate import Certificate, CertificateOperation
from src.models.enums import RecordStatus, UserRole
from src.models.record import Record
from src.services.certificates import (
    CertificateError,
    CertificateErrorCode,
    DebitChannel,
    DebitContext,
    DebitResult,
    DebitTarget,
    _ledger_write,
    _replay_debit,
    debit_certificate,
    reverse_admin_record_debit,
    run_certificate_transaction,
)
from src.services.record import get_record_service, record_total_price
from src.services.record_payment_totals import record_paid_amount

router = APIRouter(tags=["records"])


async def require_certificate_admin(request: Request) -> AuthedUser:
    try:
        user = await require_session(request)
    except HTTPException as error:
        if error.status_code != 401:
            raise
        await require_client_session(request)
        raise HTTPException(403, detail={"code": "AUTH_FORBIDDEN", "message": "Access denied"}) from error
    if user.role != UserRole.ADMIN:
        raise HTTPException(403, detail={"code": "AUTH_FORBIDDEN", "message": "Access denied"})
    return user


Admin = Annotated[AuthedUser, Depends(require_certificate_admin)]
CertificateNumber = Annotated[str, Field(pattern=r"^[A-Za-z0-9]{6}$", min_length=6, max_length=6)]
RubleAmount = Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]


class CertificateCommand(BaseModel):
    request_id: UUID


class CertificateDebit(CertificateCommand):
    certificate_number: CertificateNumber
    amount_rub: RubleAmount


class CertificatePaymentResult(BaseModel):
    operation_id: int
    balance_rub: int


class CertificatePaymentRow(BaseModel):
    debit_id: int
    amount_rub: int
    operation_at: datetime
    reversed: bool


class AdminCertificatePaymentRow(CertificatePaymentRow):
    certificate_id: str
    certificate_number: str
    can_reverse: bool


def certificate_http_error(error: CertificateError) -> HTTPException:
    statuses = {
        CertificateErrorCode.NOT_FOUND: 404,
        CertificateErrorCode.INVALID_AMOUNT: 422,
        CertificateErrorCode.INVALID_EXPIRY: 422,
        CertificateErrorCode.INVALID_NUMBER: 422,
        CertificateErrorCode.RETRYABLE: 503,
        CertificateErrorCode.BALANCE_INVARIANT: 500,
    }
    return HTTPException(statuses.get(error.code, 409), detail={"code": error.code, "message": "Certificate operation failed"})


@router.post("/{record_id}/certificate-payments", dependencies=[Depends(verify_fetch_metadata)])
async def debit_record_certificate(
    record_id: str, data: CertificateDebit, admin: Admin,
) -> CertificatePaymentResult:
    context = DebitContext(DebitChannel.ADMIN, DebitTarget.RECORD, record_id, admin.id)

    async def debit(session: AsyncSession) -> DebitResult:
        async with _ledger_write(session):
            certificate_id = await session.scalar(
                select(Certificate.id).where(Certificate.number == data.certificate_number),
            )
            if certificate_id is None:
                raise CertificateError(CertificateErrorCode.NOT_FOUND)
            replay = await _replay_debit(
                session, certificate_id, str(data.request_id), data.amount_rub, context,
            )
            if replay is not None:
                return replay
            record = await get_record_service().get_scoped(session, record_id, None)
            if record is None:
                raise HTTPException(404, detail={"code": "RECORD_NOT_FOUND", "message": "Record not found"})
            paid = await session.scalar(select(record_paid_amount()).where(Record.id == record_id))
            due = record_total_price(record.visits) - (paid or 0)
            if record.status == RecordStatus.CANCELLED or data.amount_rub > due:
                raise HTTPException(409, detail={"code": "certificate_record_due_changed", "message": "The record has no payable balance for this amount"})
            return await debit_certificate(
                session, certificate_id=certificate_id, amount=data.amount_rub,
                request_id=data.request_id, context=context,
            )

    try:
        result = await run_certificate_transaction(db_manager.async_session, debit)
    except CertificateError as error:
        raise certificate_http_error(error) from error
    return CertificatePaymentResult(operation_id=result.operation_id, balance_rub=result.balance_after)


@router.post(
    "/{record_id}/certificate-payments/{debit_id}/reverse",
    dependencies=[Depends(verify_fetch_metadata)],
)
async def reverse_record_certificate(
    record_id: str, debit_id: Annotated[int, Path(gt=0, le=2**63 - 1)],
    data: CertificateCommand, admin: Admin,
) -> CertificatePaymentResult:
    async def reverse(session: AsyncSession) -> DebitResult:
        return await reverse_admin_record_debit(
            session, record_id=record_id, debit_id=debit_id, request_id=data.request_id,
            actor_id=admin.id,
        )

    try:
        result = await run_certificate_transaction(db_manager.async_session, reverse)
    except CertificateError as error:
        raise certificate_http_error(error) from error
    return CertificatePaymentResult(operation_id=result.operation_id, balance_rub=result.balance_after)


@router.get(
    "/{record_id}/certificate-payments", dependencies=[Depends(require_permission("payments:read"))],
)
async def list_record_certificate_payments(
    record_id: str, session: SessionDep, scope: Annotated[ScopeContext, Depends(get_scope)],
) -> list[AdminCertificatePaymentRow | CertificatePaymentRow]:
    record = await get_record_service().get_scoped(session, record_id, scope.master_key)
    if record is None:
        raise HTTPException(404, detail={"code": "RECORD_NOT_FOUND", "message": "Record not found"})
    debit = aliased(CertificateOperation)
    refund = aliased(CertificateOperation)
    rows = (await session.execute(
        select(debit, refund.id, Certificate.number)
        .join(Certificate, Certificate.id == debit.certificate_id)
        .outerjoin(refund, refund.reversal_of_id == debit.id)
        .where(debit.target_kind == "record", debit.target_id == record_id, debit.kind == "debit")
        .order_by(debit.id.desc()),
    )).all()
    result: list[AdminCertificatePaymentRow | CertificatePaymentRow] = []
    for operation, refund_id, number in rows:
        row = CertificatePaymentRow(
            debit_id=operation.id, amount_rub=-operation.amount,
            operation_at=operation.operation_at.replace(tzinfo=UTC), reversed=refund_id is not None,
        )
        if scope.role == UserRole.ADMIN:
            row = AdminCertificatePaymentRow(
                **row.model_dump(), certificate_id=operation.certificate_id,
                certificate_number=number, can_reverse=operation.channel == DebitChannel.ADMIN,
            )
        result.append(row)
    return result
