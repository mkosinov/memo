"""Add online-payment destinations to locations.

Revision ID: f3c7b1e5a9d2
Revises: a6c8e0f2b4d6
"""

import sqlalchemy as sa
from alembic import op

revision = "f3c7b1e5a9d2"
down_revision = "a6c8e0f2b4d6"
branch_labels = None
depends_on = None

PAYMENT_URLS = {
    "erbelia": "https://yookassa.ru/my/i/Z3e2ggyKPj-h/l",
    "grand": "https://yookassa.ru/my/i/arP4sFJ1wqeS/l",
    "1389": "https://yookassa.ru/my/i/arP5CAsclovJ/l",
    "alpika": "https://yookassa.ru/my/i/arP4HR14pqyy/l",
}


def upgrade() -> None:
    op.add_column("locations", sa.Column("payment_redirect_url", sa.Text(), nullable=True))
    for short_title, url in PAYMENT_URLS.items():
        op.execute(
            sa.text(
                "UPDATE locations SET payment_redirect_url = :url "
                "WHERE lower(trim(short_title)) = :short_title"
            ).bindparams(url=url, short_title=short_title)
        )


def downgrade() -> None:
    op.drop_column("locations", "payment_redirect_url")
