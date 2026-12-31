"""Staff media-library navigation, uploads and protected image previews."""

from __future__ import annotations

import base64
import binascii
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError
from starlette.datastructures import FormData, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from src.auth.permissions import (
    AuthedUser,
    has_permission,
    require_admin,
    require_permission,
    require_session,
    verify_fetch_metadata,
    verify_origin,
)
from src.auth.scope import ScopeContext, get_scope
from src.core.config import settings
from src.db import SessionDep  # noqa: TC001 — FastAPI resolves this at runtime
from src.models.photo import Photo
from src.models.photo_library import ROOT_IDS, MediaFolder, MediaImage
from src.services import photo_library as library

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, AsyncIterator

router = APIRouter(tags=["photo-library"])
painting_files_router = APIRouter(tags=["photo-library"])

Purpose = Literal["general", "painting"]
Scope = Annotated[ScopeContext, Depends(get_scope)]
User = Annotated[AuthedUser, Depends(require_session)]

PAGE_SIZE = 40
LEGACY_ROOT = "legacy-folder"
LEGACY_LABEL = "Ранее добавленные"
READ_PHOTOS = require_permission("photos:read")
WRITE_PHOTOS = require_permission("photos:write")
WRITE_GUARDS = [Depends(verify_fetch_metadata), Depends(verify_origin)]


class FolderCreate(BaseModel):
    purpose: Purpose
    parent_id: str = Field(max_length=100)
    name: str = Field(max_length=100)


async def _authorize(purpose: Purpose, user: AuthedUser, *, write: bool = False) -> None:
    if purpose == "painting":
        await require_admin(user)
    elif write:
        await WRITE_PHOTOS(user)
    else:
        await READ_PHOTOS(user)


def _root(purpose: Purpose) -> MediaFolder:
    return MediaFolder(
        id=ROOT_IDS[purpose], purpose=purpose, name="Медиатека", name_key="медиатека"
    )


async def _ensure_root(session: SessionDep, purpose: Purpose) -> None:
    root = _root(purpose)
    await session.execute(
        insert(MediaFolder)
        .values(id=root.id, purpose=root.purpose, name=root.name, name_key=root.name_key)
        .on_conflict_do_nothing(index_elements=["id"])
    )
    await session.commit()


async def _folder(session: SessionDep, folder_id: str, purpose: Purpose) -> MediaFolder:
    if folder_id == ROOT_IDS[purpose]:
        return _root(purpose)
    folder = await session.get(MediaFolder, folder_id)
    if folder is None or folder.purpose != purpose:
        raise HTTPException(404)
    return folder


def _folder_tile(folder: MediaFolder) -> dict[str, str]:
    return {"id": folder.id, "name": folder.name}


async def _breadcrumbs(session: SessionDep, folder: MediaFolder, purpose: Purpose) -> list[dict[str, str]]:
    crumbs = [_folder_tile(folder)]
    while folder.parent_id is not None:
        folder = await _folder(session, folder.parent_id, purpose)
        crumbs.append(_folder_tile(folder))
    return list(reversed(crumbs))


def _legacy_token(parts: tuple[str, ...]) -> str:
    if not parts:
        return LEGACY_ROOT
    encoded = base64.urlsafe_b64encode("/".join(parts).encode()).decode().rstrip("=")
    return f"{LEGACY_ROOT}:{encoded}"


def _legacy_prefix(folder_id: str) -> tuple[str, ...]:
    if folder_id == LEGACY_ROOT:
        return ()
    prefix = folder_id.removeprefix(f"{LEGACY_ROOT}:")
    try:
        # Only tokens emitted by _legacy_token are accepted.
        decoded = tuple(base64.urlsafe_b64decode(prefix + "=" * (-len(prefix) % 4)).decode().split("/"))
    except (ValueError, UnicodeError, binascii.Error) as exc:
        raise HTTPException(404) from exc
    if _legacy_token(decoded) != folder_id:
        raise HTTPException(404)
    return decoded


async def _legacy_page(
    session: SessionDep,
    folder_id: str,
    scope: ScopeContext,
    page: int,
    background_tasks: BackgroundTasks,
) -> dict[str, object]:
    prefix = _legacy_prefix(folder_id)
    photos = (
        await session.scalars(
            library.legacy_photo_query(scope.master_key).order_by(Photo.created_at.desc(), Photo.id)
        )
    ).all()
    children: set[str] = set()
    direct: list[Photo] = []
    matches = not prefix
    for photo in photos:
        path = library.legacy_path(photo.filename)
        directories = path[1:-1] if path else ()
        if directories[: len(prefix)] != prefix:
            continue
        matches = True
        if len(directories) > len(prefix):
            children.add(directories[len(prefix)])
        else:
            direct.append(photo)
    if not matches:
        raise HTTPException(404)
    crumbs = [
        _folder_tile(_root("general")),
        {"id": LEGACY_ROOT, "name": LEGACY_LABEL},
        *[
            {"id": _legacy_token(prefix[:index]), "name": part}
            for index, part in enumerate(prefix, start=1)
        ],
    ]
    folders = [
        {"id": _legacy_token((*prefix, child)), "name": child}
        for child in sorted(children, key=lambda value: (value.casefold(), value))
    ]
    offset = (page - 1) * PAGE_SIZE
    folder_page = folders[offset : offset + PAGE_SIZE]
    file_offset = max(offset - len(folders), 0)
    file_page = direct[file_offset : file_offset + PAGE_SIZE - len(folder_page)]
    background_tasks.add_task(library.prepare_legacy_page, [photo.filename for photo in file_page])
    return {
        "folder_id": folder_id,
        "breadcrumbs": crumbs,
        "folders": folder_page,
        "files": [
            {
                "id": f"legacy:{photo.id}",
                "name": photo.filename.rsplit("/", 1)[-1],
                "preview_url": f"/api/v1/photo-library/legacy/{photo.id}/preview",
            }
            for photo in file_page
        ],
        "has_more": len(folders) + len(direct) > offset + PAGE_SIZE,
        "writable": False,
        "can_create_folder": False,
    }


@router.get("")
async def list_folder(
    session: SessionDep,
    user: User,
    scope: Scope,
    background_tasks: BackgroundTasks,
    purpose: Purpose = "general",
    folder_id: Annotated[str | None, Query(max_length=4096)] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
) -> dict[str, object]:
    await _authorize(purpose, user)
    folder_id = folder_id or ROOT_IDS[purpose]
    if folder_id == LEGACY_ROOT or folder_id.startswith(f"{LEGACY_ROOT}:"):
        if purpose != "general":
            raise HTTPException(404)
        return await _legacy_page(session, folder_id, scope, page, background_tasks)

    folder = await _folder(session, folder_id, purpose)
    folders = [
        _folder_tile(child)
        for child in (
            await session.scalars(
                select(MediaFolder)
                .where(MediaFolder.purpose == purpose, MediaFolder.parent_id == folder.id)
                .order_by(MediaFolder.name_key, MediaFolder.id)
            )
        )
    ]
    if purpose == "general" and folder.parent_id is None:
        folders.append({"id": LEGACY_ROOT, "name": LEGACY_LABEL})
        folders.sort(key=lambda child: (child["name"].casefold(), child["id"]))

    offset = (page - 1) * PAGE_SIZE
    folder_page = folders[offset : offset + PAGE_SIZE]
    available_slots = PAGE_SIZE - len(folder_page)
    files = (
        await session.scalars(
            library.visible_images_query(purpose, user_id=scope.user_id, master_key=scope.master_key)
            .where(MediaImage.folder_id == folder_id)
            .order_by(MediaImage.created_at.desc(), MediaImage.id)
            .offset(max(offset - len(folders), 0))
            .limit(available_slots + 1)
        )
    ).all()
    return {
        "folder_id": folder.id,
        "breadcrumbs": await _breadcrumbs(session, folder, purpose),
        "folders": folder_page,
        "files": [library.photo_library_tile(image) for image in files[:available_slots]],
        "has_more": len(folders) > offset + PAGE_SIZE or len(files) > available_slots,
        "writable": settings.PHOTO_LIBRARY_UPLOADS_ENABLED and (
            purpose == "painting" or has_permission(user.permissions, "photos:write")
        ),
        "can_create_folder": scope.master_key is None,
    }


@router.post("/folders", status_code=201, dependencies=WRITE_GUARDS)
async def create_folder(
    session: SessionDep, user: Annotated[AuthedUser, Depends(require_admin)], body: FolderCreate
) -> dict[str, str]:
    await _authorize(body.purpose, user, write=True)
    name = body.name.strip()
    if not name or name in {".", ".."} or any(not c.isprintable() or c in "/\\" for c in name):
        raise library.library_error(422, "photo_folder_invalid_name", "Некорректное имя папки")
    parent = await _folder(session, body.parent_id, body.purpose)
    parent_id = parent.id
    await session.rollback()
    if parent_id == ROOT_IDS[body.purpose]:
        await _ensure_root(session, body.purpose)
    folder = MediaFolder(parent_id=parent_id, purpose=body.purpose, name=name, name_key=name.casefold())
    session.add(folder)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise library.library_error(409, "photo_folder_duplicate", "Папка с таким именем уже есть") from exc  # noqa: RUF001
    return _folder_tile(folder)


class _BodyTooLarge(MultiPartException):
    pass


@asynccontextmanager
async def _upload_form(request: Request) -> AsyncIterator[FormData]:
    def too_large() -> HTTPException:
        return library.library_error(413, "file_too_large", "Файл больше 20 МиБ")

    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            length = int(content_length)
        except ValueError as exc:
            raise HTTPException(422, "Некорректный Content-Length") from exc
        if length > library.MAX_BODY_BYTES:
            raise too_large()
    if not request.headers.get("content-type", "").startswith("multipart/form-data"):
        raise library.library_error(422, "photo_upload_invalid", "Требуется multipart")

    async def stream() -> AsyncGenerator[bytes, None]:
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > library.MAX_BODY_BYTES:
                # The multipart parser catches this class and closes temporary files.
                raise _BodyTooLarge("Photo upload body limit exceeded")
            yield chunk

    parser = MultiPartParser(request.headers, stream(), max_files=1, max_fields=3, max_part_size=4096)
    try:
        form = await parser.parse()
    except _BodyTooLarge as exc:
        raise too_large() from exc
    except MultiPartException as exc:
        raise library.library_error(422, "photo_upload_invalid", "Некорректные параметры загрузки") from exc
    try:
        yield form
    finally:
        await form.close()


@router.post("/upload", status_code=201, dependencies=WRITE_GUARDS)
async def upload_photo(
    request: Request,
    response: Response,
    session: SessionDep,
    user: User,
    scope: Scope,
) -> dict[str, str]:
    if not settings.PHOTO_LIBRARY_UPLOADS_ENABLED:
        raise library.library_error(503, "photo_upload_unavailable", "Загрузка временно недоступна")
    # Reject unauthorised staff before parsing potentially large multipart bodies.
    await READ_PHOTOS(user)
    async with _upload_form(request) as form:
        input_purpose = form.get("purpose")
        folder_id = form.get("folder_id")
        operation_id = form.get("operation_id")
        file = form.get("file")
        if (
            input_purpose not in ("general", "painting")
            or not isinstance(folder_id, str)
            or not isinstance(operation_id, str)
            or not isinstance(file, UploadFile)
        ):
            raise library.library_error(422, "photo_upload_invalid", "Некорректные параметры загрузки")
        purpose: Purpose = "painting" if input_purpose == "painting" else "general"
        try:
            operation_id = str(UUID(operation_id))
        except ValueError as exc:
            raise library.library_error(422, "photo_upload_invalid", "Некорректный номер загрузки") from exc

        await _authorize(purpose, user, write=True)
        await _folder(session, folder_id, purpose)
        if folder_id == ROOT_IDS[purpose]:
            await session.rollback()
            await _ensure_root(session, purpose)
        image, created = await library.upload_photo(
            session,
            upload=file,
            author_id=scope.user_id,
            operation_id=operation_id,
            folder_id=folder_id,
            purpose=purpose,
            master_key=scope.master_key,
        )
        response.status_code = 201 if created else 200
        return library.photo_library_tile(image)


@router.get("/files/{image_id}/preview", response_model=None)
async def grid_preview(
    session: SessionDep, user: User, scope: Scope, image_id: str, purpose: Purpose = "general"
) -> Response:
    await _authorize(purpose, user)
    image = await library.get_visible_image(
        session, image_id, purpose, user_id=scope.user_id, master_key=scope.master_key
    )
    return library.media_variant_response(image, "preview")


@router.get("/legacy/{photo_id}/preview", response_model=None)
async def legacy_preview(session: SessionDep, user: User, scope: Scope, photo_id: str) -> Response:
    await _authorize("general", user)
    photo = await session.scalar(library.legacy_photo_query(scope.master_key).where(Photo.id == photo_id))
    path = None if photo is None else await library.legacy_preview_path(photo.filename)
    if path is None:
        return Response(status_code=404, headers=library.PROTECTED_HEADERS)
    return FileResponse(path, media_type="image/webp", headers=library.PROTECTED_HEADERS)


@painting_files_router.get("/painting-photos/{photo_id}/file/{variant}", response_model=None)
async def painting_file(
    session: SessionDep, _user: Annotated[AuthedUser, Depends(require_admin)], photo_id: str, variant: str
) -> Response:
    return library.media_variant_response(await library.get_ready_image(session, photo_id, "painting"), variant)
