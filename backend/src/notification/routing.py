"""Choose the channel order before freezing a delivery root."""

from src.core.config import settings
from src.notification.channels.registry import parse_channel_priority
from src.notification.channels.telegram import TelegramChannel
from src.notification.routing_guard import real_send_allowed


async def channel_order(
    address: str, *, is_client: bool, prefer_max: bool = False,
) -> list[str]:
    priority = parse_channel_priority(settings.NOTIFICATION_CHANNEL_PRIORITY)
    if not real_send_allowed(address):
        return [name for name in priority if name not in {"telegram", "max"}] or priority
    if settings.NOTIFICATION_REAL_SEND_ALLOWLIST is not None:
        priority = [name for name in priority if name != "mock"] or priority
    if is_client and prefer_max and "max" in priority:
        return ["max", *(name for name in priority if name != "max")]
    if not is_client or not {"telegram", "max"}.issubset(priority):
        return priority
    first, second = ("max", "telegram") if await TelegramChannel().prefer_max(address) else (
        "telegram", "max"
    )
    return [first, second, *(name for name in priority if name not in {first, second})]
