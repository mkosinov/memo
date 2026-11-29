"""611 persona contract

Revision ID: d8a6f0c4e2b9
Revises: b7e4d2a8c6f1
Create Date: 2026-11-29 21:00:01.000000

#611 «one account, two personas» — revision 4, the CONTRACT half of the
expand/contract migration (batch recreations on SQLite; batch mode is
enabled in ``alembic/env.py``): the old shape is taken away now that the
backfill has copied the identity links onto the cards.

* ``users.role = 'client'`` becomes NULL — «client persona» is encoded
  as the absence of a staff role;
* ``users`` is batch-recreated without ``staff_id`` / ``client_id``
  (their unique + FK constraints go away with the columns) and with a
  nullable ``role``;
* ``sessions`` is batch-recreated with ``audience`` NOT NULL and a
  CHECK allowing exactly ``'staff'`` / ``'client'``.

``downgrade`` is the #611 downgrade boundary: BEFORE any DDL/DML it
verifies the current data can be mapped back onto the pre-#611 shape —
(a) every ``role IS NULL`` user owns a client card (to restore
``role='client'`` from) and (b) no staff card points at a NULL-role
user (a staff link requires a staff role). Shared-account data that
fails either check stops the downgrade loudly with the offending ids,
leaving the database untouched. On a clean database it restores
``users.staff_id`` / ``users.client_id`` from the reverse links with
the named constraints rebuilt EXACTLY, and NULL roles become
``'client'`` again.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'd8a6f0c4e2b9'
down_revision: str | Sequence[str] | None = 'b7e4d2a8c6f1'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Project recipe (cf. f8d2a4c6b9e1): deterministic constraint names inside
# batch_alter_table on SQLite. Every constraint on ``users`` at this point
# is already NAMED in the DDL, so reflection carries the names through the
# recreate; the convention only names anything brand-new deterministically.
FK_NAMING_CONVENTION = {
    'fk': 'fk_%(table_name)s_%(column_0_name)s',
    'uq': 'uq_%(table_name)s_%(column_0_name)s',
}

_NULL_ROLE_WITHOUT_CLIENT_SQL = (
    "SELECT u.id FROM users u"
    " WHERE u.role IS NULL"
    " AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.user_id = u.id)"
    " ORDER BY u.id"
)

_STAFF_LINK_TO_NULL_ROLE_SQL = (
    "SELECT s.id, s.user_id FROM staff s"
    " JOIN users u ON u.id = s.user_id"
    " WHERE u.role IS NULL"
    " ORDER BY s.id"
)

_ROLE_CLIENT_TO_NULL_SQL = "UPDATE users SET role = NULL WHERE role = 'client'"

_ROLE_NULL_TO_CLIENT_SQL = "UPDATE users SET role = 'client' WHERE role IS NULL"

_BACKFILL_USERS_STAFF_SQL = (
    "UPDATE users SET staff_id ="
    " (SELECT id FROM staff WHERE staff.user_id = users.id)"
)

_BACKFILL_USERS_CLIENTS_SQL = (
    "UPDATE users SET client_id ="
    " (SELECT id FROM clients WHERE clients.user_id = users.id)"
)


def _collect_downgrade_violations() -> list[str]:
    """Run the downgrade-boundary checks and return one human-readable
    line per violated category (empty list = the database can be mapped
    back onto the pre-#611 shape)."""
    bind = op.get_bind()
    violations: list[str] = []

    unmappable = [row[0] for row in bind.execute(sa.text(_NULL_ROLE_WITHOUT_CLIENT_SQL))]
    if unmappable:
        violations.append(
            "users with role IS NULL and no client card (their"
            " role='client' cannot be restored — shared-account data the"
            f" pre-#611 shape cannot represent) — user ids: {', '.join(unmappable)}"
        )

    bad_staff_links = list(bind.execute(sa.text(_STAFF_LINK_TO_NULL_ROLE_SQL)))
    if bad_staff_links:
        pairs = ", ".join(f"staff card {sid} (user {uid})" for sid, uid in bad_staff_links)
        violations.append(
            "staff cards pointing at users whose role is NULL (a staff"
            " link requires a staff role in the pre-#611 shape) —"
            f" {pairs}"
        )

    return violations


def upgrade() -> None:
    """Contract: drop the old shape, enforce the new one."""
    bind = op.get_bind()

    # (b) users batch recreation FIRST (role must already be nullable
    # when the client persona is encoded as NULL — the column is NOT
    # NULL until the recreate). Named constraints present at this
    # revision (must all be carried through the recreate):
    #   uq_users_email             UNIQUE (email)    — KEEP
    #   uq_users_phone             UNIQUE (phone)    — KEEP
    #   uq_users_staff_id          UNIQUE (staff_id) — dies with the column
    #   uq_users_client_id         UNIQUE (client_id)— dies with the column
    #   fk_users_staff_id_staff    FK(staff_id)→staff(id)    — dies with it
    #   fk_users_client_id_clients FK(client_id)→clients(id) — dies with it
    with op.batch_alter_table(
        'users', schema=None, naming_convention=FK_NAMING_CONVENTION,
    ) as batch_op:
        batch_op.alter_column('role', existing_type=sa.String(length=20), nullable=True)
        batch_op.drop_column('staff_id')
        batch_op.drop_column('client_id')

    # (a) client persona = no staff role (now that the column allows it).
    bind.execute(sa.text(_ROLE_CLIENT_TO_NULL_SQL))

    # (c) sessions batch recreation. Constraints at this revision:
    #   PK (token)                       — KEEP
    #   FOREIGN KEY(user_id)→users(id)   — KEEP
    #   index ix_sessions_user_id        — KEEP
    with op.batch_alter_table('sessions', schema=None) as batch_op:
        batch_op.alter_column(
            'audience', existing_type=sa.String(length=16), nullable=False,
        )
        batch_op.create_check_constraint(
            'ck_sessions_audience', "audience IN ('staff', 'client')",
        )


def downgrade() -> None:
    """Downgrade boundary: guard first, then restore the pre-#611 shape."""
    violations = _collect_downgrade_violations()
    if violations:
        raise RuntimeError(
            "downgrade preflight failed: the database contains #611"
            " persona data that cannot be mapped back onto the pre-#611"
            " shape (nothing was changed):"
            "\n- " + "\n- ".join(violations)
        )

    bind = op.get_bind()

    # sessions: drop the CHECK and relax NOT NULL before the expand
    # downgrade drops the column (a CHECK referencing a dropped column
    # would break the batch recreate).
    with op.batch_alter_table('sessions', schema=None) as batch_op:
        batch_op.drop_constraint('ck_sessions_audience', type_='check')
        batch_op.alter_column(
            'audience', existing_type=sa.String(length=16), nullable=True,
        )

    # Restore role='client' BEFORE the users recreate: batch mode copies
    # the rows into the new NOT NULL-role table at recreation time.
    # Safe — the preflight above proved every NULL-role user owns a
    # client card.
    bind.execute(sa.text(_ROLE_NULL_TO_CLIENT_SQL))

    # users: add the link columns back with the named constraints
    # restored EXACTLY (uq_users_phone / uq_users_email are carried
    # through by reflection — see the upgrade comment for the full list).
    with op.batch_alter_table(
        'users', schema=None, naming_convention=FK_NAMING_CONVENTION,
    ) as batch_op:
        batch_op.add_column(sa.Column('staff_id', sa.String(length=36), nullable=True))
        batch_op.add_column(sa.Column('client_id', sa.String(length=36), nullable=True))
        batch_op.create_unique_constraint('uq_users_staff_id', ['staff_id'])
        batch_op.create_unique_constraint('uq_users_client_id', ['client_id'])
        batch_op.create_foreign_key(
            'fk_users_staff_id_staff', 'staff', ['staff_id'], ['id'],
        )
        batch_op.create_foreign_key(
            'fk_users_client_id_clients', 'clients', ['client_id'], ['id'],
        )
        batch_op.alter_column('role', existing_type=sa.String(length=20), nullable=False)

    # Backfill the users-side links from the reverse relations (the
    # exact inverse of the backfill revision).
    bind.execute(sa.text(_BACKFILL_USERS_STAFF_SQL))
    bind.execute(sa.text(_BACKFILL_USERS_CLIENTS_SQL))
