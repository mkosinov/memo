"""GH #650 ring A — ``src/error_tracking.py`` (the Hawk/sentry wrapper): unit tests.

Spec §6 tests 1–5 + 13 (ring A) over the REAL ``init_from_env`` with stub
transports — the wrapper's fire-and-forget, scrubbing and sampling mechanics
are exercised through the installed sentry-sdk 3.0.1, not via spies:

1. ``test_hawk_down_does_not_break_initiate`` — a transport hanging on the
   HTTP send must not block the caller (fire-and-forget worker);
2. ``test_before_send_scrubs_phone_shapes`` — the ``before_send`` hook
   installed by ``init_from_env`` recursively erases Russian phone shapes
   from every nested string of the payload;
3. ``test_rate_limit_sampling_caps_burst`` — ≤ 20 ``callcheck-rate-limit``
   events per minute per process; the overflow is dropped SILENTLY
   (no event, no journal line);
4. ``test_bad_dsn_noop`` — a malformed DSN is a logged no-op, startup and
   captures keep working;
5. ``test_capture_writes_warning_log`` — every capture writes the
   ``memo.error_tracking`` warning line even WITHOUT a configured Hawk
   (the journal is the only witness then);
6. ``test_no_token_noop`` — no ``HAWK_DSN`` → init is a silent no-op and
   captures are harmless;
7. ``test_transport_error_swallowed`` — a throwing transport is swallowed
   by the wrapper with its own warning; stdout/stderr stay clean.

Spec: docs/specs/2026-11-29-error-tracking-hawk-650-design.md §5.1, §6
Domain rules: docs/domain-rules/auth.md «Методы авторизации клиента»
(masking discipline: masked phones must survive the scrub, raw ones must not)
"""

from __future__ import annotations

import logging
import threading
import time
from types import SimpleNamespace
from typing import Any

import pytest
import sentry_sdk
from sentry_sdk.transport import HttpTransport, Transport

from src.core.config import Settings

pytestmark = pytest.mark.pure_unit

_DSN = "https://probe-key@hawk.example.com/1"  # probe value, never a real secret
_MASKED = "+• ••• •••-45-67"  # the real mask_phone() shape (4 digits visible)
_IP_HASH = "a" * 64
_UNAVAILABLE_FINGERPRINT = "callcheck-initiate-unavailable"
_RATE_LIMIT_FINGERPRINT = "callcheck-rate-limit"

LOGGER_NAME = "memo.error_tracking"


def _settings(dsn: str | None) -> Settings:
    """A standalone Settings with/without HAWK_DSN (no .env interference)."""
    kwargs: dict[str, Any] = {"_env_file": None, "ENV": "testing"}
    if dsn is not None:
        kwargs["HAWK_DSN"] = dsn
    return Settings(**kwargs)


def _journal_warnings(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == LOGGER_NAME]


# ─── stub transports (the only SDK coupling the tests need) ───────────────────


class _CountingTransport(Transport):
    """Synchronous stub: records every event that survives the full pipeline
    (before_send included) — no worker thread, assertions are deterministic."""

    def __init__(self) -> None:
        super().__init__()
        self.events: list[dict[str, Any]] = []

    def capture_envelope(self, envelope: Any) -> None:
        for item in envelope.items:
            event = item.get_event()
            if event is not None:
                self.events.append(dict(event))


class _RaisingTransport(_CountingTransport):
    """The «Hawk is down» stub: the send itself blows up."""

    def capture_envelope(self, envelope: Any) -> None:
        raise RuntimeError("hawk transport is down")


class _BlockingHttpTransport(HttpTransport):
    """HttpTransport whose HTTP send hangs until the test releases it
    (the spec's «реальный init_from_env с транспортом-заглушкой,
    зависающей на отправке»)."""

    TIMEOUT = 5  # seconds; the base class declares it as int

    def __init__(self, options: dict[str, Any]) -> None:
        self.in_request = threading.Event()
        self.release = threading.Event()
        super().__init__(options)

    def _request(self, method: str, endpoint_type: Any, body: Any, headers: Any) -> Any:
        self.in_request.set()
        self.release.wait(timeout=5.0)
        return SimpleNamespace(status=200, headers={})


@pytest.fixture(autouse=True)
def _isolated_sdk():
    """Reset the global SDK client and the module state around every test —
    no leakage into the rest of the suite (the suite runs with ``-n auto``)."""
    from src import error_tracking

    error_tracking.reset()
    yield
    error_tracking.reset()


# ─── spec §6 test 1 ───────────────────────────────────────────────────────────


class TestHawkDownDoesNotBreakInitiate:
    def test_hawk_down_does_not_break_initiate(self) -> None:
        from src import error_tracking

        error_tracking.init_from_env(_settings(_DSN), transport=_BlockingHttpTransport)
        client_transport = sentry_sdk.get_client().transport
        assert isinstance(client_transport, _BlockingHttpTransport), "stub transport installed"

        start = time.monotonic()
        error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH)
        elapsed = time.monotonic() - start

        assert elapsed < 1.0, "capture blocked on the hung transport"
        # The send is in flight RIGHT NOW while the capture has returned —
        # fire-and-forget is proven by the mechanics, not by a spy.
        assert client_transport.in_request.wait(timeout=5.0)
        try:
            assert not client_transport.release.is_set()
        finally:
            client_transport.release.set()


# ─── spec §6 test 2 ───────────────────────────────────────────────────────────


class TestBeforeSendScrubs:
    def test_before_send_scrubs_phone_shapes(self) -> None:
        from src import error_tracking

        transport = _CountingTransport()
        error_tracking.init_from_env(_settings(_DSN), transport=transport)

        sentry_sdk.capture_message(
            "payload probe",
            level="info",
            extras={
                "plain": "+79991234567",
                "pretty": "8 (999) 123-45-67",
                "nested": {"list": ["8-999-123-45-67", {"deep": "+7 999 123 45 67"}]},
                "tuple": ("89991234567",),
                "masked_survives": _MASKED,
                "clean": "no phones here",
            },
        )

        assert len(transport.events) == 1
        blob = repr(transport.events[0])
        for raw in (
            "+79991234567",
            "8 (999) 123-45-67",
            "8-999-123-45-67",
            "+7 999 123 45 67",
            "89991234567",
        ):
            assert raw not in blob, f"raw phone shape survived: {raw}"
        assert "[phone]" in blob
        assert _MASKED in blob, "the masked form must not be destroyed by the scrub"

    def test_before_send_spares_hex_strings(self) -> None:
        """Hex strings (``ip_hash`` is the primary payload) survive the scrub
        even when they embed an 8-prefixed 11-digit run with hex neighbours —
        a digit run inside hex is NOT a phone (GH #650 review, iteration 2).
        """
        from src import error_tracking

        # 64-hex with the review's false-positive run «b6a853468734245e49f».
        ip_hash = "3f7a1c9e5b8d2f460a1bb6a853468734245e49fc4d5e6f7a8b9c0d1e2f3a4b56"
        assert len(ip_hash) == 64
        assert set(ip_hash) <= set("0123456789abcdef")
        hex_left_touch = "f89991234567"  # phone-shaped run, hex letter on ONE side

        transport = _CountingTransport()
        error_tracking.init_from_env(_settings(_DSN), transport=transport)

        sentry_sdk.capture_message(
            "hex probe",
            level="info",
            extras={"ip_hash": ip_hash, "hex_left_touch": hex_left_touch},
        )

        assert len(transport.events) == 1
        extras = transport.events[0]["extra"]
        assert extras["ip_hash"] == ip_hash, "the hash must survive unchanged"
        assert extras["hex_left_touch"] == hex_left_touch

    def test_before_send_drops_event_when_scrub_fails(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from src import error_tracking

        transport = _CountingTransport()
        error_tracking.init_from_env(_settings(_DSN), transport=transport)

        def boom(value: Any) -> Any:
            raise RuntimeError("scrub blew up")

        monkeypatch.setattr(error_tracking, "_scrub_payload", boom)
        error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH)
        assert transport.events == [], "a failed scrub must drop the event"


# ─── spec §6 test 3 ───────────────────────────────────────────────────────────


class TestRateLimitSampling:
    def test_rate_limit_sampling_caps_burst(self, caplog: pytest.LogCaptureFixture) -> None:
        from src import error_tracking

        transport = _CountingTransport()
        error_tracking.init_from_env(_settings(_DSN), transport=transport)

        with caplog.at_level(logging.WARNING, logger=LOGGER_NAME):
            for _ in range(50):
                error_tracking.capture_callcheck_rate_limit(_MASKED, _IP_HASH, "phone")

        assert len(transport.events) == 20, "≤ 20 events/min per process"
        logged = _journal_warnings(caplog)
        assert len(logged) == 20, "the overflow must be dropped SILENTLY (no journal line)"


# ─── spec §6 test 4 ───────────────────────────────────────────────────────────


class TestBadDsn:
    def test_bad_dsn_noop(self, caplog: pytest.LogCaptureFixture) -> None:
        from src import error_tracking

        # No transport stub here ON PURPOSE: the DSN is parsed when the SDK
        # builds its own transport, and a malformed DSN must raise BadDsn
        # inside init_from_env (an instance stub would bypass the parse).
        with caplog.at_level(logging.WARNING, logger=LOGGER_NAME):
            error_tracking.init_from_env(_settings("not-a-dsn"))

        warnings = _journal_warnings(caplog)
        assert len(warnings) == 1, "exactly one warning, no crash"
        assert "not-a-dsn" not in caplog.text, "the DSN value never reaches the log"
        assert not sentry_sdk.is_initialized()

        # Captures after a failed init are harmless no-ops (no active client).
        error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH)
        error_tracking.capture_callcheck_rate_limit(_MASKED, _IP_HASH, "phone")


# ─── spec §6 test 5 ───────────────────────────────────────────────────────────


class TestCaptureJournal:
    def test_capture_writes_warning_log(self, caplog: pytest.LogCaptureFixture) -> None:
        from src import error_tracking

        # NO Hawk configured: the server journal is the only witness.
        with caplog.at_level(logging.WARNING, logger=LOGGER_NAME):
            error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH, "global-cap")
            error_tracking.capture_callcheck_rate_limit(_MASKED, _IP_HASH, "phone")

        records = _journal_warnings(caplog)
        assert len(records) == 2
        assert all(r.levelno == logging.WARNING for r in records)
        blob = "\n".join(r.getMessage() for r in records)
        assert _MASKED in blob
        assert "global-cap" in blob
        assert "phone" in blob
        assert _UNAVAILABLE_FINGERPRINT in blob
        assert _RATE_LIMIT_FINGERPRINT in blob


# ─── spec §6 test 13 ──────────────────────────────────────────────────────────


class TestNoToken:
    def test_no_token_noop(self, caplog: pytest.LogCaptureFixture) -> None:
        from src import error_tracking

        with caplog.at_level(logging.WARNING, logger=LOGGER_NAME):
            error_tracking.init_from_env(_settings(None))  # must not raise, must not warn
            error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH)  # must not raise

        assert not sentry_sdk.is_initialized()
        warnings = _journal_warnings(caplog)
        assert len(warnings) == 1, "init was silent; only the capture's journal line"
        assert _UNAVAILABLE_FINGERPRINT in warnings[0].getMessage()


# ─── spec §6 test 1 supplement (§5.1 «глотание ошибок — явно») ────────────────


class TestTransportErrorSwallowed:
    def test_transport_error_swallowed(
        self, caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str]
    ) -> None:
        from src import error_tracking

        error_tracking.init_from_env(_settings(_DSN), transport=_RaisingTransport())

        with caplog.at_level(logging.WARNING, logger=LOGGER_NAME):
            error_tracking.capture_callcheck_unavailable(_MASKED, _IP_HASH)  # must not raise

        warnings = _journal_warnings(caplog)
        assert warnings, "the journal line is written even on a failed send"
        assert any("swallow" in r.getMessage().lower() for r in warnings), (
            "the SDK failure itself must be swallowed with the wrapper's own warning"
        )
        captured = capsys.readouterr()
        assert captured.out == "", "the SDK must not print to stdout"
        assert captured.err == "", "the SDK must not print to stderr"
