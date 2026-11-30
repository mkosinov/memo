"""Callcheck in-memory flow state (#593 Task 3 initiate gates + Task 4
status debounce).

The initiate-flow rate state the Task 2 store deliberately does not own
(«Rate gates are NOT here — they are initiate-flow state (Task 3)»).
Mechanics mirror ``otp_send_gate`` (``src/auth/service.py`` — fixed
15-minute windows anchored at the first counted event, no background
job), with the #593 §Гейты numbers:

- 5 initiates per phone / 15 min;
- 20 per client IP / 15 min;
- at most 5 DISTINCT phones per IP / 15 min (a repeat initiate to an
  already-seen phone does not grow the set);
- a GLOBAL ceiling — 100 initiates / 15 min per process — tripping it
  answers fail-closed 503 (NOT a per-caller 429): it cuts
  wallet-driven IP rotation, so the caller must see an availability
  failure, not a personal lockout.

Registration happens ONLY on provider success (spec §Эндпоинты — the
deliberate deviation from ``otp_service.issue``, where the send is
counted before the transport call): a refused/failed initiate consumes
nothing. THE #649 EXCEPTION (:func:`register_call_phone_rejected`): a
provider refusal on a CONCRETE number (the sms.ru ``add`` 202) already
cost a paid round-trip and is charged to the PER-IP counter as a failed
attempt — otherwise an anonymous caller could hammer the wallet with
attempts the gates never see. The windows are SEPARATE from the OTP
counters — same numbers, own budget per method.

Task 4 adds the STATUS-side state — the provider-poll debounce (spec
§Эндпоинты: one provider ``status`` call per phone per 3-s window; no
numeric gate — the poll volume is bounded by the check window itself,
5 min / 3 s ≈ ≤100 calls per check, and the window tail is never cut).

In-memory single-process store (spec risk №7, the OTP assumption).
Numbers are code-owned constants («пересмотр константы — кодом»).

Spec: docs/specs/2026-11-11-auth-callcheck-design.md §Гейты, §Эндпоинты
Domain rules: docs/domain-rules/auth.md «Методы авторизации клиента (#593)»
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import cast

from fastapi import HTTPException

from src.auth.callcheck import hash_ip
from src.auth.scope import mask_phone
from src.auth.service import AuthService
from src.error_tracking import (
    capture_callcheck_rate_limit,
    capture_callcheck_unavailable,
)
from src.errors import ErrorCode, ErrorDetail
from src.util.utc import utc_now

#: One window for every wire here (the OTP 15-minute value).
CALL_INITIATE_WINDOW = timedelta(minutes=15)

CALL_PHONE_THRESHOLD = 5
CALL_IP_THRESHOLD = 20
CALL_DISTINCT_PHONES_PER_IP = 5

#: The global per-process ceiling (spec §Гейты): at the background of
#: ~tens of logins/month this is a 100x headroom. Tripping it is an
#: availability failure (503), not a caller lockout.
CALL_INITIATE_GLOBAL_CAP = 100

#: The provider-poll debounce window (spec §Эндпоинты): at most ONE
#: provider ``status`` call per phone per window. NOT a numeric gate —
#: there is no 429 and no budget; a debounced poll simply skips the
#: provider (answered from the local state). The frontend polls ~4 s,
#: so the debounce only bites hammering.
CALL_STATUS_DEBOUNCE = timedelta(seconds=3)

# Module-level counter store: key → (count, window start). The count
# resets whenever a registration arrives after the previous window
# expired (the ``_FAILURE_COUNTERS`` mechanics).
_COUNTERS: dict[str, tuple[int, datetime]] = {}

# Distinct-phone tracker per IP: ip → (phones seen, window start). A set,
# not a count — the limit is «не более 5 разных номеров на один IP».
_PHONES_PER_IP: dict[str, tuple[set[str], datetime]] = {}

# The single global window: (count, window start); None until the first
# registration anchors the window.
_GLOBAL: tuple[int, datetime] | None = None

# Status-debounce registry: phone → the last ALLOWED provider-poll
# attempt. A best-effort in-memory map (single process, risk №7): it
# bounds provider traffic, not correctness.
_STATUS_DEBOUNCE: dict[str, datetime] = {}


def _prune(now: datetime) -> None:
    """Drop counter entries whose window expired (called on each access)."""
    expired = [k for k, (_, started) in _COUNTERS.items() if now - started >= CALL_INITIATE_WINDOW]
    for key in expired:
        del _COUNTERS[key]
    expired_ips = [
        k for k, (_, started) in _PHONES_PER_IP.items() if now - started >= CALL_INITIATE_WINDOW
    ]
    for key in expired_ips:
        del _PHONES_PER_IP[key]


def _bump(key: str, now: datetime) -> None:
    """Count one event; restart the window if the previous one expired."""
    entry = _COUNTERS.get(key)
    if entry is None or now - entry[1] >= CALL_INITIATE_WINDOW:
        _COUNTERS[key] = (1, now)
        return
    _COUNTERS[key] = (entry[0] + 1, entry[1])


def _threshold_for(key: str) -> int:
    """``call:ip:`` keys gate at 20, phone keys at 5."""
    return CALL_IP_THRESHOLD if key.startswith("call:ip:") else CALL_PHONE_THRESHOLD


def _counter_exception(key: str, now: datetime) -> HTTPException | None:
    """429 (with Retry-After) when ``key``'s counter is at/over threshold."""
    entry = _COUNTERS.get(key)
    if entry is None:
        return None
    count, started = entry
    if count < _threshold_for(key):
        return None
    if now - started >= CALL_INITIATE_WINDOW:
        return None  # stale window — does not block
    remaining = max(1, int((CALL_INITIATE_WINDOW - (now - started)).total_seconds()))
    return AuthService._locked_out(retry_after=remaining)


def _phones_exception(phone: str, client_ip: str, now: datetime) -> HTTPException | None:
    """429 when this initiate would add a 6th distinct phone for the IP.

    The limit is on the COUNT of distinct numbers — a repeat initiate to
    an already-seen phone does not grow the set and stays governed by
    the 5/phone and 20/IP wires.
    """
    entry = _PHONES_PER_IP.get(client_ip)
    if entry is None:
        return None
    phones, started = entry
    if phone in phones or len(phones) < CALL_DISTINCT_PHONES_PER_IP:
        return None
    if now - started >= CALL_INITIATE_WINDOW:
        return None  # stale window — does not block
    remaining = max(1, int((CALL_INITIATE_WINDOW - (now - started)).total_seconds()))
    return AuthService._locked_out(retry_after=remaining)


def _global_exception(now: datetime) -> HTTPException | None:
    """503 fail-closed when the per-process ceiling is tripped.

    Not a 429: the ceiling defends the provider wallet against IP
    rotation — the individual caller did nothing wrong, so the answer is
    the availability code (the same shape the off-transport initiate
    gives), never a personal lockout.
    """
    if _GLOBAL is None:
        return None
    count, started = _GLOBAL
    if count < CALL_INITIATE_GLOBAL_CAP:
        return None
    if now - started >= CALL_INITIATE_WINDOW:
        return None  # stale window — does not block
    return HTTPException(
        status_code=503,
        detail=ErrorDetail(
            code=ErrorCode.NOTIFICATION_TRANSPORT_UNAVAILABLE,
            message="Вход временно недоступен",
        ).model_dump(),
    )


def call_initiate_gate(phone: str, client_ip: str) -> HTTPException | None:
    """Pre-work gate for a callcheck initiate (#593 §Гейты).

    Spec order: phone wire, IP wire, distinct-phones wire, global
    ceiling. Returns the 429/503 to raise, or None when allowed.

    A refusal captures its Hawk event HERE (GH #650 §5.3) — the gates
    are the only place the tripped wire's identity is known (the shared
    ``AuthService._locked_out`` 429 builder cannot tell a callcheck
    wire from an OTP one). The capture arguments are impersonal:
    ``mask_phone`` / ``hash_ip`` — never the raw values.
    """
    now = utc_now()
    _prune(now)
    # ``phone`` is the caller-validated canonical string, so the mask is
    # never None — the narrowing cast mirrors ``callcheck_login`` usage.
    masked = cast("str", mask_phone(phone))
    ip_hash = hash_ip(client_ip)
    for key, gate_name in (
        (f"call_send:phone:{phone}", "phone"),
        (f"call:ip:{client_ip}", "ip"),
    ):
        exc = _counter_exception(key, now)
        if exc is not None:
            capture_callcheck_rate_limit(masked, ip_hash, gate_name)
            return exc
    exc = _phones_exception(phone, client_ip, now)
    if exc is not None:
        capture_callcheck_rate_limit(masked, ip_hash, "distinct-phones")
        return exc
    ceiling = _global_exception(now)
    if ceiling is not None:
        # Fail-closed 503 — an availability failure, not a caller lockout:
        # the same event class as the router's off-transport/provider mapping.
        capture_callcheck_unavailable(masked, ip_hash, "global-cap")
        return ceiling
    return None


def register_call_initiate(phone: str, client_ip: str) -> None:
    """Count one PERFORMED initiate on every window.

    Called only after the provider accepted the check AND the row
    transaction committed — a provider failure or a failed write must
    not consume any budget (spec §Эндпоинты).
    """
    global _GLOBAL
    now = utc_now()
    _bump(f"call_send:phone:{phone}", now)
    _bump(f"call:ip:{client_ip}", now)

    entry = _PHONES_PER_IP.get(client_ip)
    if entry is None or now - entry[1] >= CALL_INITIATE_WINDOW:
        _PHONES_PER_IP[client_ip] = ({phone}, now)
    else:
        entry[0].add(phone)

    if _GLOBAL is None or now - _GLOBAL[1] >= CALL_INITIATE_WINDOW:
        _GLOBAL = (1, now)
    else:
        _GLOBAL = (_GLOBAL[0] + 1, _GLOBAL[1])


def register_call_phone_rejected(phone: str, client_ip: str) -> None:
    """#649: count ONE provider-refused initiate on the PER-IP wire —
    like a failed attempt.

    The sms.ru ``add`` answered 202 «номер указан неверно» for a number
    that passed local validation: the round-trip to the provider
    happened and was paid for, so an anonymous caller must not get it
    for free (otherwise the gates only ever see accepted checks and the
    wallet can be hammered with never-registered attempts). ONLY the
    per-IP counter consumes — the spec's formulation: the phone wire
    stays success-only (a refused number is a different key anyway and
    must not block the corrected retry), the global ceiling stays
    success-only («checks accepted»), and the distinct-phones set
    tracks checks, not refusals.
    """
    _bump(f"call:ip:{client_ip}", utc_now())


def call_status_debounce_allows(phone: str) -> bool:
    """True when a provider ``status`` call for this phone may run now.

    The Task 4 status-flow debounce (spec §Эндпоинты): at most one
    provider poll per phone per ``CALL_STATUS_DEBOUNCE`` window. The
    attempt is registered the moment it is allowed — failed provider
    calls count too (the debounce bounds ATTEMPTS, so a failing provider
    is not hammered either). TTL-cleaned on access (entries older than
    the window are dropped; the map cannot grow with dead phones).
    """
    now = utc_now()
    expired = [p for p, at in _STATUS_DEBOUNCE.items() if now - at >= CALL_STATUS_DEBOUNCE]
    for p in expired:
        del _STATUS_DEBOUNCE[p]

    last = _STATUS_DEBOUNCE.get(phone)
    if last is not None and now - last < CALL_STATUS_DEBOUNCE:
        return False
    _STATUS_DEBOUNCE[phone] = now
    return True
