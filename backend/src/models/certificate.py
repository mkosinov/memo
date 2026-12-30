"""Certificates and their signed virtual-balance movements in whole rubles."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy import DDL, CheckConstraint, ForeignKey, Index, String, event, text
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base

_UTC_DATETIME_GLOB = (
    "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]"
    ":[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]"
)


class Certificate(Base):
    __tablename__ = "certificates"
    __table_args__ = (
        CheckConstraint(
            "length(CAST(number AS BLOB)) = 6 AND length(number) = 6 "
            "AND number NOT GLOB '*[^A-Za-z0-9]*'", name="ck_certificate_number",
        ),
        CheckConstraint(
            "(legacy_sale_id IS NOT NULL) + (shop_order_item_id IS NOT NULL) "
            "+ (manual_request_id IS NOT NULL) = 1",
            name="ck_certificate_source",
        ),
        CheckConstraint(
            "typeof(nominal) = 'integer' AND nominal > 0 "
            "AND typeof(balance) = 'integer' AND balance BETWEEN 0 AND nominal",
            name="ck_certificate_balance",
        ),
        CheckConstraint(
            "expires_at > issued_at "
            f"AND expires_at GLOB '{_UTC_DATETIME_GLOB}' "
            f"AND issued_at GLOB '{_UTC_DATETIME_GLOB}' "
            "AND julianday(substr(expires_at, 1, 19)) IS NOT NULL "
            "AND julianday(substr(issued_at, 1, 19)) IS NOT NULL",
            name="ck_certificate_expiry",
        ),
        Index("ux_certificates_number", "number", unique=True),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    number: Mapped[str] = mapped_column(String(6, collation="BINARY"))
    legacy_sale_id: Mapped[str | None] = mapped_column(unique=True)
    shop_order_item_id: Mapped[str | None] = mapped_column(
        ForeignKey("shop_order_items.id"), unique=True,
    )
    manual_request_id: Mapped[str | None] = mapped_column(String(36), unique=True)
    nominal: Mapped[int]
    balance: Mapped[int]
    inscription: Mapped[str]
    issued_at: Mapped[datetime]
    expires_at: Mapped[datetime]


class CertificateOperation(Base):
    __tablename__ = "certificate_operations"
    __table_args__ = (
        CheckConstraint(
            "typeof(amount) = 'integer' AND typeof(balance_after) = 'integer' "
            "AND balance_after >= 0", name="ck_certificate_operation_amounts",
        ),
        CheckConstraint(
            "(kind = 'issue' AND amount > 0 AND balance_after = amount "
            "AND request_id IS NULL AND channel IS NULL AND target_kind IS NULL "
            "AND target_id IS NULL AND reversal_of_id IS NULL) OR "
            "(kind = 'debit' AND amount < 0 AND request_id IS NOT NULL "
            "AND channel IS NOT NULL AND channel IN ('admin', 'online') "
            "AND target_kind IS NOT NULL AND target_kind IN ('record', 'sale') "
            "AND target_id IS NOT NULL AND (channel = 'online' OR actor_id IS NOT NULL) "
            "AND reversal_of_id IS NULL) OR "
            "(kind = 'refund' AND amount > 0 AND request_id IS NOT NULL "
            "AND length(request_id) = 36 AND substr(request_id, 9, 1) = '-' "
            "AND substr(request_id, 14, 1) = '-' AND substr(request_id, 19, 1) = '-' "
            "AND substr(request_id, 24, 1) = '-' AND length(replace(request_id, '-', '')) = 32 "
            "AND lower(replace(request_id, '-', '')) NOT GLOB '*[^0-9a-f]*' AND channel IS NOT NULL AND channel = 'admin' "
            "AND target_kind IS NOT NULL AND target_kind = 'record' "
            "AND target_id IS NOT NULL AND actor_id IS NOT NULL AND reversal_of_id IS NOT NULL)",
            name="ck_certificate_operation_context",
        ),
        Index("ix_certificate_operations_target", "target_kind", "target_id", "kind"),
        Index(
            "ux_certificate_operations_issue", "certificate_id",
            unique=True, sqlite_where=text("kind = 'issue'"),
        ),
        Index(
            "ux_certificate_operations_request", "certificate_id", "request_id", unique=True,
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    certificate_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("certificates.id", ondelete="RESTRICT"),
    )
    kind: Mapped[str]
    amount: Mapped[int]
    balance_after: Mapped[int]
    operation_at: Mapped[datetime]
    request_id: Mapped[str | None] = mapped_column(String(36))
    channel: Mapped[str | None]
    target_kind: Mapped[str | None]
    target_id: Mapped[str | None]
    reversal_of_id: Mapped[int | None] = mapped_column(unique=True)
    actor_id: Mapped[str | None] = mapped_column(String(36))


# Seed databases use metadata.create_all and stamp Alembic head.
_TRIGGERS = (
    (Certificate, """
CREATE TRIGGER certificates_immutable_issue BEFORE UPDATE ON certificates
WHEN NEW.id IS NOT OLD.id OR NEW.number IS NOT OLD.number
  OR NEW.legacy_sale_id IS NOT OLD.legacy_sale_id
  OR NEW.shop_order_item_id IS NOT OLD.shop_order_item_id
  OR NEW.manual_request_id IS NOT OLD.manual_request_id
  OR NEW.nominal IS NOT OLD.nominal OR NEW.inscription IS NOT OLD.inscription
  OR NEW.issued_at IS NOT OLD.issued_at OR NEW.expires_at IS NOT OLD.expires_at
BEGIN
    SELECT RAISE(ABORT, 'certificate issue is immutable');
END
"""),
    (CertificateOperation, """
CREATE TRIGGER certificate_operations_no_update BEFORE UPDATE ON certificate_operations
BEGIN
    SELECT RAISE(ABORT, 'certificate history is immutable');
END
"""),
    (CertificateOperation, """
CREATE TRIGGER certificate_operations_no_delete BEFORE DELETE ON certificate_operations
BEGIN
    SELECT RAISE(ABORT, 'certificate history is immutable');
END
"""),
    # SQLite REPLACE skips DELETE triggers unless recursive triggers are enabled.
    (CertificateOperation, """
CREATE TRIGGER certificate_operations_no_replace BEFORE INSERT ON certificate_operations
WHEN EXISTS (SELECT 1 FROM certificate_operations WHERE id = NEW.id)
  OR (NEW.kind = 'issue' AND EXISTS (
      SELECT 1 FROM certificate_operations WHERE certificate_id = NEW.certificate_id AND kind = 'issue'
  ))
  OR (NEW.request_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM certificate_operations
      WHERE certificate_id = NEW.certificate_id AND request_id = NEW.request_id
  ))
  OR (NEW.reversal_of_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM certificate_operations WHERE reversal_of_id = NEW.reversal_of_id
  ))
BEGIN
    SELECT RAISE(ABORT, 'certificate operation already exists');
END
"""),
    (CertificateOperation, """
CREATE TRIGGER certificate_operations_refund_debit BEFORE INSERT ON certificate_operations
WHEN NEW.kind = 'refund' AND NOT EXISTS (
    SELECT 1 FROM certificate_operations AS debit
    WHERE debit.id = NEW.reversal_of_id AND debit.kind = 'debit'
      AND debit.channel = 'admin' AND debit.target_kind = 'record'
      AND debit.certificate_id = NEW.certificate_id AND debit.target_id = NEW.target_id
      AND debit.amount = -NEW.amount
)
BEGIN
    SELECT RAISE(ABORT, 'certificate refund does not match debit');
END
"""),
    (CertificateOperation, """
CREATE TRIGGER certificate_operations_issue_nominal BEFORE INSERT ON certificate_operations
WHEN NEW.kind = 'issue' AND NEW.amount IS NOT (
    SELECT nominal FROM certificates WHERE id = NEW.certificate_id
)
BEGIN
    SELECT RAISE(ABORT, 'initial credit must equal certificate nominal');
END
"""),
)

for model, trigger in _TRIGGERS:
    ddl = DDL(trigger)  # type: ignore[no-untyped-call]
    event.listen(model.__table__, "after_create", ddl.execute_if(dialect="sqlite"))
