"""Notification settings singleton — the stop-crane row (#818)

Revision ID: c6e2a0b8d4f8
Revises: b7e8a2c4d6f8
Create Date: 2026-12-22

The stop-crane (spec 2026-12-21-notification-prod-rollout-818-design.md
§3.5): one singleton settings row of the notification subsystem,
``notification_settings.sending_paused`` (bool, NOT NULL, server default
``true`` — the FIRST deploy ships with sending OFF, the operator's intent
lives in the DB and survives deploys). The migration seeds the single row
(``id = 1``) with the paused default; the repository layer
(:mod:`src.notification.settings`) re-seeds the same key defensively if
the row is ever missing — the PK makes a duplicate impossible.

Downgrade: drop the table (the flag is operator state, nothing to
preserve on the way back).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c6e2a0b8d4f8"
down_revision: str | Sequence[str] | None = "b7e8a2c4d6f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema: the settings singleton + the seeded paused row."""
    op.create_table(
        "notification_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("sending_paused", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.PrimaryKeyConstraint("id"),
    )
    # The seed IS the point of the migration: sending starts OFF (§3.5).
    op.execute(
        sa.text("INSERT INTO notification_settings (id, sending_paused) VALUES (1, 1)")
    )


def downgrade() -> None:
    """Downgrade schema: the singleton row and its table out."""
    op.drop_table("notification_settings")
