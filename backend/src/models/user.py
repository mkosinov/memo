"""User ORM model."""

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, SmallInteger, String
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModelSoftDelete


class User(AbstractModelSoftDelete):
    __tablename__ = "users"

    phone: Mapped[str] = mapped_column(String(20), unique=True)
    email: Mapped[str | None] = mapped_column(String(255), unique=True, nullable=True)
    # #348: NULL = password not set yet (account created without one; the
    # owner sets it via the one-time setup link). All pre-#348 rows have
    # a hash — the migration just drops the NOT NULL.
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # #611: staff role (admin/master); NULL = client-only account under
    # the shared-account model («one account, two personas») — the client
    # persona is the absence of a staff role. The client card link lives
    # on the card (``clients.user_id``), not here.
    role: Mapped[str | None] = mapped_column(String(20), nullable=True)
    email_is_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    phone_is_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    # Login lockout ladder state (auth spec §2.11; logic in src/auth/service.py):
    # lock_level 0 none / 1 timed 15 min / 2 timed 1 h / 3 hard (locked_until
    # NULL) — cleared by an administrator via sqladmin.
    failed_login_attempts: Mapped[int] = mapped_column(Integer, default=0)
    lock_level: Mapped[int] = mapped_column(SmallInteger, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
