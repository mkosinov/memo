"""Create the certificate ledger (#920).

Revision ID: 2a646eaa293e
Revises: b91ef44c6f02
"""

import sqlalchemy as sa

from alembic import op

revision = "2a646eaa293e"
down_revision = "b91ef44c6f02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE certificates (
    id VARCHAR(36) NOT NULL,
    number VARCHAR(6) COLLATE "BINARY" NOT NULL,
    sale_id VARCHAR,
    manual_request_id VARCHAR(36),
    nominal INTEGER NOT NULL,
    balance INTEGER NOT NULL,
    inscription VARCHAR NOT NULL,
    issued_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT ck_certificate_number CHECK (
        length(CAST(number AS BLOB)) = 6 AND length(number) = 6
        AND number NOT GLOB '*[^A-Za-z0-9]*'
    ),
    CONSTRAINT ck_certificate_source CHECK ((sale_id IS NULL) <> (manual_request_id IS NULL)),
    CONSTRAINT ck_certificate_balance CHECK (
        typeof(nominal) = 'integer' AND nominal > 0
        AND typeof(balance) = 'integer' AND balance BETWEEN 0 AND nominal
    ),
    CONSTRAINT ck_certificate_expiry CHECK (
        expires_at > issued_at
        AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]'
        AND issued_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]'
        AND julianday(substr(expires_at, 1, 19)) IS NOT NULL
        AND julianday(substr(issued_at, 1, 19)) IS NOT NULL
    ),
    UNIQUE (sale_id),
    UNIQUE (manual_request_id)
)
""")
    op.execute("""
CREATE UNIQUE INDEX ux_certificates_number ON certificates (number)
""")
    op.execute("""
CREATE TABLE certificate_operations (
    id INTEGER NOT NULL,
    certificate_id VARCHAR(36) NOT NULL,
    kind VARCHAR NOT NULL,
    amount INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    operation_at DATETIME NOT NULL,
    request_id VARCHAR(36),
    channel VARCHAR,
    target_kind VARCHAR,
    target_id VARCHAR,
    actor_id VARCHAR(36),
    PRIMARY KEY (id),
    CONSTRAINT ck_certificate_operation_amounts CHECK (
        typeof(amount) = 'integer' AND typeof(balance_after) = 'integer' AND balance_after >= 0
    ),
    CONSTRAINT ck_certificate_operation_context CHECK (
        (kind = 'issue' AND amount > 0 AND balance_after = amount
            AND request_id IS NULL AND channel IS NULL AND target_kind IS NULL AND target_id IS NULL)
        OR (kind = 'debit' AND amount < 0 AND request_id IS NOT NULL
            AND channel IS NOT NULL AND channel IN ('admin', 'online')
            AND target_kind IS NOT NULL AND target_kind IN ('record', 'sale')
            AND target_id IS NOT NULL AND (channel = 'online' OR actor_id IS NOT NULL))
    ),
    FOREIGN KEY(certificate_id) REFERENCES certificates (id) ON DELETE RESTRICT
)
""")
    op.execute("""
CREATE UNIQUE INDEX ux_certificate_operations_issue ON certificate_operations (certificate_id) WHERE kind = 'issue'
""")
    op.execute("""
CREATE UNIQUE INDEX ux_certificate_operations_request ON certificate_operations (certificate_id, request_id)
""")
    op.execute("""
CREATE TRIGGER certificates_immutable_issue BEFORE UPDATE ON certificates
WHEN NEW.id IS NOT OLD.id OR NEW.number IS NOT OLD.number
  OR NEW.sale_id IS NOT OLD.sale_id OR NEW.manual_request_id IS NOT OLD.manual_request_id
  OR NEW.nominal IS NOT OLD.nominal OR NEW.inscription IS NOT OLD.inscription
  OR NEW.issued_at IS NOT OLD.issued_at OR NEW.expires_at IS NOT OLD.expires_at
BEGIN
    SELECT RAISE(ABORT, 'certificate issue is immutable');
END
""")
    op.execute("""
CREATE TRIGGER certificate_operations_no_update BEFORE UPDATE ON certificate_operations
BEGIN
    SELECT RAISE(ABORT, 'certificate history is immutable');
END
""")
    op.execute("""
CREATE TRIGGER certificate_operations_no_delete BEFORE DELETE ON certificate_operations
BEGIN
    SELECT RAISE(ABORT, 'certificate history is immutable');
END
""")
    op.execute("""
CREATE TRIGGER certificate_operations_no_replace BEFORE INSERT ON certificate_operations
WHEN EXISTS (SELECT 1 FROM certificate_operations WHERE id = NEW.id)
  OR (NEW.kind = 'issue' AND EXISTS (
      SELECT 1 FROM certificate_operations WHERE certificate_id = NEW.certificate_id AND kind = 'issue'
  ))
  OR (NEW.request_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM certificate_operations
      WHERE certificate_id = NEW.certificate_id AND request_id = NEW.request_id
  ))
BEGIN
    SELECT RAISE(ABORT, 'certificate operation already exists');
END
""")
    op.execute("""
CREATE TRIGGER certificate_operations_issue_nominal BEFORE INSERT ON certificate_operations
WHEN NEW.kind = 'issue' AND NEW.amount IS NOT (
    SELECT nominal FROM certificates WHERE id = NEW.certificate_id
)
BEGIN
    SELECT RAISE(ABORT, 'initial credit must equal certificate nominal');
END
""")


def downgrade() -> None:
    populated = op.get_bind().scalar(sa.text("""
        SELECT EXISTS (SELECT 1 FROM certificates)
            OR EXISTS (SELECT 1 FROM certificate_operations)
    """))
    if populated:
        raise RuntimeError("Cannot downgrade the certificate ledger while it contains data")
    op.drop_table("certificate_operations")
    op.drop_table("certificates")
