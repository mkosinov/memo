"""Photo library folders and persisted upload operations (#915)."""

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModel

PURPOSE_CONDITION = "purpose IN ('general', 'painting')"
STATE_CONDITION = "state IN ('reserved', 'ready', 'removing')"
ROOT_IDS = {
    "general": "49455571-50ef-46fa-b89e-71fec6854d0e",
    "painting": "f59d6431-6254-4d25-b560-c9e230e1fecf",
}


class MediaFolder(AbstractModel):
    __tablename__ = "media_folders"
    __table_args__ = (
        CheckConstraint(PURPOSE_CONDITION, name="ck_media_folders_purpose"),
        UniqueConstraint("parent_id", "name_key", name="uq_media_folder_name"),
    )

    purpose: Mapped[str] = mapped_column(String(12))
    parent_id: Mapped[str | None] = mapped_column(ForeignKey("media_folders.id"))
    name: Mapped[str] = mapped_column(String(100))
    name_key: Mapped[str] = mapped_column(String(300))


class MediaImage(AbstractModel):
    __tablename__ = "media_images"
    __table_args__ = (
        CheckConstraint(PURPOSE_CONDITION, name="ck_media_images_purpose"),
        CheckConstraint(STATE_CONDITION, name="ck_media_images_state"),
        UniqueConstraint("author_id", "operation_id", name="uq_media_upload_operation"),
        Index("ix_media_images_folder_ready", "folder_id", "state", "created_at"),
    )

    folder_id: Mapped[str] = mapped_column(ForeignKey("media_folders.id"))
    purpose: Mapped[str] = mapped_column(String(12))
    name: Mapped[str] = mapped_column(String(255))
    author_id: Mapped[str] = mapped_column(String(36))
    operation_id: Mapped[str] = mapped_column(String(36))
    content_digest: Mapped[str] = mapped_column(String(64))
    state: Mapped[str] = mapped_column(String(10), default="reserved")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime)
