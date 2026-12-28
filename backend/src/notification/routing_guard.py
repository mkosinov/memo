"""Restrict real messaging on a stage stand restored from production data."""

from src.core.config import settings


def real_send_allowed(address: str) -> bool:
    allowlist = settings.NOTIFICATION_REAL_SEND_ALLOWLIST
    if allowlist is None:
        return True

    # Import lazily because the Telegram transport uses this guard as well.
    from src.notification.channels.base import ChannelAppError
    from src.notification.channels.telegram import normalize_phone

    try:
        return normalize_phone(address) in {number.strip() for number in allowlist.split(",")}
    except ChannelAppError:
        return False
