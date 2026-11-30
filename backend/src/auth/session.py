"""Session ORM model + lifetime constants — GH #247 §3.3.

Server-side session rows; the ``memo_staff_session`` cookie carries only the random
token. Sliding lifetime: idle window 7 days (extended at most once per hour)
capped absolutely at 30 days from creation. Rows are hard-deleted on
logout/expiry — no soft-delete flag. Multiple concurrent sessions per user
are allowed.

The lifetime constants deliberately live here in the auth package, not in
settings (G1b simplification decision).
"""

import enum
import secrets
from datetime import datetime, timedelta

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base
from src.util.utc import utc_now

# Sliding-window session lifetime (spec §2.2):
IDLE_WINDOW = timedelta(days=7)          # any authenticated request extends it
ABSOLUTE_CAP = timedelta(days=30)        # hard cap from creation → fresh login
EXTENSION_THROTTLE = timedelta(hours=1)  # max one idle-extension write per hour


class SessionAudience(enum.StrEnum):
    """#611: which persona the session was opened as.

    ``staff`` — the password login (``POST /api/v1/auth/login``) issues it;
    ``client`` — the client-login finalizer (:func:`src.usecases.client_login.
    finalize_client_login`, where OTP verify and call confirm converge)
    issues it. One account may hold sessions of BOTH audiences at once; the
    guards pass the expected audience by their cookie name and the resolver
    refuses a mismatch with zero side effects. The DB enforces the domain
    (NOT NULL + CHECK ``ck_sessions_audience``).
    """

    STAFF = "staff"
    CLIENT = "client"


class Session(Base):
    """A login session; the token (PK) is the cookie value."""

    __tablename__ = "sessions"
    __table_args__ = (
        CheckConstraint("audience IN ('staff', 'client')", name="ck_sessions_audience"),
    )

    token: Mapped[str] = mapped_column(String(64), primary_key=True)  # token_urlsafe(32)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id"), index=True,
    )
    # #611: persona of the login that created the row (SessionAudience).
    audience: Mapped[SessionAudience] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_extended_at: Mapped[datetime] = mapped_column(DateTime)
    idle_deadline: Mapped[datetime] = mapped_column(DateTime)      # last_extended_at + IDLE_WINDOW
    absolute_deadline: Mapped[datetime] = mapped_column(DateTime)  # created_at + ABSOLUTE_CAP


def new_session(user_id: str, audience: SessionAudience) -> Session:
    """Build a fresh Session row for ``user_id`` with computed deadlines.

    ``audience`` is REQUIRED (#611): the issuing site stamps the persona
    explicitly — the staff password login passes
    :attr:`SessionAudience.STAFF`, the client-login finalizer
    :attr:`SessionAudience.CLIENT`.
    """
    now = utc_now()
    return Session(
        token=secrets.token_urlsafe(32),
        user_id=user_id,
        audience=audience,
        created_at=now,
        last_extended_at=now,
        idle_deadline=now + IDLE_WINDOW,
        absolute_deadline=now + ABSOLUTE_CAP,
    )
