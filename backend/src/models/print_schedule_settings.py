"""Singleton settings shared by all printed schedules."""

from sqlalchemy import JSON, CheckConstraint, Integer
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base


class PrintScheduleSettings(Base):
    __tablename__ = "print_schedule_settings"
    __table_args__ = (CheckConstraint("id = 1", name="ck_print_schedule_settings_singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    labels: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
