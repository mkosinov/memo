"""Persist proved notification send outcomes and provider receipt evidence (#591).

Revision ID: a591c0de2026
Revises: d1e3f5a7c9e1
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a591c0de2026"
down_revision: str | Sequence[str] | None = "d1e3f5a7c9e1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notification_tasks") as batch:
        batch.alter_column(
            "delivery_outcome",
            new_column_name="send_outcome",
            existing_type=sa.String(20),
            existing_nullable=True,
        )
        batch.add_column(sa.Column("provider_operation_ref", sa.String(255), nullable=True))
        batch.add_column(sa.Column("telegram_random_id", sa.BigInteger(), nullable=True))
        batch.add_column(
            sa.Column("supported_receipts", sa.JSON(), nullable=False, server_default="[]")
        )
        batch.add_column(
            sa.Column(
                "supports_idempotent_retry", sa.Boolean(), nullable=False, server_default=sa.false()
            )
        )
        batch.add_column(
            sa.Column("is_legacy", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch.add_column(sa.Column("limit_accounted_at", sa.DateTime(), nullable=True))
    op.create_index(
        "uq_notification_tasks_telegram_random_id",
        "notification_tasks",
        ["telegram_random_id"],
        unique=True,
    )

    # Older 'sent' stages prove a channel return, but retain no message ID.
    # A legacy failure is definite only when no sending stage exists and the
    # journal contains a known pre-send refusal. Everything else is unknown.
    op.execute(sa.text("UPDATE notification_tasks SET is_legacy = 1"))
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET send_outcome = 'sent' WHERE send_outcome = 'delivered'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET send_outcome = CASE WHEN "
            "EXISTS (SELECT 1 FROM notification_task_attempts a "
            "WHERE a.task_id = notification_tasks.id "
            "AND a.stage = 'failed' AND a.outcome IN "
            "('app_error', 'unavailable', 'unknown_channel')) "
            "AND NOT EXISTS (SELECT 1 FROM notification_task_attempts a "
            "WHERE a.task_id = notification_tasks.id AND a.stage = 'sending') "
            "THEN 'not_sent' ELSE 'unknown' END "
            "WHERE send_outcome = 'not_delivered'"
        )
    )
    # A legacy in-flight call has no durable idempotency key. Rollout will
    # isolate old Redis entries before any new worker starts.
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET status = 'uncertain', send_outcome = "
            "CASE WHEN id = root_task_id THEN 'unknown' ELSE send_outcome END "
            "WHERE status = 'sending'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET send_outcome = 'unknown' "
            "WHERE id = root_task_id AND COALESCE(send_outcome, '') != 'sent' "
            "AND EXISTS (SELECT 1 FROM notification_tasks child "
            "WHERE child.root_task_id = notification_tasks.id "
            "AND child.status = 'uncertain')"
        )
    )

    op.create_table(
        "notification_provider_messages",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "task_id",
            sa.String(36),
            sa.ForeignKey("notification_tasks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("channel", sa.String(50), nullable=False),
        sa.Column("account", sa.String(255), nullable=False),
        sa.Column("peer", sa.String(255), nullable=False),
        sa.Column("peer_access_hash", sa.String(255), nullable=True),
        sa.Column("message_id", sa.String(255), nullable=False),
        sa.Column("sent_at", sa.DateTime(), nullable=False),
        sa.Column("supported_receipts", sa.JSON(), nullable=False),
        sa.Column("recipient_status", sa.String(20), nullable=True),
        sa.Column("status_observed_at", sa.DateTime(), nullable=True),
        sa.Column("status_source", sa.String(100), nullable=True),
        sa.Column("next_check_at", sa.DateTime(), nullable=True),
        sa.Column("check_error", sa.String(255), nullable=True),
        sa.Column("check_failures", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_index(
        "uq_notification_provider_messages_task",
        "notification_provider_messages",
        ["task_id"],
        unique=True,
    )
    op.create_index(
        "uq_notification_provider_messages_identity",
        "notification_provider_messages",
        ["channel", "account", "peer", "message_id"],
        unique=True,
    )
    op.create_index(
        "ix_notification_provider_messages_next_check",
        "notification_provider_messages",
        ["next_check_at"],
    )

    op.create_table(
        "notification_provider_facts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "message_id",
            sa.String(36),
            sa.ForeignKey("notification_provider_messages.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("fact_key", sa.String(255), nullable=False, unique=True),
        sa.Column("kind", sa.String(30), nullable=False),
        sa.Column("source", sa.String(100), nullable=False),
        sa.Column("provider_at", sa.DateTime(), nullable=True),
        sa.Column("observed_at", sa.DateTime(), nullable=False),
        sa.Column("reason_code", sa.String(100), nullable=True),
    )
    op.create_table(
        "notification_pending_facts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "operation_id",
            sa.String(36),
            sa.ForeignKey("notification_tasks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("channel", sa.String(50), nullable=False),
        sa.Column("account", sa.String(255), nullable=False),
        sa.Column("peer", sa.String(255), nullable=False),
        sa.Column("message_id", sa.String(255), nullable=True),
        sa.Column("fact_key", sa.String(255), nullable=False, unique=True),
        sa.Column("kind", sa.String(30), nullable=False),
        sa.Column("source", sa.String(100), nullable=False),
        sa.Column("observed_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("reason_code", sa.String(100), nullable=True),
    )
    op.create_index(
        "ix_notification_pending_facts_expires", "notification_pending_facts", ["expires_at"]
    )


def downgrade() -> None:
    conn = op.get_bind()
    unsafe = conn.execute(
        sa.text(
            "SELECT 1 FROM notification_tasks WHERE status IN ('submitted','uncertain') "
            "OR send_outcome = 'unknown' LIMIT 1"
        )
    ).first()
    for table in (
        "notification_provider_messages",
        "notification_provider_facts",
        "notification_pending_facts",
    ):
        unsafe = unsafe or conn.execute(sa.text(f"SELECT 1 FROM {table} LIMIT 1")).first()
    if unsafe:
        raise RuntimeError(
            "#591 downgrade would discard unknown outcomes or provider evidence; keep the new schema"
        )

    op.drop_index("ix_notification_pending_facts_expires", table_name="notification_pending_facts")
    op.drop_table("notification_pending_facts")
    op.drop_table("notification_provider_facts")
    op.drop_index(
        "ix_notification_provider_messages_next_check", table_name="notification_provider_messages"
    )
    op.drop_index(
        "uq_notification_provider_messages_identity", table_name="notification_provider_messages"
    )
    op.drop_index(
        "uq_notification_provider_messages_task", table_name="notification_provider_messages"
    )
    op.drop_table("notification_provider_messages")
    op.drop_index("uq_notification_tasks_telegram_random_id", table_name="notification_tasks")
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET send_outcome = 'delivered' WHERE send_outcome = 'sent'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE notification_tasks SET send_outcome = 'not_delivered' WHERE send_outcome = 'not_sent'"
        )
    )
    with op.batch_alter_table("notification_tasks") as batch:
        batch.drop_column("limit_accounted_at")
        batch.drop_column("is_legacy")
        batch.drop_column("supports_idempotent_retry")
        batch.drop_column("supported_receipts")
        batch.drop_column("telegram_random_id")
        batch.drop_column("provider_operation_ref")
        batch.alter_column(
            "send_outcome", new_column_name="delivery_outcome", existing_type=sa.String(20)
        )
