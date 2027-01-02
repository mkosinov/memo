"""Placement and validation for location print templates."""

from io import BytesIO

from PIL import Image
from pydantic import BaseModel, Field, model_validator


class TemplateLayout(BaseModel):
    day_x: float = Field(default=25, ge=0, lt=100)
    time_x: float = Field(default=34, ge=0, lt=100)
    title_x: float = Field(default=43, ge=0, lt=100)
    start_y: float = Field(default=40, ge=0, lt=100)
    bottom: float | None = Field(default=None, gt=0, le=100)
    right: float = Field(default=92, gt=0, le=100)
    font_size: float = Field(default=12, ge=6, le=36)
    line_height: float = Field(default=16, ge=8, le=60)

    @model_validator(mode="after")
    def check_columns(self) -> "TemplateLayout":
        if not self.day_x < self.time_x < self.title_x < self.right:
            raise ValueError("Колонки должны идти слева направо")
        if self.bottom is not None and self.start_y >= self.bottom:
            raise ValueError("Нижняя граница должна быть ниже первой строки")
        if self.line_height < self.font_size:
            raise ValueError("Интервал строк должен быть не меньше размера шрифта")
        return self


class TemplateSelection(BaseModel):
    image_id: str = Field(max_length=100)
    layout: TemplateLayout


def valid_template(raw: bytes) -> bool:
    try:
        with Image.open(BytesIO(raw), formats=("WEBP",)) as image:
            width, height = image.size
            image.load()
            return abs(width / height - 210 / 297) < 0.015
    except (OSError, ValueError, ZeroDivisionError, Image.DecompressionBombError):
        return False
