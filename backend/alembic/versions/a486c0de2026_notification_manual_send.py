"""Allow independent manual notification roots and remove unused resend_of.

Revision ID: a486c0de2026
Revises: a591c0de2026
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a486c0de2026"
down_revision: str | Sequence[str] | None = "a591c0de2026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("uq_notification_tasks_event_scenario_root", table_name="notification_tasks")
    with op.batch_alter_table("notification_tasks") as batch:
        batch.drop_column("resend_of")
    op.create_index(
        "uq_notification_tasks_event_scenario_root",
        "notification_tasks",
        ["event_id", "scenario"],
        unique=True,
        sqlite_where=sa.text("parent_task_id IS NULL AND scenario <> 'manual_send'"),
    )


def downgrade() -> None:
    # Older code cannot process a manual root. Refuse before touching the
    # schema, including the case of only one manual root.
    connection = op.get_bind()
    manual = connection.execute(
        sa.text("SELECT 1 FROM notification_tasks WHERE scenario = 'manual_send' LIMIT 1")
    ).first()
    if manual is not None:
        raise RuntimeError(
            "Cannot downgrade notification manual send while manual_send tasks exist; "
            "stop notification processing and preserve the database."
        )
    op.drop_index("uq_notification_tasks_event_scenario_root", table_name="notification_tasks")
    with op.batch_alter_table("notification_tasks") as batch:
        batch.add_column(sa.Column("resend_of", sa.String(36), nullable=True))
    op.create_index(
        "uq_notification_tasks_event_scenario_root",
        "notification_tasks",
        ["event_id", "scenario"],
        unique=True,
        sqlite_where=sa.text("parent_task_id IS NULL"),
    )
