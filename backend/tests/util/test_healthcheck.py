"""GH #818 (spec §3.3) — the compose healthcheck entry in ``src/util``:
the freshness verdict of :func:`check_heartbeat` against a canned fake
reader (fresh within the TTL window, missing/stale/malformed key → a
reason, transport failure raises THROUGH) and the ``main`` CLI contract
(exit codes 0/1/2, one secret-free stderr line, quiet stdout, the
settings-URL gate) — no real Redis, the heartbeat test-contour fake
pattern."""

from __future__ import annotations

import time

import pytest
from pydantic import SecretStr

from src.core.config import settings
from src.util import healthcheck
from src.util.healthcheck import (
    EXIT_HEALTHY,
    EXIT_UNHEALTHY,
    EXIT_USAGE,
    USAGE_LINE,
    check_heartbeat,
    main,
)
from src.util.heartbeat import HEARTBEAT_TTL_SECONDS, heartbeat_key

pytestmark = pytest.mark.pure_unit

_NOW = 1_700_000_000.0


class _FakeReader:
    """Stand-in for the Redis client the healthcheck reads through:
    answers every ``get`` with a canned value (``str | None``) or raises
    a canned error (a transport outage) — records the key it was asked
    about (the ticker test's recording-client pattern)."""

    def __init__(self, value: str | None = None, error: Exception | None = None) -> None:
        self.asked_keys: list[str] = []
        self._value = value
        self._error = error

    def get(self, name: str) -> str | None:
        self.asked_keys.append(name)
        if self._error is not None:
            raise self._error
        return self._value


class TestCheckHeartbeat:
    def test_fresh_value_is_healthy(self) -> None:
        client = _FakeReader(value=str(int(_NOW)))
        assert check_heartbeat(client, "worker", now=_NOW) is None

    def test_beat_within_the_ttl_window_is_healthy(self) -> None:
        client = _FakeReader(value=str(int(_NOW - 5)))
        assert check_heartbeat(client, "relay", now=_NOW) is None

    def test_reads_the_heartbeat_key_of_the_name(self) -> None:
        client = _FakeReader(value=None)
        check_heartbeat(client, "dispatcher", now=_NOW)
        assert client.asked_keys == [heartbeat_key("dispatcher")]

    def test_missing_key_is_unhealthy(self) -> None:
        client = _FakeReader(value=None)
        reason = check_heartbeat(client, "worker", now=_NOW)
        assert reason is not None and "missing" in reason

    def test_value_older_than_ttl_is_stale(self) -> None:
        client = _FakeReader(value=str(int(_NOW - HEARTBEAT_TTL_SECONDS - 1)))
        reason = check_heartbeat(client, "worker", now=_NOW)
        assert reason is not None and "stale" in reason

    def test_age_exactly_the_ttl_is_still_fresh(self) -> None:
        """The boundary rides the same ``>`` the TTL window uses: a beat
        at exactly the window edge has not yet exceeded it."""
        client = _FakeReader(value=str(int(_NOW - HEARTBEAT_TTL_SECONDS)))
        assert check_heartbeat(client, "worker", now=_NOW) is None

    def test_non_integer_value_is_unhealthy(self) -> None:
        """A key written by anything but the ticker — fail-closed."""
        client = _FakeReader(value="not-a-timestamp")
        reason = check_heartbeat(client, "worker", now=_NOW)
        assert reason is not None and "malformed" in reason

    def test_transport_failure_raises_through(self) -> None:
        """Redis errors are never muted into a verdict: the caller (the
        CLI or a future reuse) sees the outage as an exception."""
        client = _FakeReader(error=ConnectionError("redis down"))
        with pytest.raises(ConnectionError):
            check_heartbeat(client, "worker", now=_NOW)


@pytest.fixture
def configured_url(monkeypatch: pytest.MonkeyPatch) -> None:
    """A non-empty settings URL — the healthcheck never dials it (the
    client is faked below); it only must not read as "not configured"."""
    monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://healthcheck-test"))


def _fake_dial(monkeypatch: pytest.MonkeyPatch, client: _FakeReader) -> None:
    """Swap the client construction for the fake: the same seam the real
    ``heartbeat_client`` occupies in :func:`main`."""
    monkeypatch.setattr(healthcheck, "heartbeat_client", lambda url: client)


class TestMain:
    def test_fresh_key_exits_zero_and_is_quiet(
        self,
        configured_url: None,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        _fake_dial(monkeypatch, _FakeReader(value=str(int(time.time()))))
        assert main(["worker"]) == EXIT_HEALTHY
        captured = capsys.readouterr()
        assert captured.out == ""  # quiet on success — stdout empty
        assert captured.err == ""

    def test_missing_key_exits_nonzero_with_one_line(
        self,
        configured_url: None,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        _fake_dial(monkeypatch, _FakeReader(value=None))
        assert main(["worker"]) == EXIT_UNHEALTHY
        err = capsys.readouterr().err
        assert err.count("\n") == 1
        assert "missing" in err

    def test_stale_key_exits_nonzero(
        self, configured_url: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        stale = str(int(time.time() - HEARTBEAT_TTL_SECONDS - 1))
        _fake_dial(monkeypatch, _FakeReader(value=stale))
        assert main(["worker"]) == EXIT_UNHEALTHY

    def test_unreachable_redis_exits_nonzero(
        self,
        configured_url: None,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        _fake_dial(monkeypatch, _FakeReader(error=ConnectionError("redis down")))
        assert main(["worker"]) == EXIT_UNHEALTHY
        err = capsys.readouterr().err
        assert "unavailable" in err
        assert "redis down" not in err  # the raw exception text never leaks
        assert "healthcheck-test" not in err  # the URL value never leaks

    def test_malformed_url_collapses_into_the_unavailable_line(
        self,
        configured_url: None,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        def _bad_dial(url: str) -> object:
            raise ValueError(f"bad url: {url}")

        monkeypatch.setattr(healthcheck, "heartbeat_client", _bad_dial)
        assert main(["worker"]) == EXIT_UNHEALTHY
        err = capsys.readouterr().err
        assert err.count("\n") == 1 and "unavailable" in err
        assert "healthcheck-test" not in err

    def test_empty_url_is_not_configured(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr(""))
        assert main(["worker"]) == EXIT_UNHEALTHY
        err = capsys.readouterr().err
        assert "not configured" in err
        assert err.count("\n") == 1


class TestMainUsage:
    def test_no_arguments_is_a_usage_error(self, capsys: pytest.CaptureFixture[str]) -> None:
        assert main([]) == EXIT_USAGE
        assert capsys.readouterr().err.strip() == USAGE_LINE

    def test_extra_arguments_is_a_usage_error(self, capsys: pytest.CaptureFixture[str]) -> None:
        assert main(["worker", "relay"]) == EXIT_USAGE
        assert capsys.readouterr().err.strip() == USAGE_LINE

    def test_blank_name_is_a_usage_error(self, capsys: pytest.CaptureFixture[str]) -> None:
        assert main(["   "]) == EXIT_USAGE
        assert capsys.readouterr().err.strip() == USAGE_LINE


def test_usage_line_names_the_module_invocation() -> None:
    """The usage line carries the exact command compose runs — an
    operator copies it straight from the stderr of a failed probe."""
    assert "python -m src.util.healthcheck" in USAGE_LINE
    assert "<name>" in USAGE_LINE


def test_exit_codes_are_the_documented_contract() -> None:
    assert EXIT_HEALTHY == 0
    assert EXIT_UNHEALTHY == 1
    assert EXIT_USAGE == 2
