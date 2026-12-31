"""Add photo library, upload operations and Photo image references (#915)."""

import sqlalchemy as sa

from alembic import op

revision = "915ab785a0d1"
down_revision = "922e9f141acf"
branch_labels = None
depends_on = None

_ROOTS = {
    "general": "49455571-50ef-46fa-b89e-71fec6854d0e",
    "painting": "f59d6431-6254-4d25-b560-c9e230e1fecf",
}


def upgrade() -> None:
    folders = op.create_table(
        "media_folders",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
        sa.Column("purpose", sa.String(12), nullable=False),
        sa.Column("parent_id", sa.String(36), sa.ForeignKey("media_folders.id")),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("name_key", sa.String(300), nullable=False),
        sa.CheckConstraint("purpose IN ('general', 'painting')", name="ck_media_folders_purpose"),
        sa.UniqueConstraint("parent_id", "name_key", name="uq_media_folder_name"),
    )
    for purpose, folder_id in _ROOTS.items():
        op.execute(
            folders.insert().values(
                id=folder_id,
                created_at=sa.func.current_timestamp(),
                updated_at=sa.func.current_timestamp(),
                purpose=purpose,
                name="Медиатека",
                name_key="медиатека",
            )
        )
    op.create_table(
        "media_images",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("created_at", sa.DateTime, nullable=False),
        sa.Column("updated_at", sa.DateTime, nullable=False),
        sa.Column("folder_id", sa.String(36), sa.ForeignKey("media_folders.id"), nullable=False),
        sa.Column("purpose", sa.String(12), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("author_id", sa.String(36), nullable=False),
        sa.Column("operation_id", sa.String(36), nullable=False),
        sa.Column("content_digest", sa.String(64), nullable=False),
        sa.Column("state", sa.String(10), nullable=False),
        sa.Column("expires_at", sa.DateTime),
        sa.CheckConstraint("purpose IN ('general', 'painting')", name="ck_media_images_purpose"),
        sa.CheckConstraint("state IN ('reserved', 'ready', 'removing')", name="ck_media_images_state"),
        sa.UniqueConstraint("author_id", "operation_id", name="uq_media_upload_operation"),
    )
    op.create_index("ix_media_images_folder_ready", "media_images", ["folder_id", "state", "created_at"])
    op.execute("ALTER TABLE photos ADD COLUMN image_id VARCHAR(36) REFERENCES media_images(id)")
    op.create_index("ix_photos_image_id", "photos", ["image_id"])


def downgrade() -> None:
    bind = op.get_bind()
    if bind.execute(sa.text("SELECT 1 FROM media_images LIMIT 1")).first() is not None:
        raise RuntimeError("Preserve photo library data before downgrading #915")
    op.drop_index("ix_photos_image_id", table_name="photos")
    op.execute("ALTER TABLE photos DROP COLUMN image_id")
    op.drop_index("ix_media_images_folder_ready", table_name="media_images")
    op.drop_table("media_images")
    op.drop_table("media_folders")
