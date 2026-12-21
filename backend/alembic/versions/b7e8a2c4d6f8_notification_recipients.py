"""Per-recipient notification tasks + per-recipient template seeds (#817)

Revision ID: b7e8a2c4d6f8
Revises: a486c0de2026
Create Date: 2026-12-21

One new-record event fans out to up to three RECIPIENTS (client / master /
admin, spec 2026-12-21-notification-recipients-817-design.md §Данные и
миграция):

- ``notification_tasks.recipient_type`` — String(20) NOT NULL, values
  ``client | master | admin`` (CHECK ``ck_notification_tasks_recipient_type``),
  server default ``client`` — the batch table rebuild backfills every
  existing row to ``client`` without a separate UPDATE.
- ``notification_tasks.staff_id`` — the recipient's staff card for
  master/admin tasks (NULL on client tasks), FK → ``staff.id`` ON DELETE
  SET NULL — the mirror of ``client_id`` (task history survives a staff
  hard delete).
- Root deduplication reshaped: the plain-partial index on
  ``(event_id, scenario)`` is replaced IN PLACE (same name, the
  ``a486c0de2026`` / ``f3a5c7e9b1d2`` drop+create idiom) by the
  FUNCTIONAL partial index ``UNIQUE(event_id, scenario,
  COALESCE(staff_id, '')) WHERE parent_task_id IS NULL AND scenario <>
  'manual_send'`` — SQLite treats NULLs as distinct, so a plain column
  index could not dedupe client roots (``staff_id`` NULL) against each
  other; ``''`` never collides with a real id, and ``client_id`` is not
  indexed (client/master roots already differ by scenario code).
- ``notification_templates`` — 3 default rows (``channel = NULL``,
  ``is_default = 1``) with the §Шаблоны texts under FIXED uuids (the
  deterministic seed canon, ``c970adc6b3d6`` idiom); every existing
  NON-default ``new_record`` row (admin-edited channel-specific and
  universal texts) is COPIED to the equivalent
  ``event_type='new_record_client'`` row so the configured client text
  keeps working after the scenario-code switch. The original
  ``new_record`` rows stay — the manual re-send of legacy tasks still
  resolves by the old code.

Downgrade: refused while any task row carries per-recipient data
(``recipient_type <> 'client'`` or ``staff_id`` set) — older code cannot
process such tasks and mixed per-recipient roots could violate the old
plain-partial index (two admin roots of one event, distinct staff);
``a486c0de2026`` refusal precedent. The copied/seeded template rows are
deleted (edits made to the copies in the upgrade window are lost — the
originals never move).
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b7e8a2c4d6f8"
down_revision: str | Sequence[str] | None = "a486c0de2026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Fixed uuids (NOT random): default template rows enter the deterministic
# seed canon (spec §5, c970adc6b3d6 idiom) — every DB built from this
# migration carries the same ids.
_CLIENT_TEMPLATE_ID = "be4f0a65-506f-482f-80cc-0988d61282df"
_MASTER_TEMPLATE_ID = "9f8e6e67-6a37-4131-ac52-6367cef9c1ae"
_ADMIN_TEMPLATE_ID = "53711b7f-a3ee-408d-8fc5-25d17e03fffe"

# Default texts verbatim from spec §Шаблоны (universal, plain mode;
# null-tolerant via nested {% if %} only).
_NEW_RECIPIENT_TEMPLATES = (
    (
        _CLIENT_TEMPLATE_ID,
        "new_record_client",
        "Новая запись — клиенту",
        "Вы записаны{% if service %} на «{{ service.title }}»{% endif %} — "
        "{{ activity.start | fmt_dt }}{% if master %}, мастер {{ master.name }}"
        "{% endif %}{% if location %} ({{ location.title }}){% endif %}.",
    ),
    (
        _MASTER_TEMPLATE_ID,
        "new_record_master",
        "Новая запись — мастеру",
        "Новая запись{% if client %}: {{ client.name }}{% endif %} — "
        "{{ activity.start | fmt_dt }}{% if service %}, {{ service.title }}"
        "{% endif %}.{% if client %}{% if client.phone %} Телефон клиента: "
        "{{ client.phone }}.{% endif %}{% endif %}",
    ),
    (
        _ADMIN_TEMPLATE_ID,
        "new_record_admin",
        "Новая запись — администратору",
        "Онлайн-запись{% if client %}: {{ client.name }}{% endif %} — "
        "{{ activity.start | fmt_dt }}{% if service %}, {{ service.title }}"
        "{% endif %}.{% if client %}{% if client.phone %} Телефон: "
        "{{ client.phone }}.{% endif %}{% endif %}",
    ),
)


def upgrade() -> None:
    """Upgrade schema: per-recipient columns, functional root index,
    per-recipient default templates + the client-text copy."""
    # 1) Drop the old root index BEFORE the rebuild — the batch copy
    #    recreates reflected indexes, and the new definition replaces this
    #    one anyway (same name, drop+create idiom of a486c0de2026).
    op.drop_index("uq_notification_tasks_event_scenario_root", table_name="notification_tasks")

    # 2) The per-recipient columns (SQLite table rebuild; the server
    #    default backfills every existing row to 'client' during the copy).
    with op.batch_alter_table("notification_tasks", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "recipient_type",
                sa.String(length=20),
                nullable=False,
                server_default="client",
            )
        )
        batch_op.add_column(sa.Column("staff_id", sa.String(length=36), nullable=True))
        # Named FK (batch mode refuses unnamed constraint objects; SQLite
        # does not persist constraint names anyway — 4ba65fe87015 idiom).
        batch_op.create_foreign_key(
            "fk_notification_tasks_staff_id_staff",
            "staff",
            ["staff_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_check_constraint(
            "ck_notification_tasks_recipient_type",
            sa.text("recipient_type IN ('client', 'master', 'admin')"),
        )

    # 3) Root deduplication: the functional partial index (same name,
    #    new definition — mirrors the ORM __table_args__ declaration so
    #    autogenerate sees no drift).
    op.create_index(
        "uq_notification_tasks_event_scenario_root",
        "notification_tasks",
        ["event_id", "scenario", sa.text("COALESCE(staff_id, '')")],
        unique=True,
        sqlite_where=sa.text("parent_task_id IS NULL AND scenario <> 'manual_send'"),
    )

    # 4) Default templates of the three new codes (§Шаблоны, verbatim).
    for tpl_id, event_type, title, body in _NEW_RECIPIENT_TEMPLATES:
        op.execute(
            sa.text(
                "INSERT INTO notification_templates"
                " (id, event_type, channel, title, body, is_default,"
                " created_at, updated_at)"
                " VALUES (:id, :event_type, NULL, :title, :body, 1,"
                " CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
            ).bindparams(
                sa.bindparam("id", tpl_id),
                sa.bindparam("event_type", event_type),
                sa.bindparam("title", title),
                sa.bindparam("body", body),
            )
        )

    # 5) Copy admin-configured non-default new_record rows to
    #    new_record_client (channel/title/body preserved, is_default=0) —
    #    the configured CLIENT text survives the scenario-code switch.
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT channel, title, body FROM notification_templates"
            " WHERE event_type = 'new_record' AND is_default = 0"
        )
    ).fetchall()
    for row in rows:
        bind.execute(
            sa.text(
                "INSERT INTO notification_templates"
                " (id, event_type, channel, title, body, is_default,"
                " created_at, updated_at)"
                " VALUES (:id, 'new_record_client', :channel, :title, :body,"
                " 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
            ).bindparams(
                sa.bindparam("id", str(uuid.uuid4())),
                sa.bindparam("channel", row.channel),
                sa.bindparam("title", row.title),
                sa.bindparam("body", row.body),
            )
        )


def downgrade() -> None:
    """Downgrade schema: the mirror (per-recipient columns and templates
    out, plain-partial root index back)."""
    # Refuse BEFORE touching the schema while per-recipient data exists —
    # older code cannot process such tasks, and mixed per-recipient roots
    # could violate the recreated plain-partial index (a486c0de2026
    # refusal precedent).
    connection = op.get_bind()
    per_recipient = connection.execute(
        sa.text(
            "SELECT 1 FROM notification_tasks"
            " WHERE recipient_type <> 'client' OR staff_id IS NOT NULL"
            " LIMIT 1"
        )
    ).first()
    if per_recipient is not None:
        raise RuntimeError(
            "Cannot downgrade notification recipients while per-recipient "
            "tasks exist (recipient_type <> 'client' or staff_id set); "
            "stop notification processing and preserve the database."
        )

    op.drop_index("uq_notification_tasks_event_scenario_root", table_name="notification_tasks")
    op.create_index(
        "uq_notification_tasks_event_scenario_root",
        "notification_tasks",
        ["event_id", "scenario"],
        unique=True,
        sqlite_where=sa.text("parent_task_id IS NULL AND scenario <> 'manual_send'"),
    )

    # SQLite DOES keep the named CHECK in the stored table DDL — the
    # reflected constraint arrives named, drops explicitly (before the
    # columns it references; the rebuilt table must not carry a CHECK on
    # a dropped column).
    with op.batch_alter_table("notification_tasks", schema=None) as batch_op:
        batch_op.drop_constraint("ck_notification_tasks_recipient_type", type_="check")
        batch_op.drop_column("staff_id")
        batch_op.drop_column("recipient_type")

    # The seeded defaults and the copied client texts are migration
    # artifacts — removed on the way back (the original new_record rows
    # never move).
    op.execute(
        sa.text(
            "DELETE FROM notification_templates"
            " WHERE event_type IN ('new_record_client',"
            " 'new_record_master', 'new_record_admin')"
        )
    )
