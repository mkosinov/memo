"""Load shared print wording, with bundled defaults for new installations."""

from functools import lru_cache
from pathlib import Path

from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.models.print_schedule_settings import PrintScheduleSettings
from src.schemas.print_schedule_labels import PrintScheduleLabels


@lru_cache(maxsize=1)
def default_print_labels() -> PrintScheduleLabels:
    path = Path(__file__).with_name("print_schedule_assets") / "labels.ru.json"
    return PrintScheduleLabels.model_validate_json(path.read_text(encoding="utf-8"))


async def get_print_labels(session: AsyncSession) -> PrintScheduleLabels:
    saved = await session.get(PrintScheduleSettings, 1)
    return PrintScheduleLabels.model_validate(saved.labels) if saved is not None else default_print_labels()


async def save_print_labels(session: AsyncSession, labels: PrintScheduleLabels) -> None:
    data = labels.model_dump(mode="json")
    statement = insert(PrintScheduleSettings).values(id=1, labels=data)
    await session.execute(statement.on_conflict_do_update(index_elements=["id"], set_={"labels": data}))
    await session.commit()
