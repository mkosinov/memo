"""Store sanitized print logos in the managed file directory."""

import logging
import os
import re
from io import BytesIO
from pathlib import Path
from typing import Literal
from uuid import uuid4

from PIL import Image, UnidentifiedImageError

from src.core.config import settings

LogoKind = Literal["hotel", "studio"]
MAX_LOGO_BYTES = 5 * 1024 * 1024
MAX_LOGO_SIDE = 2048
_KEY = re.compile(r"[0-9a-f-]{36}-(?:hotel|studio)-[0-9a-f]{32}\.(?:png|jpg)")
logger = logging.getLogger(__name__)


class InvalidPrintLogoError(ValueError):
    """The logo could not be decoded or exceeds its image dimensions."""


class PrintLogoTooLargeError(ValueError):
    """The original or sanitized logo exceeds the storage limit."""


def logo_path(key: str) -> Path:
    if not _KEY.fullmatch(key):
        raise FileNotFoundError("Invalid print logo key")
    return Path(settings.FILES_DIR) / "print-logos" / key


def save_print_logo(raw: bytes, location_id: str, kind: LogoKind) -> str:
    if len(raw) > MAX_LOGO_BYTES:
        raise PrintLogoTooLargeError
    output = BytesIO()
    try:
        with Image.open(BytesIO(raw), formats=("PNG", "JPEG")) as source:
            if max(source.size) > MAX_LOGO_SIDE:
                raise InvalidPrintLogoError
            image_format = source.format
            mode = "RGBA" if image_format == "PNG" else "RGB"
            with source.convert(mode) as image:
                image.info.clear()
                image.save(output, format=image_format, optimize=True)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise InvalidPrintLogoError from exc
    if output.tell() > MAX_LOGO_BYTES:
        raise PrintLogoTooLargeError
    extension = "png" if image_format == "PNG" else "jpg"
    key = f"{location_id}-{kind}-{uuid4().hex}.{extension}"
    destination = logo_path(key)
    destination.parent.mkdir(parents=True, exist_ok=True)
    staging = destination.with_suffix(".tmp")
    try:
        staging.write_bytes(output.getbuffer())
        os.replace(staging, destination)
    finally:
        staging.unlink(missing_ok=True)
    return key


def delete_print_logo(key: str | None) -> None:
    if key is None:
        return
    try:
        logo_path(key).unlink(missing_ok=True)
    except OSError:
        logger.exception("Could not remove managed print logo %s", key)
