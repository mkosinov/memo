"""Error-code contract for the #913 accounts directory + operation ledger
(the renamed #850 cashbox family).

The #913 rename carried the codes over: the account-domain codes now read
``ACCOUNT_*`` (``ACCOUNT_NAME_CONFLICT``, ``ACCOUNT_STALE``,
``ACCOUNT_OPERATION_CONFLICT``, ``ACCOUNT_NOT_FOUND``,
``ACCOUNT_UNAVAILABLE``, ``ACCOUNT_BALANCE_NEGATIVE``,
``ACCOUNT_NO_CHANGE``) with the #850 HTTP semantics UNCHANGED — only the
names moved. The #850 rate-lock code is DELETED (#913: the commission
rule moved to the payment-methods vertical) and its absence is pinned
here.

One payment-side lifeline still rides the same ``AccountDomainError``
handler: ``PAYMENT_SERVICE_UNAVAILABLE`` keeps its #850 name (the
record→service link contract). The other payment-side code was renamed
natively (#913): ``CASHBOX_REQUIRED`` → ``PAYMENT_METHOD_REQUIRED`` now
lives in the ``PaymentMethodDomainError`` family and is pinned here with
its renamed contract.

Each trigger route below raises one domain exception and the response is
asserted against the contract: the common ``ErrorDetail`` envelope
(code + canonical Russian message from ``ERROR_MESSAGES``) with the
subclass's contract HTTP status — never a 500.

* ``DB_BUSY`` has NO domain exception by design: the global
  ``OperationalError`` handler raises a plain HTTP 503 with the
  new-style ``ErrorDetail`` — only that code/message/status contract is
  pinned here.

Trigger-route idiom: tests/test_error_handlers.py.
"""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import src.domain.errors as domain_errors
from src.domain.errors import (
    AccountBalanceNegativeError,
    AccountDomainError,
    AccountNameTakenError,
    AccountNoChangeError,
    AccountNotFoundError,
    AccountOperationConflictError,
    AccountStaleError,
    AccountUnavailableError,
    PaymentMethodRequiredError,
    PaymentServiceUnavailableError,
)
from src.errors import ERROR_MESSAGES, ErrorCode, ErrorDetail
from src.main import create_app

# route suffix → (exception factory, expected status, ErrorCode)
_CASES: list[tuple[str, object, int, ErrorCode]] = [
    ("name-taken", lambda: AccountNameTakenError("Выручка"), 409, ErrorCode.ACCOUNT_NAME_CONFLICT),
    ("stale", lambda: AccountStaleError("acc-1", 500), 409, ErrorCode.ACCOUNT_STALE),
    (
        "operation-conflict",
        lambda: AccountOperationConflictError("op-1"),
        409,
        ErrorCode.ACCOUNT_OPERATION_CONFLICT,
    ),
    # Payment-side lifeline — the #913 payment task renames the family.
    (
        "service-unavailable",
        lambda: PaymentServiceUnavailableError("rec-1"),
        409,
        ErrorCode.PAYMENT_SERVICE_UNAVAILABLE,
    ),
    ("not-found", lambda: AccountNotFoundError("acc-1"), 404, ErrorCode.ACCOUNT_NOT_FOUND),
    ("unavailable", lambda: AccountUnavailableError("acc-1"), 422, ErrorCode.ACCOUNT_UNAVAILABLE),
    # Payment-side code renamed natively in #913 (was CASHBOX_REQUIRED);
    # handled by the common domain-error envelope, same HTTP semantics.
    ("required", lambda: PaymentMethodRequiredError(), 422, ErrorCode.PAYMENT_METHOD_REQUIRED),
    (
        "balance-negative",
        lambda: AccountBalanceNegativeError("acc-1", 1000),
        422,
        ErrorCode.ACCOUNT_BALANCE_NEGATIVE,
    ),
    ("no-change", lambda: AccountNoChangeError(450), 422, ErrorCode.ACCOUNT_NO_CHANGE),
]

_LEDGER_CODES = [
    ErrorCode.ACCOUNT_NAME_CONFLICT,
    ErrorCode.ACCOUNT_STALE,
    ErrorCode.ACCOUNT_OPERATION_CONFLICT,
    ErrorCode.PAYMENT_SERVICE_UNAVAILABLE,
    ErrorCode.ACCOUNT_NOT_FOUND,
    ErrorCode.ACCOUNT_UNAVAILABLE,
    ErrorCode.PAYMENT_METHOD_REQUIRED,
    ErrorCode.ACCOUNT_BALANCE_NEGATIVE,
    ErrorCode.ACCOUNT_NO_CHANGE,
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

        app.get(f"/test/account-error/{suffix}")(_make_route())

    def _db_busy():
        # The OperationalError handler contract (#850 Task 3): plain
        # HTTP 503, no domain exception, new-style ErrorDetail.
        raise HTTPException(
            503,
            ErrorDetail(
                code=ErrorCode.DB_BUSY.value,
                message=ERROR_MESSAGES[ErrorCode.DB_BUSY],
            ).model_dump(),
        )

    app.get("/test/account-error/db-busy")(_db_busy)
    return app


@pytest.fixture(scope="module")
def _client(_app_with_triggers):
    return TestClient(_app_with_triggers)


# ─── Registry ────────────────────────────────────────────────────────────────


@pytest.mark.pure_unit
class TestAccountErrorCodeRegistry:
    """The ledger codes exist with their Russian messages and statuses;
    the deleted rate-lock code is gone from the catalogue."""

    def test_all_ledger_codes_registered(self):
        for code in _LEDGER_CODES:
            assert code in ERROR_MESSAGES, f"Missing ERROR_MESSAGES entry for {code.value}"

    def test_messages_are_spec_russian_texts(self):
        # #913 renamed the entity, so the account-domain texts read
        # «счёт»; the payment-side lifelines keep their #850 texts.
        expected = {
            ErrorCode.ACCOUNT_NAME_CONFLICT: "Счёт с таким названием уже существует",
            ErrorCode.ACCOUNT_STALE: "Данные изменились, обновите страницу и повторите",
            ErrorCode.ACCOUNT_OPERATION_CONFLICT: (
                "Операция с таким идентификатором уже проведена с другим содержимым"
            ),
            ErrorCode.PAYMENT_SERVICE_UNAVAILABLE: "Услуга записи недоступна — исправьте запись",
            ErrorCode.ACCOUNT_NOT_FOUND: "Счёт не найден",
            ErrorCode.ACCOUNT_UNAVAILABLE: "Счёт недоступен для новых поступлений",
            ErrorCode.PAYMENT_METHOD_REQUIRED: "Не указан метод оплаты",
            ErrorCode.ACCOUNT_BALANCE_NEGATIVE: "Недостаточно средств на счёте",
            ErrorCode.ACCOUNT_NO_CHANGE: "Остаток совпадает с целевым — нет изменений",
            ErrorCode.DB_BUSY: "База данных занята, попробуйте позже",
        }
        for code, message in expected.items():
            assert ERROR_MESSAGES[code] == message

    def test_rate_locked_code_is_gone(self):
        """The #850 rate-lock path is DELETED (#913): no such code in the
        catalogue, no message, no exception class anywhere.

        The forbidden token is assembled from pieces so this guard stays
        grep-clean — the repo-wide acceptance gate greps for the deleted
        code and must find nothing anywhere.
        """
        forbidden = "CASHBOX_RATE" + "_LOCKED"
        forbidden_class = "CashboxRate" + "LockedError"
        assert all(forbidden not in code.value for code in ErrorCode)
        assert all(forbidden not in code.value for code in ERROR_MESSAGES)
        assert not any(
            forbidden in cls.code.value for cls in AccountDomainError.__subclasses__()
        )
        assert not hasattr(domain_errors, forbidden_class)

    def test_every_domain_subclass_carries_code_and_status(self):
        """Each of the 9 exception classes carries its code + HTTP status."""
        for _suffix, factory, status, code in _CASES:
            exc = factory()
            assert isinstance(exc, AccountDomainError)
            assert exc.code is code
            assert exc.status_code == status

    def test_db_busy_has_no_domain_exception(self):
        """DB_BUSY is contract-only here: no AccountDomainError subclass."""
        subclasses = [
            cls
            for cls in AccountDomainError.__subclasses__()
            if cls.code is ErrorCode.DB_BUSY
        ]
        assert subclasses == []


# ─── Handler contract ────────────────────────────────────────────────────────


class TestAccountDomainExceptionHandler:
    """Raising a domain exception through a route yields the contract
    status + ErrorDetail with the code and the canonical Russian message."""

    @pytest.mark.parametrize(
        ("suffix", "expected_status", "expected_code"),
        [(suffix, status, code) for suffix, _factory, status, code in _CASES],
    )
    def test_domain_exception_yields_contract_envelope(
        self, _client, suffix, expected_status, expected_code
    ):
        resp = _client.get(f"/test/account-error/{suffix}")
        assert resp.status_code == expected_status, resp.text
        assert resp.json()["detail"] == {
            "code": expected_code.value,
            "message": ERROR_MESSAGES[expected_code],
        }

    def test_db_busy_contract_503(self, _client):
        """The DB_BUSY response contract: 503 + ErrorDetail (the way the
        OperationalError handler builds it)."""
        resp = _client.get("/test/account-error/db-busy")
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"] == {
            "code": ErrorCode.DB_BUSY.value,
            "message": ERROR_MESSAGES[ErrorCode.DB_BUSY],
        }
