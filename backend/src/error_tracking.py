"""Hawk error tracking wrapper (GH #650, spec §5.1).

The ONE module that imports the Sentry SDK: a fire-and-forget bridge from
the callcheck-initiate failure path (GH #593) to the «Hawk» tracker
(Sentry-compatible gateway, hawk-tracker.ru). Everything is explicit:

- ``init_from_env(settings)`` — early entry-point init (``src/main.py``,
  BEFORE the app is created). No ``HAWK_DSN`` → silent no-op; a malformed
  DSN → warning + no-op (startup never breaks). Auto-capture is OFF
  (no default/auto-enabling integrations, no stacktrace attachment, no
  session tracking): events are born ONLY from the explicit captures below
  (spec §5.4 — the «initiate path only» boundary is technical, not honour-based).
- ``capture_callcheck_unavailable`` / ``capture_callcheck_rate_limit`` —
  wrappers over ``capture_message`` with CONSTANT titles (Hawk groups by
  title, errata §7 п.4), per-class fingerprints, level ``error``, tags
  ``gate``/``environment`` and an impersonal context only
  (``masked_phone`` + ``ip_hash`` — no raw phone/IP parameters exist here).
- Every capture writes a ``memo.error_tracking`` warning line (owner's
  decision 29.11 «логирование должно работать»): without a configured Hawk
  the journal is the only witness of the failures.
- Rate-limit sampling: ≤ 20 ``callcheck-rate-limit`` events per minute per
  process (anti quota-burn, spec §5.1); the overflow is dropped silently —
  no event, no journal line.
- ``before_send`` scrub — the second masking layer: Russian phone shapes
  are recursively erased from every nested payload string; a failing scrub
  drops the event (never a raw phone leaves the process).
- Swallowing is explicit (spec §5.1): ANY exception from an SDK call is
  caught by the wrapper and logged as a warning of its own; the SDK's
  internal output channel (``sentry_sdk.errors`` logger → stderr handler)
  is neutralized at init, so nothing prints to the console streams.

sentry-sdk 3.0.1 API facts (verified by introspection + the Task 2 smoke,
``scripts/hawk_smoke.py``): ``send_default_pii``/``http_transport_options``
do NOT exist in this build (PII is off by default); ``default_integrations=False``
also disables auto-enabling integrations; transport timeouts belong to the
``HttpTransport.TIMEOUT`` class attribute.

Spec: docs/specs/2026-11-29-error-tracking-hawk-650-design.md §5.1, §5.3
Domain rules: docs/domain-rules/auth.md «Методы авторизации клиента»
"""

from __future__ import annotations

import logging
import re
import threading
import time
from collections import deque
from typing import TYPE_CHECKING, Any, cast

import sentry_sdk

if TYPE_CHECKING:
    from sentry_sdk._types import Event, Hint
    from sentry_sdk.transport import Transport

    from src.core.config import Settings

logger = logging.getLogger("memo.error_tracking")

# Constant per event class — the Hawk grouping key (never interpolate the
# phone/gate into the title).
UNAVAILABLE_MESSAGE = "Запуск проверки звонком недоступен"
RATE_LIMIT_MESSAGE = "Упор в рейт-лимит при запуске проверки звонком"

UNAVAILABLE_FINGERPRINT = "callcheck-initiate-unavailable"
RATE_LIMIT_FINGERPRINT = "callcheck-rate-limit"

# Sampling cap (spec §5.1): repeats the per-IP rate-limit gate of 20/15 min
# as a per-process anti quota-burn bound of 20/min.
RATE_LIMIT_SAMPLE_MAX = 20
RATE_LIMIT_WINDOW_SECONDS = 60.0

_PHONE_PLACEHOLDER = "[phone]"
# Russian phone shapes: ``+7XXXXXXXXXX`` / ``8XXXXXXXXXX`` with optional
# spaces, dashes and parentheses between the digit groups. Masked phones
# (``+• ••• •••-45-67``) have < 10 digits and never match. The hex-boundary
# lookarounds keep digit runs INSIDE hex strings (``ip_hash`` is 64-hex)
# intact: an 8-prefixed 11-digit run with hex neighbours is not a phone
# (GH #650 review, iteration 2).
_PHONE_PATTERN = re.compile(
    r"(?<![0-9a-fA-F])(?:\+7|8)[\s\-()]*(?:\d[\s\-()]*){10}(?![0-9a-fA-F])"
)

_rate_limit_lock = threading.Lock()
_rate_limit_stamps: deque[float] = deque()

# Tag value for the environment; "development" repeats the Settings default
# for captures made before any init (only tests can reach that state).
_environment = "development"


# ─── init ─────────────────────────────────────────────────────────────────────


def init_from_env(
    settings: Settings,
    *,
    transport: Transport | type[Transport] | None = None,
) -> None:
    """Initialize the SDK from ``settings.HAWK_DSN`` (call once, early).

    The optional ``transport`` hook exists for tests only: a stub transport
    (class or instance) is passed straight to ``sentry_sdk.init`` so the
    real init path is exercised without any network. In production it stays
    ``None`` (the SDK builds its default background transport).
    """
    global _environment

    raw_dsn = settings.HAWK_DSN.get_secret_value().strip() if settings.HAWK_DSN else ""
    if not raw_dsn:
        # Disabled by design (optional feature): a silent no-op, no warnings.
        return

    try:
        sentry_sdk.init(
            dsn=raw_dsn,
            # Auto-capture OFF (spec §5.1/§5.4): no Starlette/FastAPI/system
            # hooks — events are born only from the explicit captures.
            default_integrations=False,
            auto_enabling_integrations=False,
            attach_stacktrace=False,
            auto_session_tracking=False,
            environment=settings.ENV,
            before_send=_scrub_before_send,
            transport=transport,
        )
    except Exception:
        # A malformed/foreign DSN → logged no-op; startup never breaks.
        # The SecretStr value itself is never interpolated into the message.
        logger.warning("Hawk init failed — error tracking disabled (check HAWK_DSN)")
        return
    finally:
        _neutralize_sdk_output()

    _environment = settings.ENV


def reset() -> None:
    """Tear the SDK down and clear the module state (test isolation)."""
    global _environment

    client = sentry_sdk.get_client()
    try:
        client.close()
    except Exception:
        logger.warning("sentry client close failed — error swallowed")
    sentry_sdk.get_global_scope().set_client(None)
    _environment = "development"
    with _rate_limit_lock:
        _rate_limit_stamps.clear()


def _neutralize_sdk_output() -> None:
    """Silence the SDK's own error channel (spec §5.1 «нейтрализация печати
    SDK»): in 3.0.1 internal SDK errors go to the ``sentry_sdk.errors``
    logger, which ``sentry_sdk.debug.configure_logger()`` arms with a
    stderr ``StreamHandler`` on (re)init. The failures of interest are
    swallowed by this wrapper with its own warnings instead.
    """
    sdk_logger = logging.getLogger("sentry_sdk.errors")
    sdk_logger.handlers.clear()
    sdk_logger.propagate = False


# ─── captures ─────────────────────────────────────────────────────────────────


def capture_callcheck_unavailable(masked_phone: str, ip_hash: str, gate: str | None = None) -> None:
    """«Сервис лежит» (503): no transport / provider error / global cap
    (``gate="global-cap"``). Not sampled: a real outage must always alert."""
    _capture(
        message=UNAVAILABLE_MESSAGE,
        fingerprint=UNAVAILABLE_FINGERPRINT,
        masked_phone=masked_phone,
        ip_hash=ip_hash,
        gate=gate,
    )


def capture_callcheck_rate_limit(masked_phone: str, ip_hash: str, gate: str) -> None:
    """«Упор в рейт-лимит» (429): ``gate`` is the exhausted gate
    (``phone`` | ``ip`` | ``distinct-phones``). Sampled: ≤ 20/min per
    process, the overflow is dropped silently (no event, no journal line)."""
    if not _allow_rate_limit_sample(time.monotonic()):
        return
    _capture(
        message=RATE_LIMIT_MESSAGE,
        fingerprint=RATE_LIMIT_FINGERPRINT,
        masked_phone=masked_phone,
        ip_hash=ip_hash,
        gate=gate,
    )


def _allow_rate_limit_sample(now: float) -> bool:
    """Sliding 60s window over monotonic timestamps, thread-safe."""
    with _rate_limit_lock:
        window_start = now - RATE_LIMIT_WINDOW_SECONDS
        while _rate_limit_stamps and _rate_limit_stamps[0] <= window_start:
            _rate_limit_stamps.popleft()
        if len(_rate_limit_stamps) >= RATE_LIMIT_SAMPLE_MAX:
            return False
        _rate_limit_stamps.append(now)
        return True


def _capture(
    message: str,
    fingerprint: str,
    masked_phone: str,
    ip_hash: str,
    gate: str | None,
) -> None:
    """One capture = journal warning line + a fire-and-forget SDK event.

    The journal line is written by EVERY capture (even without a configured
    Hawk). Any SDK failure is swallowed with a second warning — the caller
    never sees an exception, and nothing prints to the console streams.
    """
    logger.warning("%s: phone=%s ip_hash=%s gate=%s", fingerprint, masked_phone, ip_hash, gate)

    tags: dict[str, str] = {"environment": _environment}
    if gate:
        tags["gate"] = gate

    try:
        sentry_sdk.capture_message(
            message,  # constant per class — the Hawk grouping key
            level="error",
            fingerprint=[fingerprint],
            tags=tags,
            extras={"masked_phone": masked_phone, "ip_hash": ip_hash},
        )
    except Exception:
        logger.warning("sentry capture failed for %s — error swallowed", fingerprint)


# ─── before_send: the second masking layer (spec §5.1) ────────────────────────


def _scrub_before_send(event: Event, hint: Hint) -> Event | None:
    """Recursively erase phone shapes from the payload; a failing scrub
    drops the event (the sentry hook contract: return ``None``)."""
    try:
        scrubbed = _scrub_payload(event)
    except Exception:
        return None
    return cast("Event", scrubbed) if isinstance(scrubbed, dict) else None


def _scrub_payload(value: Any) -> Any:
    """Copy ``value`` with every phone-shaped substring replaced.

    Recursion covers dict keys and values, lists and tuples; everything
    non-string is returned as is. A regex bug on the wrapper side would
    raise here — and drop the event in ``_scrub_before_send`` — rather
    than ship a raw phone (the layer is a safety net by design).
    """
    if isinstance(value, str):
        return _PHONE_PATTERN.sub(_PHONE_PLACEHOLDER, value)
    if isinstance(value, dict):
        return {_scrub_payload(k): _scrub_payload(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub_payload(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_scrub_payload(item) for item in value)
    return value
