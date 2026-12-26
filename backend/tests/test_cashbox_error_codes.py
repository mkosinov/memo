"""Error-code contract for the #850 cashbox directory + operation ledger.

Task 2 dispatch line 3: the 11 new ErrorCode entries carry their contract
HTTP status and the common ``ErrorDetail`` envelope (code + canonical
Russian message from ``ERROR_MESSAGES``) and never surface as a 500.

* The 10 cashbox domain exceptions ride the global ``CashboxDomainError``
  handler in ``src/main.py`` (the ``UnknownSortKeyError`` precedent) —
  each trigger route below raises one instance and the response is
  asserted against the contract.
* ``DB_BUSY`` has NO domain exception by design: the later global
  ``OperationalError`` handler raises a plain HTTP 503 with the new-style
  ``ErrorDetail`` — only that code/message/status contract is pinned here.

Trigger-route idiom: tests/test_error_handlers.py.
"""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from src.domain.errors import (
    CashboxBalanceNegativeError,
    CashboxDomainError,
    CashboxNameTakenError,
    CashboxNoChangeError,
    CashboxNotFoundError,
    CashboxOperationConflictError,
    CashboxRateLockedError,
    CashboxRequiredError,
    CashboxStaleError,
    CashboxUnavailableError,
    PaymentServiceUnavailableError,
)
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.main import create_app

# route suffix → (exception factory, expected status, ErrorCode)
_CASES: list[tuple[str, object, int, ErrorCode]] = [
    ("name-taken", lambda: CashboxNameTakenError("Выручка"), 409, ErrorCode.CASHBOX_NAME_CONFLICT),
    ("rate-locked", lambda: CashboxRateLockedError("cb-1"), 409, ErrorCode.CASHBOX_RATE_LOCKED),
    ("stale", lambda: CashboxStaleError("cb-1", 500), 409, ErrorCode.CASHBOX_STALE),
    (
        "operation-conflict",
        lambda: CashboxOperationConflictError("op-1"),
        409,
        ErrorCode.CASHBOX_OPERATION_CONFLICT,
    ),
    (
        "service-unavailable",
        lambda: PaymentServiceUnavailableError("rec-1"),
        409,
        ErrorCode.PAYMENT_SERVICE_UNAVAILABLE,
    ),
    ("not-found", lambda: CashboxNotFoundError("cb-1"), 404, ErrorCode.CASHBOX_NOT_FOUND),
    ("unavailable", lambda: CashboxUnavailableError("cb-1"), 422, ErrorCode.CASHBOX_UNAVAILABLE),
    ("required", lambda: CashboxRequiredError(), 422, ErrorCode.CASHBOX_REQUIRED),
    (
        "balance-negative",
        lambda: CashboxBalanceNegativeError("cb-1", 1000),
        422,
        ErrorCode.CASHBOX_BALANCE_NEGATIVE,
    ),
    ("no-change", lambda: CashboxNoChangeError(450), 422, ErrorCode.CASHBOX_NO_CHANGE),
]

_CASHBOX_CODES = [
    ErrorCode.CASHBOX_NAME_CONFLICT,
    ErrorCode.CASHBOX_RATE_LOCKED,
    ErrorCode.CASHBOX_STALE,
    ErrorCode.CASHBOX_OPERATION_CONFLICT,
    ErrorCode.PAYMENT_SERVICE_UNAVAILABLE,
    ErrorCode.CASHBOX_NOT_FOUND,
    ErrorCode.CASHBOX_UNAVAILABLE,
    ErrorCode.CASHBOX_REQUIRED,
    ErrorCode.CASHBOX_BALANCE_NEGATIVE,
    ErrorCode.CASHBOX_NO_CHANGE,
    ErrorCode.DB_BUSY,
]


@pytest.fixture(scope="module")
def _app_with_triggers():
    """The REAL app plus one trigger route per contract case."""
    app = create_app()

    for suffix, factory, _status, _code in _CASES:
        def _make_route(_factory=factory):
            async def _route():
                raise _factory()

            return _route

        app.get(f"/test/cashbox-error/{suffix}")(_make_route())

    def _db_busy():
        # The later OperationalError handler contract (Task 3 line 3):
        # plain HTTP 503, no domain exception, new-style ErrorDetail.
        raise HTTPException(
            503,
            ErrorDetail(
                code=ErrorCode.DB_BUSY.value,
                message=ERROR_MESSAGES[ErrorCode.DB_BUSY],
            ).model_dump(),
        )

    app.get("/test/cashbox-error/db-busy")(_db_busy)
    return app


@pytest.fixture(scope="module")
def _client(_app_with_triggers):
    return TestClient(_app_with_triggers)


# ─── Registry ────────────────────────────────────────────────────────────────


@pytest.mark.pure_unit
class TestCashboxErrorCodeRegistry:
    """The 11 codes exist with their Russian messages and statuses."""

    def test_all_eleven_codes_registered(self):
        for code in _CASHBOX_CODES:
            assert code in ERROR_MESSAGES, f"Missing ERROR_MESSAGES entry for {code.value}"

    def test_messages_are_spec_russian_texts(self):
        expected = {
            ErrorCode.CASHBOX_NAME_CONFLICT: "Касса с таким названием уже существует",
            ErrorCode.CASHBOX_RATE_LOCKED: (
                "Нельзя менять правило комиссии: по кассе уже были поступления"
            ),
            ErrorCode.CASHBOX_STALE: "Данные изменились, обновите страницу и повторите",
            ErrorCode.CASHBOX_OPERATION_CONFLICT: (
                "Операция с таким идентификатором уже проведена с другим содержимым"
            ),
            ErrorCode.PAYMENT_SERVICE_UNAVAILABLE: "Услуга записи недоступна — исправьте запись",
            ErrorCode.CASHBOX_NOT_FOUND: "Касса не найдена",
            ErrorCode.CASHBOX_UNAVAILABLE: "Касса недоступна для новых поступлений",
            ErrorCode.CASHBOX_REQUIRED: "Не указана касса",
            ErrorCode.CASHBOX_BALANCE_NEGATIVE: "Недостаточно средств в кассе",
            ErrorCode.CASHBOX_NO_CHANGE: "Остаток совпадает с целевым — нет изменений",
            ErrorCode.DB_BUSY: "База данных занята, попробуйте позже",
        }
        for code, message in expected.items():
            assert ERROR_MESSAGES[code] == message

    def test_every_domain_subclass_carries_code_and_status(self):
        """Each of the 10 exception classes carries its code + HTTP status."""
        for _suffix, factory, status, code in _CASES:
            exc = factory()
            assert isinstance(exc, CashboxDomainError)
            assert exc.code is code
            assert exc.status_code == status

    def test_db_busy_has_no_domain_exception(self):
        """DB_BUSY is contract-only here: no CashboxDomainError subclass."""
        subclasses = [
            cls
            for cls in CashboxDomainError.__subclasses__()
            if cls.code is ErrorCode.DB_BUSY
        ]
        assert subclasses == []


# ─── Handler contract ────────────────────────────────────────────────────────


class TestCashboxDomainExceptionHandler:
    """Raising a domain exception through a route yields the contract
    status + ErrorDetail with the code and the canonical Russian message."""

    @pytest.mark.parametrize(
        ("suffix", "expected_status", "expected_code"),
        [(suffix, status, code) for suffix, _factory, status, code in _CASES],
    )
    def test_domain_exception_yields_contract_envelope(
        self, _client, suffix, expected_status, expected_code
    ):
        resp = _client.get(f"/test/cashbox-error/{suffix}")
        assert resp.status_code == expected_status, resp.text
        assert resp.json()["detail"] == {
            "code": expected_code.value,
            "message": ERROR_MESSAGES[expected_code],
        }

    def test_db_busy_contract_503(self, _client):
        """The DB_BUSY response contract: 503 + ErrorDetail (built the way
        the future OperationalError handler will build it)."""
        resp = _client.get("/test/cashbox-error/db-busy")
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"] == {
            "code": ErrorCode.DB_BUSY.value,
            "message": ERROR_MESSAGES[ErrorCode.DB_BUSY],
        }
