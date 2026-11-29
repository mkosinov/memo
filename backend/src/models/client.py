"""Client ORM model."""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModelSoftDelete

if TYPE_CHECKING:
    from src.models.tag import Tag


class Client(AbstractModelSoftDelete):
    __tablename__ = "clients"

    name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    channel: Mapped[str | None] = mapped_column(String(50), nullable=True)
    # GH #482: notification consent — ON by default (family spec rev. 3);
    # the dispatcher reads it LIVE at processing time, it never enters the
    # event snapshot (spec §3.4). GH #581: renamed with the subsystem
    # (notify_enabled → notification_enabled).
    notification_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa.true(),
    )
    # #611: reverse identity link — the shared login account owning this
    # client card (one account per card: unique index ``ix_clients_user_id``,
    # per the #611 expand revision). FK is NO ACTION (SQLite
    # immediate-constraint RESTRICT), nullable for anonymous clients.
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id"), unique=True, index=True, nullable=True,
    )

    tags: Mapped[list[Tag]] = relationship(
        "Tag", secondary="client_tags", back_populates="clients"
    )
