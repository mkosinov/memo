"""Record ORM model."""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModel
from src.models.enums import RecordSource

if TYPE_CHECKING:
    from src.models.tag import Tag
    from src.models.visit import Visit


class Record(AbstractModel):
    __tablename__ = "records"
    __table_args__ = (
        # GH #765: the public-activities list probes records via a
        # correlated EXISTS (activity_id + ACTIVE_RECORD_STATUSES) BEFORE
        # pagination; EXPLAIN QUERY PLAN showed a full SCAN records per
        # activity row. Same shape serves the capacity guard
        # (active_record_filter). Handwritten in the migration too —
        # SQLite only, so no CONCURRENTLY there.
        Index("ix_records_activity_id_status", "activity_id", "status"),
    )

    activity_id: Mapped[str] = mapped_column(String(36), ForeignKey("activities.id", ondelete="CASCADE"))
    client_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("clients.id"), nullable=True,
    )
    status: Mapped[str] = mapped_column(String(20))
    seats: Mapped[int] = mapped_column(Integer)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    custom_price: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # GH #482: form flag «отправлять оповещения» — fixed at creation (only
    # an authenticated actor can set it true; spec §3.3), read LIVE by the
    # dispatcher. No UI edits it after creation.
    notify: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=sa.false(),
    )
    # GH #761: where the record came from — "staff" (staff API, imports) or
    # "site" (the client routes). Creation-only provenance: never edited and
    # not part of any create/update wire schema.
    source: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default=RecordSource.STAFF,
        server_default=RecordSource.STAFF.value,
    )

    visits: Mapped[list[Visit]] = relationship(
        "Visit", back_populates="record", lazy="selectin"
    )
    tags: Mapped[list[Tag]] = relationship(
        "Tag", secondary="record_tags", back_populates="records"
    )
