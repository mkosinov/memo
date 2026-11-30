"""Smoke gate for the Sentry-compatible Hawk gateway (GH #650).

Sends 3 test events to Hawk (hawk-tracker.ru) via ``sentry-sdk`` and checks
that the HTTP transport actually delivered them (2xx). Events:

* A1/A2 — level=warning, ONE fingerprint ``memo-hawk-smoke-650-G``
  (must land in ONE dashboard issue — grouping check);
* C — level=error, separate fingerprint ``memo-hawk-smoke-650-C``.

All events carry tags ``smoke=<ISO-8601 UTC run timestamp>`` and
``memo_smoke=650``.

The SDK is initialized WITHOUT auto-capture: no default/auto-enabling
integrations, no stacktrace attachment, no session tracking. Options were
verified against the installed sentry-sdk 3.0.1 by introspection
(``sentry_sdk.consts.DEFAULT_OPTIONS``): ``send_default_pii`` and
``http_transport_options`` do NOT exist in this build (unknown kwarg ->
TypeError), and PII is not sent anyway. The HTTP request timeout is set by
subclassing ``HttpTransport`` with ``TIMEOUT`` (in 3.x it is a class
attribute; ``http_transport_options`` does not exist).

Exit codes: 0 — all 3 events delivered; 1 — delivery not confirmed
(gateway unreachable/rejected) or the SDK raised; 2 — no ``HAWK_DSN``.

Owner run (from ``backend/``; the DSN is never stored in the repo)::

    HAWK_DSN=<owner's dsn> uv run python scripts/hawk_smoke.py

Local check without a real DSN::

    uv run python scripts/hawk_smoke.py          # exit 2, hint
    HAWK_DSN='http://x@127.0.0.1:9/1' uv run python scripts/hawk_smoke.py
                                                 # exit 1, unreachable

The final stdout is the owner's checklist: how many issues the dashboard
shows (2 = fingerprints honoured, 3 = NOT honoured) and which level
(warning/error) produced a Telegram alert from @hawkso_bot.
"""

from __future__ import annotations

import os
import sys
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

import sentry_sdk
from sentry_sdk import HttpTransport

TRANSPORT_TIMEOUT_SECONDS = 5.0
FLUSH_TIMEOUT_SECONDS = 30.0  # >= 3 events x 5s transport timeout each

# (label, message, level, fingerprint). A1 and A2 share fingerprint G.
SMOKE_EVENTS: list[tuple[str, str, str, list[str]]] = [
    (
        "A1",
        "Hawk smoke test #650 — A1 (warning, fingerprint G)",
        "warning",
        ["memo-hawk-smoke-650-G"],
    ),
    (
        "A2",
        "Hawk smoke test #650 — A2 (warning, different text, SAME fingerprint G "
        "— must be grouped with A1)",
        "warning",
        ["memo-hawk-smoke-650-G"],
    ),
    (
        "C",
        "Hawk smoke test #650 — C (error, separate fingerprint)",
        "error",
        ["memo-hawk-smoke-650-C"],
    ),
]


class SmokeHttpTransport(HttpTransport):
    """HttpTransport with a short timeout and delivery counters.

    ``_request`` is the single HTTP choke point of this SDK build:
    delegate to the base implementation and record the outcome
    (2xx = delivered). Delivery must be counted explicitly: in 3.x
    network errors inside the worker thread are swallowed by
    ``capture_internal_exceptions`` and are invisible from outside.
    """

    TIMEOUT = TRANSPORT_TIMEOUT_SECONDS

    def __init__(self, options: dict[str, Any]) -> None:
        self.delivered = 0
        self.failed = 0
        super().__init__(options)

    def _request(self, method: str, endpoint_type: Any, body: Any, headers: Any) -> Any:
        try:
            response = super()._request(method, endpoint_type, body, headers)
        except Exception:
            self.failed += 1
            raise
        status = getattr(response, "status", 0)
        if isinstance(status, int) and 200 <= status < 300:
            self.delivered += 1
        else:
            self.failed += 1
        return response


def redact_dsn(dsn: str) -> str:
    """DSN for logs: scheme + host only; key and project id are never printed."""
    parts = urlsplit(dsn)
    return f"{parts.scheme}://***@{parts.hostname or '?'}"


def main() -> int:
    dsn = os.environ.get("HAWK_DSN", "").strip()
    if not dsn:
        print(
            "HAWK_DSN is not set — export the owner's Hawk DSN "
            "(Sentry-compatible) and re-run; nothing was sent.",
            file=sys.stderr,
        )
        return 2

    print(f"Hawk smoke test #650 -> {redact_dsn(dsn)}")
    try:
        sentry_sdk.init(
            dsn=dsn,
            default_integrations=False,
            auto_enabling_integrations=False,
            attach_stacktrace=False,
            auto_session_tracking=False,
            environment="hawk-smoke",
            transport=SmokeHttpTransport,  # 3.x: the class is instantiated by the SDK
        )
        # Keep the instance: client.close() below nulls client.transport.
        transport = sentry_sdk.get_client().transport

        stamp = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        tags = {"smoke": stamp, "memo_smoke": "650"}
        event_ids: dict[str, str | None] = {}
        for label, message, level, fingerprint in SMOKE_EVENTS:
            event_ids[label] = sentry_sdk.capture_message(
                message, level=level, fingerprint=fingerprint, tags=tags
            )
        print("captured event ids:")
        for label, event_id in event_ids.items():
            print(f"  {label}: {event_id}")

        sentry_sdk.flush(timeout=FLUSH_TIMEOUT_SECONDS)
        sentry_sdk.get_client().close()
    except Exception as exc:  # one-line report, never a traceback
        print(f"Hawk smoke FAILED: {type(exc).__name__}: {exc}")
        return 1

    delivered = getattr(transport, "delivered", 0)
    failed = getattr(transport, "failed", 0)
    if delivered < len(SMOKE_EVENTS) or failed > 0:
        print(
            f"Hawk smoke FAILED: delivered={delivered}, failed={failed} "
            f"({len(SMOKE_EVENTS)} events expected as 2xx) — gateway "
            f"unreachable or rejected events."
        )
        return 1

    print(f"OK: all {len(SMOKE_EVENTS)} events delivered to the Hawk gateway.")
    print("Owner checklist:")
    print("  1) dashboard must show exactly 2 issues: [A1 + A2] and [C];")
    print("  2) 3 separate issues -> fingerprint grouping is NOT honoured;")
    print(
        "  3) check @hawkso_bot Telegram alerts: which of the issues "
        "(warning [A1 + A2] and/or error [C]) alerted."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
