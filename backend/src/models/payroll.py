"""Versioned payroll rules."""
from datetime import date, datetime
from typing import Any

from sqlalchemy import JSON, Date, DateTime, ForeignKey, Index, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModel


class PayrollRule(AbstractModel):
    __tablename__ = "payroll_rules"
    name: Mapped[str] = mapped_column(String(200))


class PayrollVersion(AbstractModel):
    __tablename__ = "payroll_versions"
    __table_args__ = (
        Index("ux_payroll_draft", "rule_id", unique=True, sqlite_where=text("state = 'draft'")),
        Index("ux_payroll_date", "rule_id", "starts_on", unique=True, sqlite_where=text("state = 'published'")),
    )
    rule_id: Mapped[str] = mapped_column(String(36), ForeignKey("payroll_rules.id"))
    state: Mapped[str] = mapped_column(String(12))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    starts_on: Mapped[date | None] = mapped_column(Date)
    rules: Mapped[dict[str, Any]] = mapped_column(JSON)
    published_at: Mapped[datetime | None] = mapped_column(DateTime)
    published_by: Mapped[str | None] = mapped_column(String(36))


class PayrollAssignment(AbstractModel):
    __tablename__ = "payroll_assignments"
    __table_args__ = (
        Index("ux_payroll_assignment_start", "staff_id", "starts_on", unique=True),
    )
    staff_id: Mapped[str] = mapped_column(String(36), ForeignKey("staff.id", ondelete="CASCADE"))
    rule_id: Mapped[str] = mapped_column(String(36), ForeignKey("payroll_rules.id"))
    starts_on: Mapped[date] = mapped_column(Date)
    remote_location_ids: Mapped[list[str]] = mapped_column(JSON)


class PayrollRun(AbstractModel):
    __tablename__ = "payroll_runs"

    starts_on: Mapped[date] = mapped_column(Date)
    ends_on: Mapped[date] = mapped_column(Date)
    revision: Mapped[int] = mapped_column(Integer)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime)
    approved_by: Mapped[str | None] = mapped_column(String(36))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON)


class PayrollClaim(AbstractModel):
    __tablename__ = "payroll_claims"

    source_key: Mapped[str] = mapped_column(String(64), unique=True)
    run_id: Mapped[str] = mapped_column(ForeignKey("payroll_runs.id"), index=True)
