"""AuthService — login / logout / resolve / change-password + login
throttling — GH #247 §3.4 (+ #262 change-password, #348 null-guard).

Two-tier brute-force throttle (spec §2.11 + §3.4):

* **DB-backed per-user ladder** (§2.11, user G2 decision) — the state lives
  on the ``users`` row (``failed_login_attempts`` / ``lock_level`` /
  ``locked_until``) so it survives restarts and is admin-resettable via
  sqladmin: 3 failures → 15-minute lock; after expiry 3 more → 1-hour
  lock; 3 more → hard lock until an administrator clears the fields. A
  locked account is rejected **even with the correct password**; timed
  locks carry ``Retry-After``, the hard lock does not (only an admin
  clears it). A successful login resets the ladder (the hard lock is the
  only state nothing but the admin clears).
* **In-memory secondary counters** (§3.4) — module-level
  ``dict[key, (count, window_start)]`` with a fixed 15-minute window
  anchored at the first failure of the run: ``"phone:<phone>"`` threshold
  5 (covers unknown phones, which have no users row to carry the ladder)
  and ``"ip:<ip>"`` threshold 20 (slows credential stuffing across many
  accounts). Single-process runtime by design (#239-verified). Requests
  rejected early — a locked account (ladder) or a tripped IP gate —
  raise BEFORE any counter is bumped; every attempt that reaches the
  verify and fails bumps BOTH counters (a phone-counter rejection still
  feeds the IP trip wire — that is what makes it work across sprayed
  phones). A successful login clears only that phone's counter; the IP
  counter is never cleared by a success (one valid account must not
  reset an in-progress spray from the same IP). Expired entries are
  pruned on every login, so the store cannot grow without bound.

  #348 extension (spec §5): the public password-setup routes share the
  same per-IP counter — invalid-token attempts count toward the same
  20/15-min trip wire (``register_ip_failure``), and a tripped IP is
  pre-gated before any work (``ip_failure_gate``).

  #499 extension (spec §4.1): OTP send/verify limits reuse this store
  and its fixed-window mechanics — see the §4.1 section below.

Passwordless accounts (#348 spec §4): ``password_hash`` NULL means the
password is not set yet. Login of such an account follows the
unknown-phone branch exactly — dummy-hash verify (timing parity; a
distinct timing or status would leak that the account exists without a
password), the ORDINARY 401 ``AUTH_INVALID_CREDENTIALS``, both
in-memory counters bumped — but the ladder is NOT fed (no per-account
secret exists to brute-force; «лестницу учётки не кормить»).

Login rotates the session: any token presented in the request is deleted
before the new session row is created (OWASP session-id rotation on
privilege change), and expired rows for the user are cleaned up
opportunistically.

Timing parity: an unknown phone runs the Argon2 verify against
``DUMMY_HASH`` anyway, so both branches take similar time — unknown phone
and wrong password are indistinguishable (no user enumeration).

Commit discipline: failure paths COMMIT the ladder mutation before
raising — ``get_db_session`` rolls back on exception, and losing the
increment would let brute-force reset the ladder by crashing requests.
``@transactional`` is deliberately NOT used here (it skips the commit on
the exception path, and auth is not an events-emitting entity).

Spec: docs/specs/2026-09-08-auth-design.md §2.2, §2.11, §3.4;
docs/specs/2026-09-27-user-accounts-348-design.md §4, §5
Domain rules: docs/domain-rules/auth.md (Sessions)
"""

from __future__ import annotations

from datetime import datetime, timedelta
from functools import lru_cache
from typing import TYPE_CHECKING, Any, cast

from fastapi import HTTPException
from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy import update as sa_update

from src.auth.passwords import (
    DUMMY_HASH,
    hash_password,
    validate_password,
    verify_password,
)
from src.auth.permissions import ROLE_PERMISSIONS, AuthedUser
from src.auth.session import (
    EXTENSION_THROTTLE,
    IDLE_WINDOW,
    Session,
    SessionAudience,
    new_session,
)
from src.domain.phone_digits import to_national_digits
from src.errors import ErrorCode, ErrorDetail
from src.models.client import Client
from src.models.staff import Staff
from src.models.user import User
from src.util.utc import utc_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

# ─── §3.4 in-memory secondary throttle ─────────────────────────────────────────

FAILURE_WINDOW = timedelta(minutes=15)
PHONE_FAILURE_THRESHOLD = 5
IP_FAILURE_THRESHOLD = 20

# Module-level counter store: key → (failure count, window start). The
# count resets whenever a failure arrives after the previous window
# expired (a fixed 15-minute window anchored at the first failure of the
# run, no background job).
_FAILURE_COUNTERS: dict[str, tuple[int, datetime]] = {}

# §2.11 ladder: failures per rung, and the lock each rung imposes.
_LADDER_RUNG_FAILURES = 3
_LADDER_LOCKS: dict[int, timedelta | None] = {
    1: timedelta(minutes=15),  # timed 15 min
    2: timedelta(hours=1),     # timed 1 h
    3: None,                   # hard — locked_until NULL, admin reset only
}


def _prune_counters(now: datetime) -> None:
    """Drop entries whose window expired (called on each login access).

    Without pruning the store grows without bound — every sprayed IP
    address would leave a permanent ``ip:`` key. Expired entries are
    semantically dead anyway (they never trip, and the next failure for
    the key restarts the window), so dropping them changes nothing.
    """
    expired = [k for k, (_, started) in _FAILURE_COUNTERS.items()
               if now - started >= FAILURE_WINDOW]
    for key in expired:
        del _FAILURE_COUNTERS[key]


def _bump_counter(key: str, now: datetime) -> None:
    """Count a failure; restart the window if the previous one expired."""
    entry = _FAILURE_COUNTERS.get(key)
    if entry is None or now - entry[1] >= FAILURE_WINDOW:
        _FAILURE_COUNTERS[key] = (1, now)
        return
    _FAILURE_COUNTERS[key] = (entry[0] + 1, entry[1])


def _counter_exception(key: str, now: datetime) -> HTTPException | None:
    """429 (with Retry-After) when ``key``'s counter is at/over threshold.

    A counter whose window already expired never trips — the next failure
    restarts the window instead (``_bump_counter``). This guard matters
    for the pre-verify IP gate, which runs before any bump.
    """
    entry = _FAILURE_COUNTERS.get(key)
    if entry is None:
        return None
    count, started = entry
    if count < threshold_for(key):
        return None
    if now - started >= FAILURE_WINDOW:
        return None  # stale window — does not block
    remaining = max(1, int((FAILURE_WINDOW - (now - started)).total_seconds()))
    return AuthService._locked_out(retry_after=remaining)


def threshold_for(key: str) -> int:
    """Threshold for a counter key: ``ip:``/``otp:ip:`` → 20, else 5."""
    if key.startswith("ip:") or key.startswith("otp:ip:"):
        return IP_FAILURE_THRESHOLD
    return PHONE_FAILURE_THRESHOLD


# ─── §3.4 extension — public setup routes (#348 Task 5) ────────────────────────


def ip_failure_gate(client_ip: str) -> HTTPException | None:
    """Pre-work per-IP gate for anonymous routes beyond login (#348).

    The public password-setup endpoints share the login counter store
    (spec §5: «расширение существующих счётчиков неудач входа, то же
    окно» — 15 min / 20 failures per IP). Same order as ``login`` §3.4:
    prune, then a tripped IP is rejected BEFORE any work — even for a
    valid token. Returns the 429 to raise, or None when the gate passes.
    """
    now = utc_now()
    _prune_counters(now)
    return _counter_exception(f"ip:{client_ip}", now)


def register_ip_failure(client_ip: str) -> HTTPException | None:
    """Count one invalid-token attempt on the shared per-IP counter.

    The invalid-login semantics (§3.4): every attempt that reached the
    work and failed bumps the IP trip wire — a valid success elsewhere
    never clears it. Returns the 429 when THIS bump itself trips the
    gate (the counter rejection then wins over the route's own 422),
    else None.
    """
    now = utc_now()
    key = f"ip:{client_ip}"
    _bump_counter(key, now)
    return _counter_exception(key, now)


# ─── §4.1 extension — OTP send/verify limits (#499 Task 2) ─────────────────────

# One 15-minute window, the same store and fixed-window mechanics as the
# login counters above (spec §4.1: «существующий стор in-memory счётчиков»).
# Keys added to ``_FAILURE_COUNTERS``:
#   otp_send:phone:<phone> — sends per phone, threshold 5;
#   otp:ip:<ip>            — per IP, threshold 20, SHARED by sends and
#                            verify failures («отказы verify дополнительно
#                            считаются в IP-счётчик»);
#   otp_try:phone:<phone>  — failed verify inputs per phone, threshold 5;
#                            NOT reset by code rotation — a new code does
#                            not refund the guess budget.
# Count thresholds come from ``threshold_for`` (5/20, the login values).
OTP_DISTINCT_PHONES_PER_IP = 5

# Distinct-phone tracker per IP: ip → (phones seen, window start). A set,
# not a count — the limit is «не более 5 разных номеров на один IP».
_OTP_PHONES_PER_IP: dict[str, tuple[set[str], datetime]] = {}


def _prune_otp_phones(now: datetime) -> None:
    """Drop distinct-phone windows that expired (same rule as counters)."""
    expired = [k for k, (_, started) in _OTP_PHONES_PER_IP.items()
               if now - started >= FAILURE_WINDOW]
    for key in expired:
        del _OTP_PHONES_PER_IP[key]


def _otp_phones_exception(
    phone: str, client_ip: str, now: datetime,
) -> HTTPException | None:
    """429 when this send would add a 6th distinct phone for the IP.

    The limit is on the COUNT of distinct numbers («не более 5 разных
    номеров на один IP») — a repeat send to an already-seen phone does
    not grow the set and stays governed by the 5/phone and 20/IP wires.
    """
    entry = _OTP_PHONES_PER_IP.get(client_ip)
    if entry is None:
        return None
    phones, started = entry
    if phone in phones or len(phones) < OTP_DISTINCT_PHONES_PER_IP:
        return None
    if now - started >= FAILURE_WINDOW:
        return None  # stale window — does not block
    remaining = max(1, int((FAILURE_WINDOW - (now - started)).total_seconds()))
    return AuthService._locked_out(retry_after=remaining)


def otp_send_gate(phone: str, client_ip: str) -> HTTPException | None:
    """Pre-work gate for a code send (#499 §4.1).

    One 15-minute window, three wires: 5 sends per phone, 20 per IP
    (shared with verify failures), max 5 distinct phones per IP (a
    repeat send to a seen phone is not a new number). Returns the 429
    to raise, or None when the send is allowed.
    """
    now = utc_now()
    _prune_counters(now)
    _prune_otp_phones(now)
    for key in (f"otp_send:phone:{phone}", f"otp:ip:{client_ip}"):
        exc = _counter_exception(key, now)
        if exc is not None:
            return exc
    return _otp_phones_exception(phone, client_ip, now)


def register_otp_send(phone: str, client_ip: str) -> None:
    """Count one performed send on all three windows.

    Called after the code row is written — a failed write must not
    consume the send budget.
    """
    now = utc_now()
    _bump_counter(f"otp_send:phone:{phone}", now)
    _bump_counter(f"otp:ip:{client_ip}", now)
    entry = _OTP_PHONES_PER_IP.get(client_ip)
    if entry is None or now - entry[1] >= FAILURE_WINDOW:
        _OTP_PHONES_PER_IP[client_ip] = ({phone}, now)
    else:
        entry[0].add(phone)


def otp_verify_gate(phone: str, client_ip: str) -> HTTPException | None:
    """Pre-work gate for a verify attempt (#499 §4.1).

    The phone attempt budget (5 failed inputs / 15 min — even the
    correct code is rejected once tripped, the login-lockout rule) and
    the shared 20/IP wire. Returns the 429 to raise, or None.
    """
    now = utc_now()
    _prune_counters(now)
    _prune_otp_phones(now)
    for key in (f"otp_try:phone:{phone}", f"otp:ip:{client_ip}"):
        exc = _counter_exception(key, now)
        if exc is not None:
            return exc
    return None


def register_otp_verify_failure(phone: str, client_ip: str) -> HTTPException | None:
    """Count one failed input on the phone attempt budget and the shared
    IP wire (§4.1: «все отказы verify дополнительно считаются в
    IP-счётчик»).

    Returns the 429 when THIS bump trips the IP wire — the counter
    rejection then wins over the caller's unified verify failure
    (the ``register_ip_failure`` semantics).
    """
    now = utc_now()
    _bump_counter(f"otp_try:phone:{phone}", now)
    ip_key = f"otp:ip:{client_ip}"
    _bump_counter(ip_key, now)
    return _counter_exception(ip_key, now)


# ─── §5 extension — booking anti-spam (#499 Task 5) ────────────────────────────

# The client booking branch's soft anti-spam (spec §5): same in-memory
# store, same fixed 15-minute window — but counting SUCCESSES, not
# failures: 20 records and 40 visits total per client ACCOUNT per window
# (the account user id, not the client card). Keys added to
# ``_FAILURE_COUNTERS``:
#   mybook:records:<user_id> — bookings created, ceiling 20;
#   mybook:visits:<user_id>  — visits created (summed), ceiling 40.
# The gate REJECTS a request that would cross a ceiling (records at 20,
# or visits that would total over 40) and only a SUCCESSFUL creation
# registers — a 4xx/409/429 attempt never consumes the budget.
MY_BOOKING_RECORDS_LIMIT = 20
MY_BOOKING_VISITS_LIMIT = 40


def _rate_window_exception(started: datetime, now: datetime) -> HTTPException:
    """429 (with Retry-After) for a tripped success-rate wire — the lockout shape.

    Shared by the booking anti-spam (#499 §5) and the client self-rename
    limit (#759): same in-memory window, same answer.
    """
    remaining = max(1, int((FAILURE_WINDOW - (now - started)).total_seconds()))
    return AuthService._locked_out(retry_after=remaining)


def booking_spam_gate(account_id: str, visits: int) -> HTTPException | None:
    """Pre-work gate for ``POST /api/v1/my/client/records`` (#499 §5,
    ADR-015/#584 path).

    Rejects (429 ``AUTH_LOCKED_OUT`` + Retry-After) when the account is
    at the 20-record ceiling or when THIS booking's visits would push the
    15-minute total over 40. Pure projection: expired windows never
    block (the next registration restarts them). Returns the 429 to
    raise, or None when the booking is allowed.
    """
    now = utc_now()
    _prune_counters(now)
    records = _FAILURE_COUNTERS.get(f"mybook:records:{account_id}")
    if records is not None:
        count, started = records
        if count >= MY_BOOKING_RECORDS_LIMIT and now - started < FAILURE_WINDOW:
            return _rate_window_exception(started, now)
    visited = _FAILURE_COUNTERS.get(f"mybook:visits:{account_id}")
    if visited is not None:
        count, started = visited
        if (
            count + visits > MY_BOOKING_VISITS_LIMIT
            and now - started < FAILURE_WINDOW
        ):
            return _rate_window_exception(started, now)
    return None


def register_booking(account_id: str, visits: int) -> None:
    """Count one SUCCESSFUL booking: +1 record, +N visits (§4.1 window)."""
    now = utc_now()
    _bump_counter(f"mybook:records:{account_id}", now)
    for _ in range(visits):
        _bump_counter(f"mybook:visits:{account_id}", now)


MY_BOOKING_INDIVIDUAL_LIMIT = 10


def individual_booking_gate(account_id: str) -> HTTPException | None:
    """Pre-work gate for ``POST /api/v1/my/client/individual-bookings``
    (GH #761 §3).

    Returns the 429 to raise when this account already banked 10
    successful individual bookings inside the current window, else None.
    The ceiling is below the 20 of ``booking_spam_gate`` — every success
    creates an activity in the schedule. Own counter: not shared with the
    record or the name wire. Pure projection: expired windows never block.
    """
    now = utc_now()
    _prune_counters(now)
    entry = _FAILURE_COUNTERS.get(f"mybook:individual:{account_id}")
    if entry is not None:
        count, started = entry
        if count >= MY_BOOKING_INDIVIDUAL_LIMIT and now - started < FAILURE_WINDOW:
            return _rate_window_exception(started, now)
    return None


def register_individual_booking(account_id: str) -> None:
    """Count one SUCCESSFUL individual booking (GH #761)."""
    _bump_counter(f"mybook:individual:{account_id}", utc_now())


# ─── #759 extension — client self-rename limit ─────────────────────────────────

# The client self-rename wire (``PUT /api/v1/my/client``) rides the same
# in-memory fixed-window device as the booking anti-spam above, with a
# SEPARATE counter (spec §1: same device, its own counter — never shared
# with the booking wires). Without a ceiling a logged-in client
# could inflate the audit journal and keep every open admin tab refetching
# forever. Key added to ``_FAILURE_COUNTERS``:
#   myname:<user_id> — successful renames, ceiling 10.
# Like the booking wires: only a SUCCESSFUL request registers (4xx/429
# never consumes the budget) and a same-name 200 counts — it is a
# successful request.
MY_NAME_LIMIT = 10


def client_name_gate(account_id: str) -> HTTPException | None:
    """Pre-work gate for ``PUT /api/v1/my/client`` (#759 §1).

    Returns the 429 to raise when this account already banked 10
    successful renames inside the current window, else None. Pure
    projection: expired windows never block (the next registration
    restarts them).
    """
    now = utc_now()
    _prune_counters(now)
    entry = _FAILURE_COUNTERS.get(f"myname:{account_id}")
    if entry is not None:
        count, started = entry
        if count >= MY_NAME_LIMIT and now - started < FAILURE_WINDOW:
            return _rate_window_exception(started, now)
    return None


def register_client_name(account_id: str) -> None:
    """Count one SUCCESSFUL rename on the #759 window (after commit)."""
    _bump_counter(f"myname:{account_id}", utc_now())


class AuthService:
    """Login / logout / session resolution with sliding-window sessions."""

    # ─── error factories ──────────────────────────────────────────────────

    @staticmethod
    def _invalid_credentials() -> HTTPException:
        """401 — identical shape for unknown phone and wrong password."""
        return HTTPException(
            status_code=401,
            detail=ErrorDetail(
                code=ErrorCode.AUTH_INVALID_CREDENTIALS,
                message="Неверный телефон или пароль",
            ).model_dump(),
        )

    @staticmethod
    def _locked_out(retry_after: int | None = None) -> HTTPException:
        """429 — timed locks carry Retry-After; the hard lock does not."""
        headers: dict[str, str] | None = (
            {"Retry-After": str(retry_after)} if retry_after is not None else None
        )
        return HTTPException(
            status_code=429,
            detail=ErrorDetail(
                code=ErrorCode.AUTH_LOCKED_OUT,
                message=(
                    "Слишком много неудачных попыток входа, попробуйте позже"
                    if retry_after is not None
                    else "Аккаунт заблокирован — обратитесь к администратору"
                ),
            ).model_dump(),
            headers=headers,
        )

    # ─── login ────────────────────────────────────────────────────────────

    async def login(
        self,
        db_session: AsyncSession,
        phone: str,
        password: str,
        client_ip: str,
        presented_token: str | None = None,
    ) -> tuple[AuthedUser, str]:
        """Verify phone + password; create a session and return the principal.

        Check order (spec §3.4): the account lookup (#414: exact string →
        unique reduction match), the §2.11 user ladder (a locked account
        is rejected even with the correct password), then the per-IP
        counter gate (a tripped IP is rejected even with the correct
        password), then the Argon2 verify with timing parity for unknown
        phones, then — on failure — the in-memory counters. Returns
        ``(AuthedUser, token)``.
        """
        now = utc_now()
        normalized = phone.strip()
        phone_key = f"phone:{normalized}"
        ip_key = f"ip:{client_ip}"

        # Prune expired in-memory counters on every access — unbounded
        # growth otherwise (every sprayed IP would leave a permanent key).
        _prune_counters(now)

        user = await self._find_login_user(db_session, normalized)

        # ── §2.11 ladder: locked accounts never reach the verify ────────
        if user is not None:
            lock = self._ladder_check(user, now)
            if lock is not None:
                raise lock

        # ── per-IP secondary counter gate (§3.4): before the verify, so a
        # tripped IP is rejected even with valid credentials ────────────
        ip_lock = _counter_exception(ip_key, now)
        if ip_lock is not None:
            raise ip_lock

        # ── verify (timing parity for unknown phones) ───────────────────
        if user is None:
            # No row matched (unknown or archived phone): run the Argon2
            # verify against the dummy hash anyway so both branches take
            # similar time — no user enumeration via response timing.
            verify_password(password, DUMMY_HASH)
            _bump_counter(phone_key, now)
            _bump_counter(ip_key, now)
            raise (
                _counter_exception(phone_key, now)
                or _counter_exception(ip_key, now)
                or self._invalid_credentials()
            )

        # #611: the client barrier is now the ABSENCE of a staff role —
        # a User with ``role=NULL`` (a client-only persona under the
        # shared-account model) is refused here EVEN WITH a hash (a
        # stray one — e.g. a sqladmin edit — buys nothing). The branch
        # keeps the passwordless shape: dummy verify (timing parity), the
        # ORDINARY 401 AUTH_INVALID_CREDENTIALS, both in-memory counters
        # bumped, and the ladder deliberately NOT fed — client sessions
        # come from the OTP flow, not passwords, so there is no
        # per-account password secret to brute-force.
        if user.password_hash is None or user.role is None:
            verify_password(password, DUMMY_HASH)
            _bump_counter(phone_key, now)
            _bump_counter(ip_key, now)
            raise (
                _counter_exception(phone_key, now)
                or _counter_exception(ip_key, now)
                or self._invalid_credentials()
            )

        if not verify_password(password, user.password_hash):
            await self._register_failure(db_session, user, now)
            _bump_counter(phone_key, now)
            _bump_counter(ip_key, now)
            # COMMIT the ladder mutation before raising — the request
            # dependency rolls back on exception, and losing the increment
            # would reset the ladder on every locking attempt.
            await db_session.commit()
            await db_session.refresh(user)
            raise (
                self._ladder_check(user, utc_now())
                or _counter_exception(phone_key, now)
                or _counter_exception(ip_key, now)
                or self._invalid_credentials()
            )

        # ── success: reset the ladder, rotate, create, clean up ─────────
        user.failed_login_attempts = 0
        user.lock_level = 0
        user.locked_until = None
        _FAILURE_COUNTERS.pop(phone_key, None)

        if presented_token is not None:
            await db_session.execute(
                sa_delete(Session).where(Session.token == presented_token)
            )

        # #611: the staff password login always issues a STAFF-audience
        # session (the client persona logs in via the OTP flow only).
        session = new_session(user.id, SessionAudience.STAFF)
        db_session.add(session)

        # Opportunistic cleanup: drop the user's expired rows (§3.3). The
        # freshly added row is flushed by the delete-execute but its
        # deadlines are in the future, so it never matches.
        await db_session.execute(
            sa_delete(Session).where(
                Session.user_id == user.id,
                (Session.idle_deadline <= now) | (Session.absolute_deadline <= now),
            )
        )

        await db_session.commit()
        return (
            await self._to_authed(db_session, user, SessionAudience.STAFF),
            session.token,
        )

    # ─── logout / resolve ─────────────────────────────────────────────────

    async def logout(self, db_session: AsyncSession, token: str) -> None:
        """Delete the session row — instant revocation. Idempotent."""
        await db_session.execute(sa_delete(Session).where(Session.token == token))
        await db_session.commit()

    # ─── session revocation by user (#348) ─────────────────────────────────

    @staticmethod
    async def revoke_user_sessions(
        db_session: AsyncSession,
        user_id: str,
        audience: SessionAudience | None = None,
    ) -> int:
        """Delete EVERY session row of the user — flush, no commit.

        The #348 set-password-by-link block (S8): the scenario owns the
        transaction, this owner method only executes the bulk delete.
        Returns the rowcount (0 = nothing revoked — not an error).

        #611 (spec §3.4): the optional ``audience`` narrows the sweep to
        ONE persona — the Staff-card hard delete revokes only the
        STAFF-audience rows (a departing employee leaves no live staff
        access; the client persona, its sessions and its login
        survive). ``None`` (the default) keeps the S8 whole-account
        sweep (setup link, and the #611 last-card teardown where the
        account itself dies).
        """
        condition = Session.user_id == user_id
        if audience is not None:
            condition = condition & (Session.audience == audience.value)
        result = await db_session.execute(sa_delete(Session).where(condition))
        return int(cast("Any", result).rowcount)

    # ─── change password (#262, spec §4 + D6) ─────────────────────────────

    async def change_password(
        self,
        db_session: AsyncSession,
        user: AuthedUser,
        current_password: str,
        new_password: str,
        current_token: str,
    ) -> None:
        """Verify the current password; rotate it; keep only this session.

        Check order (domain rules «Change password (#262)»):
        1. ``current_password`` against the stored hash — wrong → 401
           ``AUTH_INVALID_CREDENTIALS``. The failing branch still runs a
           verify against ``DUMMY_HASH`` (the login timing-parity pattern,
           §3.4): both branches spend the same Argon2 work, so a wrong
           current password is not distinguishable by response timing.
        2. The new password against the shared policy — invalid → 422
           ``PASSWORD_POLICY`` (raised as ``PasswordPolicyError`` for the
           router to map).
        3. Success: the hash is replaced and every OTHER session row of
           the user is deleted (other devices re-login; the current one
           stays — D6). Does NOT touch the login lockout ladder (the
           ladder guards anonymous login brute-force, not an
           authenticated user changing their own password).
        """
        row = (
            await db_session.execute(select(User).where(User.id == user.id))
        ).scalar_one_or_none()

        # Type narrowing only (no behavior change): an AuthedUser always has
        # its row — the session token was issued for it — and a passwordless
        # account (#348, NULL password_hash) can never hold a session because
        # login refuses it. Both asserts state unreachable invariants; if
        # ever violated, the branch crashes into the 500 catch-all either way.
        assert row is not None
        assert row.password_hash is not None

        if not verify_password(current_password, row.password_hash):
            # Timing parity: spend the same Argon2 work as the success
            # branch before rejecting (no cheap 401).
            verify_password(current_password, DUMMY_HASH)
            raise self._invalid_credentials()

        new_hash = hash_password(validate_password(new_password))

        row.password_hash = new_hash
        await db_session.execute(
            sa_delete(Session).where(
                Session.user_id == user.id,
                Session.token != current_token,
            )
        )
        await db_session.commit()

    async def resolve(
        self,
        db_session: AsyncSession,
        token: str,
        expected_audience: SessionAudience,
    ) -> AuthedUser | None:
        """Resolve a session token to the authenticated principal.

        The caller states the EXPECTED audience (#611 — the guards derive
        it from their cookie name). The match is checked FIRST, before
        any write: a mismatching token returns ``None`` with ZERO side
        effects — no expired-row delete, no idle extension, no flush or
        commit (the plain 401 ``AUTH_UNAUTHORIZED`` carries nothing).

        Also returns ``None`` for unknown tokens, lazily-deleted expired
        rows, sessions whose user has been archived since login, and —
        for the CLIENT audience (#611) — tokens of users with no
        Client-card link (the card is part of the client token's
        validity; the refusal happens before ANY write). A valid,
        audience-matching row whose ``last_extended_at`` is older
        than ``EXTENSION_THROTTLE`` gets its idle window slid forward,
        never past the absolute cap (at most one extension write per
        hour — §2.2).
        """
        row = (
            await db_session.execute(select(Session).where(Session.token == token))
        ).scalar_one_or_none()
        if row is None:
            return None

        # #611: audience mismatch — reject BEFORE the expired-row delete,
        # before the idle extension, before anything is written.
        if row.audience != expected_audience:
            return None

        # #611: for the CLIENT audience the Client-card link is part of
        # the token's validity — the guard's contract is audience +
        # active user + a card, so a card-less user's client token is
        # ``None`` BEFORE the expired-row delete and the idle extension
        # (zero writes, like an audience mismatch: the refusal must not
        # slide the window). STAFF needs no card (an admin without a
        # staff card keeps working as today). The card itself is NOT
        # carried on the principal (#611 Task 5.2 removed the temporary
        # ``client_id``) — consumers look it up by the inverse link
        # ``Client.user_id == principal.id`` when they need it.
        client_card_id: str | None = None
        if expected_audience is SessionAudience.CLIENT:
            client_card_id = (
                await db_session.execute(
                    select(Client.id).where(Client.user_id == row.user_id)
                )
            ).scalar_one_or_none()
            if client_card_id is None:
                return None

        now = utc_now()
        if row.idle_deadline <= now or row.absolute_deadline <= now:
            await db_session.execute(
                sa_delete(Session).where(Session.token == token)
            )
            await db_session.commit()
            return None

        user = (
            await db_session.execute(
                select(User).where(
                    User.id == row.user_id, User.is_active == True,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if user is None:
            return None

        if now - row.last_extended_at >= EXTENSION_THROTTLE:
            row.last_extended_at = now
            row.idle_deadline = min(now + IDLE_WINDOW, row.absolute_deadline)
            await db_session.commit()

        return await self._to_authed(db_session, user, row.audience)

    # ─── internals ────────────────────────────────────────────────────────

    @staticmethod
    async def _to_authed(
        db_session: AsyncSession,
        user: User,
        audience: SessionAudience,
    ) -> AuthedUser:
        """Map the ORM user to the guard-injectable principal (§3.5).

        #611: the staff card link is resolved from the card's reverse
        identity column — ``staff_id`` from ``staff.user_id`` (unique,
        indexed). One indexed scalar lookup — no N+1. The CLIENT card is
        NOT carried (#611 Task 5.2 removed the temporary ``client_id``
        compat field): the client-audience resolve already verified the
        card's existence, and consumers read the link themselves
        (``services.my_reads.session_client_id``).
        """
        staff_id = (
            await db_session.execute(
                select(Staff.id).where(Staff.user_id == user.id)
            )
        ).scalar_one_or_none()
        # #611: ``User.role`` is NULL for a client-only persona — the
        # principal carries ``role: str | None`` AS-IS (no empty-string
        # normalisation: ``""`` must never leak into audit actors or
        # scope). A NULL role matches no ``ROLE_PERMISSIONS`` entry —
        # role-less principal, empty permission set (the plan's
        # «role None → empty»).
        role = user.role
        permissions = (
            ROLE_PERMISSIONS.get(role, frozenset())
            if role is not None
            else frozenset()
        )
        return AuthedUser(
            id=user.id,
            phone=user.phone,
            role=role,
            staff_id=staff_id,
            permissions=permissions,
            # #611: the persona the session was opened as.
            audience=audience,
        )

    @staticmethod
    async def _find_login_user(
        db_session: AsyncSession, phone: str
    ) -> User | None:
        """#414 §Экран входа: exact string → unique reduction match → None.

        Path (1) is today's indexed exact match (``users.phone`` is
        UNIQUE-exact and keeps serving this path). Path (2) runs only
        when (1) finds nothing — the login phone may arrive as a
        PhoneField compact while stored strings are legacy free-form
        spellings: a linear read of ACTIVE users (the table is small by
        design) comparing ``to_national_digits`` of BOTH sides — the
        single §Единая редукция цифр rule, no second reduction. Exactly
        one match resolves the account; zero or several (a collision,
        incl. RU/KZ sharing +7) → None, so the caller's unknown-phone
        branch refuses with the unified message. A digit-less typed
        string reduces to None and skips the scan (garbage must not
        None-match garbage-stored phones). The security ladder is
        untouched: whatever account this resolves behaves exactly like
        an exact match from there on, and the in-memory counters stay
        keyed by the TYPED string.
        """
        exact = (
            await db_session.execute(
                select(User).where(
                    User.phone == phone, User.is_active == True,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if exact is not None:
            return exact

        typed_digits = to_national_digits(phone)
        if typed_digits is None:
            return None

        active_users = (
            await db_session.execute(
                select(User).where(User.is_active == True)  # noqa: E712
            )
        ).scalars()
        matches = [
            candidate
            for candidate in active_users
            if to_national_digits(candidate.phone) == typed_digits
        ]
        return matches[0] if len(matches) == 1 else None

    @staticmethod
    def _ladder_check(user: User, now: datetime) -> HTTPException | None:
        """§2.11: hard lock or an unexpired timed lock → 429, else None."""
        if user.lock_level >= 3:
            return AuthService._locked_out()  # no Retry-After, admin reset only
        if (
            user.lock_level in (1, 2)
            and user.locked_until is not None
            and user.locked_until > now
        ):
            retry_after = max(1, int((user.locked_until - now).total_seconds()))
            return AuthService._locked_out(retry_after=retry_after)
        return None

    @staticmethod
    async def _register_failure(
        db_session: AsyncSession, user: User, now: datetime
    ) -> None:
        """Atomically count a wrong-password failure on the §2.11 ladder.

        Concurrency-critical (review BLOCKER): a plain ORM
        ``user.failed_login_attempts += 1`` is read-modify-write on a
        detached snapshot — concurrent requests read the same value and
        clobber each other (probe: 30 gathered logins persisted 2). The
        increment is therefore a server-side
        ``SET failed_login_attempts = failed_login_attempts + 1 ... RETURNING``
        (atomic under SQLite's per-connection transaction), and the rung
        climb is a second UPDATE guarded by the counter value it read —
        exactly one request climbs per rung trip, and a stale request
        whose ``seen`` snapshot no longer matches does not double-climb.
        """
        # 1) Atomic increment; RETURNING yields the fresh post-increment
        #    value so the rung arithmetic runs on committed truth.
        result = await db_session.execute(
            sa_update(User)
            .where(User.id == user.id)
            .values(failed_login_attempts=User.failed_login_attempts + 1)
            .returning(User.failed_login_attempts)
        )
        seen: int = result.scalar_one()

        # 2) Rung trip: only the request whose read-back still matches the
        #    row climbs (guard `AND failed_login_attempts = :seen AND
        #    lock_level = :level`) — a racing sibling that already tripped
        #    the rung (resetting the counter to 0) makes this a no-op.
        if seen >= _LADDER_RUNG_FAILURES:
            level = user.lock_level  # snapshot from this request's fetch
            next_level = min(level + 1, 3)
            duration = _LADDER_LOCKS[next_level]
            locked_until = now + duration if duration is not None else None
            await db_session.execute(
                sa_update(User)
                .where(
                    User.id == user.id,
                    User.failed_login_attempts == seen,
                    User.lock_level == level,
                )
                .values(
                    lock_level=next_level,
                    locked_until=locked_until,
                    failed_login_attempts=0,
                )
            )


@lru_cache
def get_auth_service() -> AuthService:
    """Singleton factory (repo pattern: ``api/v1/masters.py`` service dep)."""
    return AuthService()
