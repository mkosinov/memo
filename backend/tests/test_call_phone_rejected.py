"""GH #649 — the sms.ru phone-refusal transport outcome (``add`` 202).

The provider refused a number that PASSED local validation (the sms.ru
``add`` overall code 202 «номер указан неверно»). The transport surfaces
it as the distinct ``CallcheckPhoneRejectedError`` seam subclass; this
file pins the HTTP contract and the budget rule (spec lines 215–226):

- the initiate answers 422 ``PHONE_INVALID`` — the SAME error code the
  validation screen already shows (a typo and a provider refusal land
  on one client screen), not the 503 transport family; nothing is
  written (no ``auth_calls`` row, no journal);
- the per-IP gate counter consumes the attempt LIKE A FAILED ATTEMPT
  (the same ``call:ip:`` wire the gate consults): a refusal cost a paid
  round-trip — an anonymous caller must not be able to hammer the
  provider wallet with never-registered attempts;
- afterwards the standard gate behaviour refuses the next attempt: at
  the per-IP threshold the gate answers 429 ``AUTH_LOCKED_OUT`` BEFORE
  the provider (the counter was charged by refusals alone).

The generic transport failure stays budget-free (503, nothing counted —
the deliberate #593 deviation); only the concrete-number refusal pays.

Spec: docs/memo-full-spec.md (Транспорт sms.ru, 202 → 422 + per-IP учёт)
Domain rules: docs/domain-rules/auth.md «Методы авторизации клиента»
"""

from __future__ import annotations

import pytest

from src.auth.callcheck_gates import CALL_IP_THRESHOLD
from src.auth.callcheck_provider import (
    CALLCHECK_WINDOW_SECONDS,
    CallcheckPhoneRejectedError,
    CallcheckProviderError,
    CallcheckStatus,
    CheckCreated,
)
from src.errors import ErrorCode
from tests.conftest import query_db

pytestmark = pytest.mark.api

PHONE = "+79995552255"
STUB_CALL_PHONE = "+78005553535"
INITIATE_URL = "/api/v1/auth/call/initiate"


@pytest.fixture(autouse=True)
def _clear_call_gates():
    """Isolate the module-level in-memory gate state between tests."""
    from src.auth import callcheck_gates as gates

    gates._COUNTERS.clear()
    gates._PHONES_PER_IP.clear()
    gates._GLOBAL = None
    yield
    gates._COUNTERS.clear()
    gates._PHONES_PER_IP.clear()
    gates._GLOBAL = None


class RejectingProvider:
    """Every ``create`` is the sms.ru phone refusal (#649) — the seam
    subclass, exactly what :class:`SmsRuClient` raises on code 202."""

    def __init__(self) -> None:
        self.create_calls: list[tuple[str, str | None]] = []

    async def create(self, phone: str, ip: str | None) -> CheckCreated:
        self.create_calls.append((phone, ip))
        raise CallcheckPhoneRejectedError(
            "sms.ru callcheck add failed: provider code 202"
        )

    async def status(self, check_id: str) -> CallcheckStatus:
        return CallcheckStatus.WAITING


class HealthyProvider:
    """The accepting transport — for the post-refusal gate check."""

    def __init__(self) -> None:
        self.create_calls: list[tuple[str, str | None]] = []

    async def create(self, phone: str, ip: str | None) -> CheckCreated:
        self.create_calls.append((phone, ip))
        return CheckCreated(
            check_id=f"check-{len(self.create_calls):03d}",
            call_phone=STUB_CALL_PHONE,
            window_seconds=CALLCHECK_WINDOW_SECONDS,
        )

    async def status(self, check_id: str) -> CallcheckStatus:
        return CallcheckStatus.WAITING


def _use_transport(monkeypatch: pytest.MonkeyPatch, provider) -> None:
    from src.usecases import callcheck_login

    monkeypatch.setattr(
        callcheck_login, "get_callcheck_transport", lambda: provider
    )


def _per_ip_counter() -> dict[str, int]:
    """The per-IP wire of the gate store — the seam the gate tests use."""
    from src.auth import callcheck_gates as gates

    return {
        key: entry[0]
        for key, entry in gates._COUNTERS.items()
        if key.startswith("call:ip:")
    }


def _rows(table: str) -> list[dict]:
    return query_db(f"SELECT * FROM {table} WHERE phone = '{PHONE}'")


class TestPhoneRefusalMapping:
    def test_refusal_422_phone_invalid_nothing_written(
        self, api_client, monkeypatch
    ) -> None:
        """202 from the provider → 422 ``PHONE_INVALID`` (the code the
        initiate error screen already shows), no rows, no journal."""
        _use_transport(monkeypatch, RejectingProvider())

        resp = api_client.post(INITIATE_URL, json={"phone": PHONE})

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PHONE_INVALID.value
        assert _rows("auth_calls") == [], "no check row on a refusal"
        assert _rows("auth_call_attempts") == [], "no journal row"


class TestPhoneRefusalBudget:
    def test_refusal_consumes_per_ip_budget(
        self, api_client, monkeypatch
    ) -> None:
        """One refusal = one failed attempt on the PER-IP wire — the
        same counter the gate consults. The phone wire and the global
        ceiling stay success-only (the spec names the per-IP counter)."""
        _use_transport(monkeypatch, RejectingProvider())
        from src.auth import callcheck_gates as gates

        assert api_client.post(INITIATE_URL, json={"phone": PHONE}).status_code == 422

        per_ip = _per_ip_counter()
        assert len(per_ip) == 1, "exactly the one per-IP counter"
        assert next(iter(per_ip.values())) == 1, "one refusal, one count"
        assert not any(
            key.startswith("call_send:phone:") for key in gates._COUNTERS
        ), "the phone wire stays success-only"
        assert gates._GLOBAL is None, "the ceiling stays success-only"

    def test_refusals_exhaust_budget_gate_refuses_next_attempt(
        self, api_client, monkeypatch
    ) -> None:
        """After the per-IP threshold of REFUSALS the standard gate
        behaviour answers 429 BEFORE the provider — the next attempt
        (even a perfectly valid number on a healthy transport) is
        refused without a provider round-trip."""
        rejecting = RejectingProvider()
        _use_transport(monkeypatch, rejecting)
        for _ in range(CALL_IP_THRESHOLD):
            assert (
                api_client.post(INITIATE_URL, json={"phone": PHONE}).status_code
                == 422
            )
        assert len(rejecting.create_calls) == CALL_IP_THRESHOLD

        healthy = HealthyProvider()
        _use_transport(monkeypatch, healthy)
        resp = api_client.post(INITIATE_URL, json={"phone": PHONE})

        assert resp.status_code == 429, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert "retry-after" in {h.lower() for h in resp.headers}
        assert healthy.create_calls == [], "the gate fires before the provider"

    def test_generic_transport_failure_stays_budget_free(
        self, api_client, monkeypatch
    ) -> None:
        """The 503 family (generic provider error) still consumes
        NOTHING — only the concrete-number refusal pays (#649)."""
        class FailingProvider:
            async def create(self, phone: str, ip: str | None) -> CheckCreated:
                raise CallcheckProviderError(
                    "sms.ru callcheck add failed: HTTP 502"
                )

            async def status(self, check_id: str) -> CallcheckStatus:
                return CallcheckStatus.WAITING

        _use_transport(monkeypatch, FailingProvider())
        assert api_client.post(INITIATE_URL, json={"phone": PHONE}).status_code == 503
        assert _per_ip_counter() == {}, "a generic failure is not counted"
