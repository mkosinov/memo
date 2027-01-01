"""Protected storage, lookup and preparation of media-library image variants."""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import os
import shutil
import stat
import uuid
from datetime import timedelta
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING
from urllib.parse import unquote, urlsplit

from fastapi import HTTPException, Response
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import Select, delete, exists, or_, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import OperationalError

from src.core.config import settings
from src.db import db_manager
from src.models.photo import Photo
from src.models.photo_library import MediaImage
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.ext.asyncio import AsyncSession
    from starlette.datastructures import UploadFile

logger = logging.getLogger(__name__)

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_BODY_BYTES = MAX_FILE_BYTES + 1024 * 1024
MAX_PIXELS = 40_000_000
IMAGE_FORMATS = ("JPEG", "PNG", "WEBP")
VARIANT_SIZES = {"preview": 800, "large": 2000}
PROTECTED_HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
LEASE = timedelta(hours=1)
LEGACY_ROOTS = frozenset({"guests", "services", "gallery", "photos", "clients"})
_processing_slots = asyncio.Semaphore(2)


def library_error(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code, detail={"code": code, "message": message})


def _storage() -> Path:
    return Path(settings.FILES_DIR) / "photo-library"


def has_preview_file(image_id: str) -> bool:
    return (_storage() / "images" / image_id / "preview.webp").is_file()


def read_large_image(image_id: str) -> bytes:
    """Read the prepared image for a validated, ready library record."""
    return (_storage() / "images" / image_id / "large.webp").read_bytes()


def media_variant_response(image: MediaImage | None, variant: str) -> Response:
    """Serve only a ready variant that survived the calling surface's checks."""
    if image is None or image.state != "ready" or variant not in VARIANT_SIZES:
        return Response(status_code=404, headers=PROTECTED_HEADERS)
    path = _storage() / "images" / image.id / f"{variant}.webp"
    if not path.is_file():
        return Response(status_code=404, headers=PROTECTED_HEADERS)
    return FileResponse(path, media_type="image/webp", headers=PROTECTED_HEADERS)


def visible_images_query(purpose: str, *, user_id: str, master_key: str | None) -> Select[tuple[MediaImage]]:
    from src.services.photo import _activity_scope_predicate

    statement = select(MediaImage).where(MediaImage.state == "ready", MediaImage.purpose == purpose)
    scope = _activity_scope_predicate(master_key)
    if scope is None:
        return statement
    linked = select(Photo.id).where(Photo.image_id == MediaImage.id).correlate(MediaImage)
    return statement.where(
        or_(
            (MediaImage.author_id == user_id) & ~exists(linked),
            exists(linked.where(scope)),
        )
    )


async def get_ready_image(session: AsyncSession, image_id: str, purpose: str) -> MediaImage | None:
    return (await session.scalars(
        select(MediaImage).where(
            MediaImage.id == image_id,
            MediaImage.state == "ready",
            MediaImage.purpose == purpose,
        )
    )).one_or_none()


async def get_visible_image(
    session: AsyncSession,
    image_id: str,
    purpose: str,
    *,
    user_id: str,
    master_key: str | None,
) -> MediaImage | None:
    return (await session.scalars(
        visible_images_query(purpose, user_id=user_id, master_key=master_key).where(
            MediaImage.id == image_id
        )
    )).one_or_none()


def photo_library_tile(image: MediaImage) -> dict[str, str]:
    return {
        "id": image.id,
        "name": image.name,
        "preview_url": f"/api/v1/photo-library/files/{image.id}/preview?purpose={image.purpose}",
    }


async def _read_image_file(upload: UploadFile) -> bytes:
    data = await upload.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise library_error(413, "file_too_large", "Файл больше 20 МиБ")
    return data


def _sniff_format(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "JPEG"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "WEBP"
    return None


def _decode_image(data: bytes) -> Image.Image:
    expected = _sniff_format(data)
    if expected is None:
        raise library_error(415, "file_invalid_type", "Поддерживаются только JPEG, PNG и WebP")
    try:
        with Image.open(io.BytesIO(data), formats=IMAGE_FORMATS) as source:
            if source.format != expected or source.width * source.height > MAX_PIXELS:
                raise library_error(422, "photo_invalid_size", "Изображение больше 40 мегапикселей")
            if getattr(source, "is_animated", False):
                raise library_error(422, "photo_animated", "Анимированные изображения не поддерживаются")
            with ImageOps.exif_transpose(source) as oriented:
                mode = "RGBA" if oriented.has_transparency_data else "RGB"
                result = oriented.convert(mode)
                result.info.clear()
                return result
    except Image.DecompressionBombError as exc:
        raise library_error(422, "photo_invalid_size", "Изображение больше 40 мегапикселей") from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
        raise library_error(422, "photo_invalid_image", "Не удалось прочитать изображение") from exc  # noqa: RUF001


def _save_variant(image: Image.Image, size: int, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{uuid.uuid4()}.tmp")
    try:
        with image.copy() as scaled:
            scaled.thumbnail((size, size), Image.Resampling.LANCZOS)
            scaled.save(temporary, format="WEBP", quality=83)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def _write_variants(data: bytes, image_id: str) -> None:
    directory = _storage() / "images" / image_id
    with _decode_image(data) as image:
        for variant, size in VARIANT_SIZES.items():
            _save_variant(image, size, directory / f"{variant}.webp")


async def _discard_upload(session: AsyncSession, image_id: str) -> None:
    directory = _storage() / "images" / image_id
    await session.rollback()
    # Claim removal first. A failed unlink leaves a tombstone for the sweeper.
    claimed = await session.scalar(
        update(MediaImage)
        .where(MediaImage.id == image_id, MediaImage.state == "reserved")
        .values(state="removing")
        .returning(MediaImage.id)
    )
    await session.commit()
    if claimed is not None:
        await _remove_tombstone(session, image_id, directory)


async def _remove_tombstone(session: AsyncSession, image_id: str, directory: Path) -> None:
    try:
        await asyncio.to_thread(shutil.rmtree, directory)
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Photo library cleanup failed for %s", image_id, exc_info=True)
        return
    await session.execute(delete(MediaImage).where(MediaImage.id == image_id, MediaImage.state == "removing"))
    await session.commit()


async def _reserve(
    session: AsyncSession,
    *,
    author_id: str,
    operation_id: str,
    folder_id: str,
    purpose: str,
    name: str,
    digest: str,
) -> tuple[MediaImage, bool]:
    image_id = str(uuid.uuid4())
    # End the permission/folder read snapshot before trying to write SQLite/WAL.
    await session.rollback()
    reserved = await session.scalar(
        insert(MediaImage)
        .values(
            id=image_id,
            author_id=author_id,
            operation_id=operation_id,
            folder_id=folder_id,
            purpose=purpose,
            name=name,
            content_digest=digest,
            state="reserved",
            expires_at=utc_now() + LEASE,
        )
        .on_conflict_do_nothing(index_elements=["author_id", "operation_id"])
        .returning(MediaImage)
    )
    if reserved is not None:
        await session.commit()
        return reserved, True
    existing = await session.scalar(
        select(MediaImage).where(
            MediaImage.author_id == author_id,
            MediaImage.operation_id == operation_id,
        )
    )
    if existing is None:
        raise library_error(409, "photo_upload_in_progress", "Повторите загрузку")
    if (existing.content_digest, existing.folder_id, existing.purpose) != (digest, folder_id, purpose):
        raise library_error(422, "photo_upload_conflict", "Параметры загрузки изменились")
    if existing.state != "ready":
        raise library_error(409, "photo_upload_in_progress", "Загрузка уже выполняется")
    return existing, False


async def upload_photo(
    session: AsyncSession,
    *,
    upload: UploadFile,
    author_id: str,
    operation_id: str,
    folder_id: str,
    purpose: str,
    master_key: str | None,
) -> tuple[MediaImage, bool]:
    data = await _read_image_file(upload)
    name = "".join(
        char for char in PurePosixPath((upload.filename or "").replace("\\", "/")).name
        if char.isprintable()
    ).strip()[:255] or "Фото"
    digest = hashlib.sha256(data).hexdigest()
    try:
        async with _processing_slots:
            image, created = await _reserve(
                session,
                author_id=author_id,
                operation_id=operation_id,
                folder_id=folder_id,
                purpose=purpose,
                name=name,
                digest=digest,
            )
            image_id = image.id
            if not created:
                visible = await get_visible_image(
                    session, image_id, purpose, user_id=author_id, master_key=master_key
                )
                if visible is None:
                    raise HTTPException(404)
                return visible, False
            try:
                await asyncio.to_thread(_write_variants, data, image_id)
                ready = await session.scalar(
                    update(MediaImage)
                    .where(MediaImage.id == image_id, MediaImage.state == "reserved")
                    .values(state="ready", expires_at=None)
                    .returning(MediaImage)
                    .execution_options(populate_existing=True)
                )
                if ready is None:
                    raise OSError("Photo library reservation expired")
                await session.commit()
                return ready, True
            except (HTTPException, OSError, OperationalError):
                await _discard_upload(session, image_id)
                raise
    except (OSError, OperationalError) as exc:
        logger.warning("Photo library storage temporarily unavailable", exc_info=True)
        raise library_error(503, "photo_upload_unavailable", "Повторите загрузку позже") from exc


async def sweep_unfinished_uploads(session: AsyncSession) -> None:
    expired_ids = (
        await session.scalars(
            update(MediaImage)
            .where(MediaImage.state == "reserved", MediaImage.expires_at <= utc_now())
            .values(state="removing")
            .returning(MediaImage.id)
        )
    ).all()
    await session.commit()
    tombstones = (
        await session.scalars(select(MediaImage.id).where(MediaImage.state == "removing").limit(100))
    ).all()
    await session.rollback()
    for image_id in set(expired_ids).union(tombstones):
        await _remove_tombstone(session, image_id, _storage() / "images" / image_id)


async def photo_library_worker() -> None:
    while True:
        try:
            async with db_manager.async_session() as session:
                await sweep_unfinished_uploads(session)
        except (OSError, OperationalError):
            logger.warning("Photo library sweep unavailable", exc_info=True)
        await asyncio.sleep(600)


def legacy_path(filename: str) -> tuple[str, ...] | None:
    """Resolve legacy URL syntax against a fixed allowlist of local roots."""
    try:
        parsed = urlsplit(filename.strip())
    except ValueError:
        return None
    if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
        return None
    path = unquote(parsed.path).removeprefix("/")
    if path.startswith("images/"):
        path = path.removeprefix("images/")
    parts = tuple(path.split("/"))
    if any(not part or part in {".", ".."} or any(not c.isprintable() for c in part) for part in parts):
        return None
    if "\\" in path or "%" in path:
        return None
    if len(parts) == 1:
        return ("public", "guests", *parts)
    if parts[0] == "public":
        if len(parts) < 3 or parts[1] not in LEGACY_ROOTS:
            return None
        return parts
    if parts[0] in LEGACY_ROOTS:
        return ("public", *parts)
    return None


def _read_legacy(parts: tuple[str, ...]) -> tuple[bytes, Path]:
    """Open every component relative to the preceding directory without symlinks."""
    fd = os.open(settings.FILES_DIR, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        file_fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, "rb") as source:
            metadata = os.fstat(source.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > MAX_FILE_BYTES:
                raise OSError("Legacy source is not an allowed image file")
            identity = (*parts, str(metadata.st_ino), str(metadata.st_mtime_ns), str(metadata.st_size))
            key = hashlib.sha256("\0".join(identity).encode()).hexdigest()
            preview = _storage() / "legacy" / f"{key}.webp"
            return (b"" if preview.is_file() else source.read(MAX_FILE_BYTES + 1)), preview
    finally:
        os.close(fd)


def prepare_legacy_preview(filename: str) -> Path | None:
    parts = legacy_path(filename)
    if parts is None:
        return None
    try:
        data, destination = _read_legacy(parts)
        if destination.is_file():
            return destination
        if len(data) > MAX_FILE_BYTES:
            return None
        with _decode_image(data) as image:
            _save_variant(image, VARIANT_SIZES["preview"], destination)
        return destination
    except (OSError, HTTPException):
        return None


async def prepare_legacy_page(filenames: Iterable[str]) -> None:
    for filename in dict.fromkeys(filenames):
        async with _processing_slots:
            await asyncio.to_thread(prepare_legacy_preview, filename)


def legacy_photo_query(master_key: str | None) -> Select[tuple[Photo]]:
    from src.services.photo import _activity_scope_predicate

    statement = select(Photo).where(Photo.image_id.is_(None))
    scope = _activity_scope_predicate(master_key)
    return statement if scope is None else statement.where(scope)


async def get_visible_legacy_photo(
    session: AsyncSession,
    photo_id: str,
    *,
    master_key: str | None,
) -> Photo | None:
    photo = (await session.scalars(legacy_photo_query(master_key).where(Photo.id == photo_id))).one_or_none()
    if photo is None or await legacy_preview_path(photo.filename) is None:
        return None
    return photo


async def legacy_preview_path(filename: str) -> Path | None:
    async with _processing_slots:
        return await asyncio.to_thread(prepare_legacy_preview, filename)
