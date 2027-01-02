"""#809 — the master DATA routes: the master's own schedule and records.

The read contract of the master view (spec 2026-12-18, rev.3) — a
DIFFERENT contract on a different endpoint, not the admin surfaces with
a filter (the «разный контракт = разный эндпоинт» rule):

* ``GET /api/v1/my/master/activities`` — the master's own activities on
  a date range (the schedule source switch feeds this into the existing
  grid transform);
* ``GET /api/v1/my/master/records`` — the master's own records; the
  date range is REQUIRED (the screen pages by periods);
* ``GET /api/v1/my/master/records/{id}`` — one record with the full
  read composition (visits + payments).

Admission is ``require_master_data`` — role ``master`` EXACTLY (an
admin holding a master section gets 403: the scope layer maps admin to
«the whole studio», which the «only mine» contract must never return).
Narrowing is the EXISTING scope layer: the master's ``master_key``
folds into the shared list builders; a section-less master resolves to
the empty-scope sentinel — empty pages, never «the whole studio».

Refusal semantics on the NEW contract (docs/domain-rules/auth.md, the
temporary exception to «чужое = 404»): a foreign EXISTING record → 403
``AUTH_FORBIDDEN``; a missing id → 404. The admin routes stay untouched
(their 404-for-foreign is pinned by existing tests).

Read-only: NO mutation routes here — the master's write rights live on
the old admin addresses (interface restriction only, owner decision 3).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query

from src.auth.permissions import AuthedUser, require_master_data
from src.auth.scope import EMPTY_SCOPE_KEY, ScopeContext, resolve_scope
from src.db import SessionDep
from src.errors import ErrorCode, ErrorDetail
from src.models.payment import Payment
from src.schemas.common import PaginatedResponse
from src.schemas.my_master import (
    MyMasterActivityListParams,
    MyMasterActivityResponse,
    MyMasterPaymentRow,
    MyMasterRecordDetail,
    MyMasterRecordListParams,
    MyMasterRecordSummary,
)
from src.services.activity import list_my_master_activities
from src.services.payment import get_payment_service
from src.services.record import (
    MyMasterRecordOutcome,
    get_my_master_record,
    get_my_master_record_detail,
    list_my_master_records,
)

router = APIRouter(
    tags=["my"],
    # Admission rides the ROUTER — every route of the data contract is
    # role-master-only (require_master_branch's section probe is
    # deliberately NOT here; see require_master_data's docstring).
    dependencies=[Depends(require_master_data)],
)


async def _master_data_key(
    authed: Annotated[AuthedUser, Depends(require_master_data)],
    session: SessionDep,
) -> str:
    """The caller's scope key for the data routes (#809).

    ONE session resolve: the scope rides the guard's already-resolved
    principal (``resolve_scope`` is a pure function) — pulling
    ``get_scope`` here would run ``require_session`` as a SECOND cookie
    resolve per request (the #600 N+1 canon: one resolve per request).

    ``None`` is impossible for an admitted master (``resolve_scope``
    returns a real key or the sentinel) — the sentinel fallback keeps
    the contract «never the whole studio» even defensively.
    """
    scope: ScopeContext = await resolve_scope(session, authed)
    return scope.master_key if scope.master_key is not None else EMPTY_SCOPE_KEY


_KeyDep = Annotated[str, Depends(_master_data_key)]


def _record_not_found() -> HTTPException:
    """404 — the id names no record (ordinary «нет объекта»)."""
    return HTTPException(
        status_code=404,
        detail=ErrorDetail(
            code=ErrorCode.RECORD_NOT_FOUND,
            message="Запись не найдена",
        ).model_dump(),
    )


def _record_foreign() -> HTTPException:
    """403 — the record EXISTS but belongs to another master (#809).

    The owner decision: REST semantics on the NEW contract («доступ
    запрещён» distinguishes «чужая существует» from «объекта нет») —
    the temporary exception pinned in docs/domain-rules/auth.md; the
    old admin addresses keep their «чужое = 404».
    """
    return HTTPException(
        status_code=403,
        detail=ErrorDetail(
            code=ErrorCode.AUTH_FORBIDDEN,
            message="Доступ запрещён",
        ).model_dump(),
    )


@router.get(
    "/activities",
    response_model=PaginatedResponse[MyMasterActivityResponse],
)
async def get_my_master_activities(
    session: SessionDep,
    params: Annotated[MyMasterActivityListParams, Query()],
    master_key: _KeyDep,
) -> PaginatedResponse[MyMasterActivityResponse]:
    """The master's own activities on a date range (paginated, #809)."""
    return await list_my_master_activities(
        db_session=session,
        master_key=master_key,
        date_from=params.date_from,
        date_to=params.date_to,
        page=params.page,
        per_page=params.per_page,
    )


@router.get(
    "/records",
    response_model=PaginatedResponse[MyMasterRecordSummary],
)
async def get_my_master_records(
    session: SessionDep,
    params: Annotated[MyMasterRecordListParams, Query()],
    master_key: _KeyDep,
) -> PaginatedResponse[MyMasterRecordSummary]:
    """The master's own records on a REQUIRED date range (#809).

    ``?activity_id`` narrows within the scope (another master's activity
    id yields an empty page — the existing AND-rule); fixed newest-day
    -first server sort. The phone is masked at the service layer.
    """
    return await list_my_master_records(
        db_session=session, master_key=master_key, params=params
    )


@router.get(
    "/records/{record_id}",
    response_model=MyMasterRecordDetail,
)
async def get_my_master_record_route(
    record_id: str,
    session: SessionDep,
    master_key: _KeyDep,
) -> MyMasterRecordDetail:
    """One master record with the full read composition (#809).

    The 403/404 pair rides the service outcome: NOT_FOUND → 404,
    FOREIGN (exists, another master's) → 403. The payments table is the
    payment service's read (owner module) mapped onto the narrow row —
    the record's ownership was already verified above, so the plain
    ``record_id`` filter suffices (no second scope join).
    """
    outcome, record = await get_my_master_record(
        db_session=session, record_id=record_id, master_key=master_key
    )
    if outcome is MyMasterRecordOutcome.NOT_FOUND:
        raise _record_not_found()
    if outcome is MyMasterRecordOutcome.FOREIGN or record is None:
        raise _record_foreign()
    detail = await get_my_master_record_detail(db_session=session, record=record)
    payments = await get_payment_service().list(
        db_session=session,
        page=1,
        # A page cap above any real payment count of one record; the
        # composition is a read block of ONE record, not a table page.
        per_page=100,
        order_by=[Payment.created_at.asc()],
        record_id=record_id,
    )
    detail.payments = [
        MyMasterPaymentRow(
            id=p.id,
            amount=p.amount,
            # #913: the payment-method label pair — the master's payment
            # rows show the REAL method name (a legacy payment keeps both
            # null; the fallback label is a frontend concern); no
            # commission, no balance and no ACCOUNT name ride along
            # (the label-only pair, the MyPaymentItem idiom).
            payment_method_id=(
                str(p.payment_method_id) if p.payment_method_id is not None else None
            ),
            payment_method_name=p.payment_method_name,
            method=p.method.value if p.method is not None else None,
            created_at=p.created_at.isoformat() if p.created_at is not None else None,
        )
        for p in payments.items
    ]
    return detail
