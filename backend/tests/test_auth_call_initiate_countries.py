"""GH #649 — ``POST /api/v1/auth/call/initiate``: the 9 dictionary countries.

ENDPOINT-level coverage (TestClient + stub provider) of the generalized
initiate contract (spec «Бэкенд: initiate принимает все 9 стран», §Тесты
backend bullets):

- a canonical E.164 number of EACH of the 9 dictionary countries is
  accepted with the SAME 202 success shape as the RF cases;
- non-canonical formatting variants of the SAME number (spaces,
  parentheses, missing «+», trunk «8») answer 422 ``PHONE_INVALID``
  BEFORE the gates and the provider — the one-key invariant: one string
  = one ``auth_calls`` row = one gate counter = one account;
- out-of-dictionary numbers (``+124…`` — the spec's example) and
  garbage → 422 ``PHONE_INVALID``, provider never reached;
- KZ ``+7701…`` and RU ``+7999…`` are BOTH accepted — the countries
  share the ``+7`` calling code, the ISO region is derived from the
  number itself, never from the calling code;
- the gates are country-blind: a non-RF number (+375…) exhausts the
  same 5-initiate / 15-min wire as an RF one (RF gate cases mirrored
  onto BY; the mixed-country distinct-phones case pins the string
  keying), and the provider-refusal budget charge (sms.ru ``add`` 202 →
  422 + per-IP count) works for a BY number too — at the endpoint
  level; the unit-level mapping lives in ``test_call_phone_rejected.py``
  and the dictionary mirror in ``test_domain_phone_canonical.py``
  (deliberately NOT duplicated here).

Spec: docs/specs/2026-11-29-shared-phone-package-649-design.md
Domain rules: docs/domain-rules/auth.md «Методы авторизации клиента»
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from src.auth.callcheck_gates import CALL_IP_THRESHOLD
from src.auth.callcheck_provider import (
    CALLCHECK_WINDOW_SECONDS,
    CallcheckPhoneRejectedError,
    CallcheckStatus,
    CheckCreated,
)
from src.domain.phones import PHONE_COUNTRY_ISO_CODES
from src.errors import ErrorCode
from src.util.utc import utc_now
from tests.conftest import query_db

pytestmark = pytest.mark.api

STUB_CALL_PHONE = "+78005553535"
INITIATE_URL = "/api/v1/auth/call/initiate"

HEX_DIGITS = set("0123456789abcdef")

# One VALID canonical E.164 number per dictionary country (phonenumbers
# metadata — the same literals the domain-level suite verified). The
# table MUST cover exactly the 9 dictionary codes — pinned by
# ``test_table_covers_exactly_the_dictionary`` below.
CANONICAL_PER_COUNTRY: list[tuple[str, str]] = [
    ("RU", "+79123456789"),
    ("BY", "+375294911911"),
    ("DE", "+4915123456789"),
    ("KZ", "+77710009998"),
    ("LV", "+37121234567"),
    ("LT", "+37061234567"),
    ("PL", "+48512345678"),
    ("UA", "+380501234567"),
    ("EE", "+37251234567"),
]

# The scope's BY example: the canonical string and its pretty/paren/
# trunk/missing-«+» variants of the SAME number (all must 422).
BY_CANONICAL = "+375291234567"
RU_PHONE = "+79995552255"


# ─── fixtures / helpers ────────────────────────────────────────────────────────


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


class StubCallcheckProvider:
    """Recording stand-in for the provider seam (the initiate-suite stub).

    ``create_calls`` captures the (phone, ip) hand-offs so tests can
    assert the provider was (or was not) reached.
    """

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


@pytest.fixture
def stub_provider(monkeypatch: pytest.MonkeyPatch) -> StubCallcheckProvider:
    """A healthy provider stub swapped in at the usecase seam."""
    from src.usecases import callcheck_login

    stub = StubCallcheckProvider()
    monkeypatch.setattr(callcheck_login, "get_callcheck_transport", lambda: stub)
    return stub


def _use_transport(monkeypatch: pytest.MonkeyPatch, provider) -> None:
    from src.usecases import callcheck_login

    monkeypatch.setattr(callcheck_login, "get_callcheck_transport", lambda: provider)


def _initiate(client, phone: str):
    return client.post(INITIATE_URL, json={"phone": phone})


def _call_rows(phone: str) -> list[dict]:
    return query_db(f"SELECT * FROM auth_calls WHERE phone = '{phone}'")


def _attempt_rows(phone: str) -> list[dict]:
    return query_db(f"SELECT * FROM auth_call_attempts WHERE phone = '{phone}'")


def _per_ip_counts() -> dict[str, int]:
    """The per-IP wire of the gate store — the seam the refusal budget uses."""
    from src.auth import callcheck_gates as gates

    return {
        key: entry[0]
        for key, entry in gates._COUNTERS.items()
        if key.startswith("call:ip:")
    }


# ─── the 9 dictionary countries: canonical initiate 202, same shape ───────────


class TestDictionaryCountriesAccepted:
    def test_table_covers_exactly_the_dictionary(self) -> None:
        """The endpoint table drives from the whole dictionary: the 9
        codes, in order, no extras and no dupes."""
        isos = [iso for iso, _ in CANONICAL_PER_COUNTRY]
        assert len(CANONICAL_PER_COUNTRY) == 9
        assert isos == list(PHONE_COUNTRY_ISO_CODES)

    @pytest.mark.parametrize(("iso", "phone"), CANONICAL_PER_COUNTRY)
    def test_canonical_initiate_202_same_shape(
        self, api_client, stub_provider, iso: str, phone: str
    ) -> None:
        resp = _initiate(api_client, phone)
        assert resp.status_code == 202, resp.text

        body = resp.json()
        handle = body["handle"]
        assert len(handle) == 32
        assert set(handle) <= HEX_DIGITS
        # The service number the client calls back stays «+7…» (provider
        # property — independent of the client's country).
        assert body["call"]["phone"] == STUB_CALL_PHONE
        assert body["call"]["phone"].startswith("+7")

        # One row keyed by the canonical string of that country.
        rows = _call_rows(phone)
        assert len(rows) == 1
        assert rows[0]["handle_hash"] is not None
        assert rows[0]["provider_check_id"] == "check-001"
        assert rows[0]["call_phone"] == STUB_CALL_PHONE
        assert len(_attempt_rows(phone)) == 1

    def test_by_expires_at_is_add_moment_plus_window(
        self, api_client, stub_provider
    ) -> None:
        before = utc_now()
        resp = _initiate(api_client, BY_CANONICAL)
        after = utc_now()
        assert resp.status_code == 202, resp.text

        parsed = datetime.fromisoformat(resp.json()["call"]["expires_at"])
        assert (
            before + timedelta(seconds=CALLCHECK_WINDOW_SECONDS)
            <= parsed
            <= after + timedelta(seconds=CALLCHECK_WINDOW_SECONDS)
        ), f"expires_at must be add moment + {CALLCHECK_WINDOW_SECONDS}s"

    def test_by_edge_whitespace_trimmed_accepted(
        self, api_client, stub_provider
    ) -> None:
        """The account-phone trim tolerance generalized with #649: edge
        whitespace only — the canonical string inside."""
        resp = _initiate(api_client, f" {BY_CANONICAL} ")
        assert resp.status_code == 202, resp.text
        assert len(_call_rows(BY_CANONICAL)) == 1


# ─── KZ/RU share «+7»: both accepted, keyed by the number ─────────────────────


class TestSharedCallingCodeSeven:
    def test_kz_and_ru_seven_both_accepted(self, api_client, stub_provider) -> None:
        kz, ru = "+77011234567", RU_PHONE
        assert _initiate(api_client, kz).status_code == 202
        assert _initiate(api_client, ru).status_code == 202

        # Separate live rows — the ISO region (KZ vs RU) is derived from
        # the number itself; the shared calling code never merges keys.
        assert len(_call_rows(kz)) == 1
        assert len(_call_rows(ru)) == 1
        assert stub_provider.create_calls == [(kz, None), (ru, None)]


# ─── non-canonical variants of the SAME number → 422 before provider ──────────


class TestNonCanonicalFormsRejected:
    @pytest.mark.parametrize(
        "phone",
        [
            "+375 29 123 45 67",  # BY, pretty spaces — the scope's example
            "+375(29)123-45-67",  # BY, parentheses + dashes
            "375291234567",  # calling code without «+»
            "80291234567",  # BY trunk «8» form
            "+7 999 555-22-55",  # RU, pretty spaces
            "+7(999)555-22-55",  # RU, parentheses
            "79995552255",  # RU calling code without «+»
        ],
    )
    def test_non_canonical_variant_422_before_provider(
        self, api_client, stub_provider, phone: str
    ) -> None:
        resp = _initiate(api_client, phone)
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PHONE_INVALID.value
        assert stub_provider.create_calls == [], "422 fires before the provider"
        assert _call_rows(BY_CANONICAL) == []
        assert _call_rows(RU_PHONE) == []
        assert _attempt_rows(BY_CANONICAL) == []


# ─── out-of-dictionary numbers and garbage → 422 before provider ──────────────


class TestOutOfDictionaryAndGarbageRejected:
    @pytest.mark.parametrize(
        "phone",
        [
            "+12451234567",  # NANP (+1) — the spec's «+124…» example
            "+447911123456",  # GB — parseable, not in the dictionary
            "not-a-phone",  # garbage
            "12345",  # digits only, no country code
            "",  # empty
            "   ",  # whitespace only
        ],
    )
    def test_out_of_dictionary_or_garbage_422_before_provider(
        self, api_client, stub_provider, phone: str
    ) -> None:
        resp = _initiate(api_client, phone)
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PHONE_INVALID.value
        assert stub_provider.create_calls == [], "422 fires before the provider"
        assert _call_rows(phone) == []


# ─── gates are country-blind: the RF cases mirrored onto BY ───────────────────


class TestGatesCountryIndependent:
    def test_sixth_by_per_phone_429_same_wire_as_rf(
        self, api_client, stub_provider
    ) -> None:
        """The RF 5/phone gate case mirrored onto +375…: the sixth
        initiate inside the same 15-min window answers 429 with
        Retry-After bounded by the window — no RF exception."""
        for _ in range(5):
            assert _initiate(api_client, BY_CANONICAL).status_code == 202
        resp = _initiate(api_client, BY_CANONICAL)
        assert resp.status_code == 429, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        retry_after = int(resp.headers["retry-after"])
        assert 0 < retry_after <= 15 * 60, "the 15-min window governs the wire"
        # The refused request created nothing extra.
        assert len(_call_rows(BY_CANONICAL)) == 1
        assert len(_attempt_rows(BY_CANONICAL)) == 5

    def test_mixed_country_distinct_phones_per_ip_429(
        self, api_client, stub_provider
    ) -> None:
        """5 distinct phones mixing RF and BY exhaust the distinct-phones
        wire of ONE IP — the counters are keyed by the phone STRING, the
        country never resets or splits a budget."""
        mixed = ["+79995560001", BY_CANONICAL, "+79995560003", "+375294911911", "+79995560005"]
        for phone in mixed:
            assert _initiate(api_client, phone).status_code == 202
        resp = _initiate(api_client, "+375294911912")
        assert resp.status_code == 429, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value


# ─── provider refusal 202 on a BY number: 422 + per-IP budget (endpoint) ──────


class TestProviderRefusalBy:
    def test_by_refusal_422_nothing_written(self, api_client, monkeypatch) -> None:
        """sms.ru refused a locally-valid BY number (``add`` 202) → 422
        ``PHONE_INVALID``, no rows, no journal; the seam receives the
        canonical string with «+» (stripping is transport-internal)."""
        rejecting = RejectingProvider()
        _use_transport(monkeypatch, rejecting)

        resp = _initiate(api_client, BY_CANONICAL)

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.PHONE_INVALID.value
        assert rejecting.create_calls == [(BY_CANONICAL, None)]
        assert _call_rows(BY_CANONICAL) == []
        assert _attempt_rows(BY_CANONICAL) == []

    def test_by_refusal_charges_per_ip_next_attempt_limited(
        self, api_client, monkeypatch
    ) -> None:
        """Refusals alone fill the per-IP wire; at the threshold the
        standard gate answers 429 BEFORE the provider — even a perfectly
        valid number on a healthy transport."""
        rejecting = RejectingProvider()
        _use_transport(monkeypatch, rejecting)
        for _ in range(CALL_IP_THRESHOLD):
            assert _initiate(api_client, BY_CANONICAL).status_code == 422

        per_ip = _per_ip_counts()
        assert len(per_ip) == 1 and next(iter(per_ip.values())) == CALL_IP_THRESHOLD
        assert _call_rows(BY_CANONICAL) == [], "refusals wrote nothing"

        healthy = StubCallcheckProvider()
        _use_transport(monkeypatch, healthy)
        resp = _initiate(api_client, BY_CANONICAL)
        assert resp.status_code == 429, resp.text
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert healthy.create_calls == [], "the gate fires before the provider"
