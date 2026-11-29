"""User ORM model."""

from __future__ import annotations

from datetime import datetime  # noqa: TC003 — ORM resolves Mapped[datetime] at runtime
from typing import TYPE_CHECKING

from sqlalchemy import Boolean, DateTime, Integer, SmallInteger, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModelSoftDelete

if TYPE_CHECKING:
    from src.models.staff import Staff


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
    # #611: the identity links live ON THE CARDS (``staff.user_id`` /
    # ``clients.user_id`` — nullable unique FKs); this is the read-only
    # one-to-one projection of the staff card linked to the account
    # (unique FK ⇒ at most one). Consumers: ``UserAccountResponse.staff_id``
    # and the SQLAdmin UserAdmin card column. ``viewonly`` — the link is
    # WRITTEN only by the card-owning flows (spec #611 §3.1); SQLAlchemy
    # must never flush it from this side.
    staff_card: Mapped[Staff | None] = relationship("Staff", uselist=False, viewonly=True)
