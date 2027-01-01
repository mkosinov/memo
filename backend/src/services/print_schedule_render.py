"""One A4 layout for both printable schedule formats."""

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache
from io import BytesIO
from itertools import groupby
from pathlib import Path
from threading import Lock

import pypdfium2  # type: ignore[import-untyped]
import qrcode  # type: ignore[import-untyped]
from PIL import Image
from reportlab.lib.pagesizes import A4  # type: ignore[import-untyped]
from reportlab.lib.utils import ImageReader  # type: ignore[import-untyped]
from reportlab.pdfbase import pdfmetrics  # type: ignore[import-untyped]
from reportlab.pdfbase.ttfonts import TTFont  # type: ignore[import-untyped]
from reportlab.pdfgen.canvas import Canvas  # type: ignore[import-untyped]

from src.core.config import settings
from src.schemas.print_schedule_labels import AGE_PLACEHOLDER, PrintScheduleLabels
from src.services.print_logos import logo_path
from src.services.print_schedule import PrintEvent
from src.services.print_schedule_labels import default_print_labels
from src.services.print_template import TemplateLayout

_PDFIUM_LOCK = Lock()
_ASSETS = Path(__file__).with_name("print_schedule_assets")
_WIDTH, _HEIGHT = A4
_SCHEDULE_BOTTOM = 585
_REGULAR = "ScheduleRegular"
_ITALIC = "ScheduleItalic"
_DAYS = ("ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС")  # noqa: RUF001
_AGE = re.compile(r"\s*(\([^()]*\d[^()]*\b(?:лет|года?|годов)\b[^()]*\))\s*$", re.I)


class PrintScheduleOverflowError(ValueError):
    """Fixed-size text does not fit its allocated area."""


@dataclass
class PrintLayout:
    overflow: bool = False


@lru_cache(maxsize=1)
def _background() -> ImageReader:
    # The source artwork includes a fixed caption. Replace that small area
    # with the adjacent blank paper before drawing the caption as PDF text.
    with Image.open(_ASSETS / "background.jpg") as source:
        image = source.copy()
    width, height = image.size
    left, top, right, bottom = (
        round(width * .24), round(height * .665),
        round(width * .77), round(height * .695),
    )
    blank = image.crop((left, round(height * .705), right, round(height * .705) + bottom - top))
    image.paste(blank, (left, top))
    blank.close()
    return ImageReader(image)


class PrintLogoUnavailableError(OSError):
    """A managed print logo cannot be read."""


class PrintFontsUnavailableError(OSError):
    """The original typefaces have not been provisioned."""


@lru_cache(maxsize=1)
def _load_fonts() -> None:
    directory = Path(settings.FILES_DIR) / "print-fonts"
    try:
        regular = TTFont(_REGULAR, str(directory / "Noah-Regular.ttf"))
        italic = TTFont(_ITALIC, str(directory / "Athelas-Italic.ttf"))
        if regular.face.name != b"Noah-Regular" or italic.face.name != b"Athelas-Italic":
            raise ValueError("Unexpected print typeface")
    except Exception as exc:
        raise PrintFontsUnavailableError from exc
    pdfmetrics.registerFont(regular)
    pdfmetrics.registerFont(italic)


def _text(
    canvas: Canvas,
    value: str,
    x: float,
    y: float,
    size: float,
    font: str = _REGULAR,
) -> None:
    canvas.setFillColorRGB(0.13, 0.13, 0.13)
    canvas.setFont(font, size)
    canvas.drawString(x, _HEIGHT - y, value)


def _wrap(
    words: Sequence[tuple[str, str, float]],
    width: float,
    layout: PrintLayout | None = None,
) -> Iterator[list[tuple[str, str, float]]]:
    line: list[tuple[str, str, float]] = []
    used = 0.0
    for word, font, size in words:
        length = pdfmetrics.stringWidth(word, font, size)
        space = pdfmetrics.stringWidth(" ", font, size)
        if length > width:
            if layout is None:
                raise PrintScheduleOverflowError
            layout.overflow = True
            if line:
                yield line
                line, used = [], 0.0
            part = ""
            for char in word:
                if part and pdfmetrics.stringWidth(part + char, font, size) > width:
                    yield [(part, font, size)]
                    part = ""
                part += char
            line = [(part, font, size)]
            used = pdfmetrics.stringWidth(part, font, size)
            continue
        if line and used + space + length > width:
            yield line
            line, used = [], 0.0
        used += length + (space if line else 0)
        line.append((word, font, size))
    if line:
        yield line


def _centered(
    canvas: Canvas,
    value: str,
    center: float,
    baseline: float,
    width: float,
    size: float,
    layout: PrintLayout | None = None,
) -> None:
    lines = list(_wrap([(word, _REGULAR, size) for word in value.split()], width, layout))
    if len(lines) > 2:
        if layout is None:
            raise PrintScheduleOverflowError
        layout.overflow = True
    for index, line in enumerate(lines):
        text = " ".join(word for word, _, _ in line)
        x = center - pdfmetrics.stringWidth(text, _REGULAR, size) / 2
        _text(canvas, text, x, baseline + index * (size + 2), size)


def _logo(canvas: Canvas, key: str | None, x: float) -> None:
    if key is None:
        return
    try:
        with Image.open(logo_path(key), formats=("PNG", "JPEG")) as image:
            image.load()
            canvas.drawImage(
                ImageReader(image),
                x,
                _HEIGHT - 233,
                width=64,
                height=47,
                preserveAspectRatio=True,
                mask="auto",
            )
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise PrintLogoUnavailableError from exc


def _qr(canvas: Canvas, booking_url: str) -> None:
    qr = qrcode.QRCode(border=4)
    qr.add_data(booking_url)
    matrix = qr.get_matrix()
    size = 94 / len(matrix)
    canvas.setFillColorRGB(0.08, 0.08, 0.08)
    path = canvas.beginPath()
    for row, modules in enumerate(matrix):
        for column, dark in enumerate(modules):
            if dark:
                path.rect(322 + column * size, _HEIGHT - 160 - (row + 1) * size, size, size)
    canvas.drawPath(path, fill=1, stroke=0)


def _automatic_age_label(min_age: int, max_age: int | None, labels: PrintScheduleLabels) -> str:
    if min_age <= 0 and max_age is None:
        return ""
    if min_age >= 18:
        audience = labels.adults
    elif max_age is not None and max_age < 18:
        audience = labels.children
    else:
        audience = labels.mixed

    endpoint = max_age if max_age is not None else min_age
    ends_in_one = endpoint % 10 == 1 and endpoint % 100 != 11
    unit = "года" if ends_in_one else "лет"
    if max_age is None:
        pattern = labels.from_age
    elif min_age == max_age:
        pattern = labels.exact_age
        unit = "год" if ends_in_one else "лет"
        if 2 <= max_age % 10 <= 4 and not 12 <= max_age % 100 <= 14:
            unit = "года"
    elif min_age <= 0:
        pattern = labels.up_to_age
    else:
        pattern = labels.age_range

    values = {"audience": audience, "min": str(min_age), "max": str(max_age or 0), "unit": unit}
    return AGE_PLACEHOLDER.sub(lambda match: values[match[1]], pattern)


def _event_words(event: PrintEvent, labels: PrintScheduleLabels) -> list[tuple[str, str, float]]:
    title = event.title
    explicit = _AGE.search(title)
    if explicit:
        title = title[: explicit.start()]
    label = event.print_age_label or _automatic_age_label(event.min_age, event.max_age, labels)
    if not label and explicit:
        label = explicit[1]
    # Accept both plain text and a label pasted with its outer parentheses.
    if label.startswith("(") and label.endswith(")"):
        label = label[1:-1].strip()
    age = f"({label})" if label else ""
    return [(word, _REGULAR, 11.7) for word in title.split()] + [
        (word, _ITALIC, 9.0) for word in age.split()
    ]


def _schedule(
    canvas: Canvas, events: Sequence[PrintEvent], include_date: bool,
    layout: PrintLayout, labels: PrintScheduleLabels,
) -> float:
    if not events:
        _centered(canvas, "Мастер-классы не запланированы", 335, 337, 395, 11.7)
        return 337.0
    y = 337.0
    last_baseline = y
    for day, group in groupby(events, key=lambda event: event.start.date()):
        day_start = y
        if day_start + (14 if include_date else 0) > _SCHEDULE_BOTTOM:
            layout.overflow = True
        _text(canvas, _DAYS[day.weekday()], 150, y, 11.7)
        if include_date:
            label = f"{day.day} {labels.months[day.month - 1]}"
            _text(canvas, label, 166 - pdfmetrics.stringWidth(label, _REGULAR, 11.7), y + 14, 11.7)
            last_baseline = max(last_baseline, y + 14)
        for event in group:
            _text(canvas, event.start.strftime("%H:%M"), 200.7, y, 11.7)
            for line in _wrap(_event_words(event, labels), 283, layout):
                if y > _SCHEDULE_BOTTOM:
                    layout.overflow = True
                last_baseline = max(last_baseline, y)
                x = 257.0
                for word, font, size in line:
                    _text(canvas, word, x, y, size, font)
                    x += pdfmetrics.stringWidth(word + " ", font, size)
                y += 14.05
        y = max(y, day_start + (28.1 if include_date else 14.05)) + 14.05
    return last_baseline


def _template_schedule(
    canvas: Canvas, events: Sequence[PrintEvent], placement: TemplateLayout,
    include_date: bool, layout: PrintLayout, labels: PrintScheduleLabels,
) -> None:
    def x(percent: float) -> float:
        return float(_WIDTH * percent / 100)

    y = _HEIGHT * placement.start_y / 100
    bottom = _HEIGHT * (placement.bottom or 95) / 100
    size = placement.font_size
    descent = pdfmetrics.getDescent(_REGULAR, size)
    lefts = (placement.day_x, placement.time_x, placement.title_x)
    rights = (*lefts[1:], placement.right)
    for day, group in groupby(events, key=lambda event: event.start.date()):
        day_start = y
        day_rows = 1
        for index, event in enumerate(group):
            label = _DAYS[day.weekday()] if index == 0 else ""
            date_label = f"{day.day} {labels.months[day.month - 1]}" if label and include_date else ""
            time = event.start.strftime("%H:%M")
            title = [
                (word, font, size if font == _REGULAR else size * .77)
                for word, font, _ in _event_words(event, labels)
            ]
            columns = []
            for words, left, right in zip(
                ([(word, _REGULAR, size) for word in label.split()], [(time, _REGULAR, size)], title),
                lefts, rights, strict=True,
            ):
                width = x(right - left) - 2
                if width <= 0 or any(
                    pdfmetrics.stringWidth(char, font, font_size) > width
                    for word, font, font_size in words for char in word
                ):
                    layout.overflow = True
                    return
                columns.append(list(_wrap(words, width, layout)))

            if date_label:
                date_width = pdfmetrics.stringWidth(date_label, _REGULAR, size)
                date_size = min(size, size * (x(rights[0] - lefts[0]) - 2) / date_width)
                columns[0].append([(date_label, _REGULAR, date_size)])
            if index == 0:
                day_rows = len(columns[0])
            event_rows = max(1, len(columns[1]), len(columns[2]))
            visible_rows = max(event_rows, len(columns[0]))
            if y + (visible_rows - 1) * placement.line_height - descent > bottom:
                layout.overflow = True
                return

            for lines, left in zip(columns, lefts, strict=True):
                for row, line in enumerate(lines):
                    cursor = x(left)
                    for word, font, font_size in line:
                        _text(canvas, word, cursor, y + row * placement.line_height, font_size, font)
                        cursor += pdfmetrics.stringWidth(word + " ", font, font_size)
            y += event_rows * placement.line_height
        y = max(y, day_start + day_rows * placement.line_height) + placement.line_height


def render_print_schedule(
    *,
    title: str,
    hint: str | None,
    hotel_logo: str | None,
    booking_url: str,
    events: Sequence[PrintEvent],
    jpeg: bool,
    template: bytes | None = None,
    template_layout: TemplateLayout | None = None,
    include_date: bool = True,
    preview: bool = False,
    labels: PrintScheduleLabels | None = None,
) -> tuple[bytes, bool]:
    _load_fonts()
    labels = labels or default_print_labels()
    layout = PrintLayout()
    output = BytesIO()
    canvas = Canvas(output, pagesize=A4, initialFontName=_REGULAR)
    if template is not None and template_layout is not None:
        canvas.drawImage(
            ImageReader(BytesIO(template)), 0, 0, _WIDTH, _HEIGHT,
            preserveAspectRatio=True, mask="auto",
        )
        _template_schedule(canvas, events, template_layout, include_date, layout, labels)
    else:
        canvas.drawImage(_background(), 0, 0, _WIDTH, _HEIGHT)
        _logo(canvas, hotel_logo, 177)
        _qr(canvas, booking_url)
        _centered(canvas, title, 349, 280, 390, 16, layout)
        if hint:
            _centered(canvas, f"Как найти: {hint}", 389, 629, 290, 13.12, layout)
        last_baseline = _schedule(canvas, events, include_date, layout, labels)
        _centered(
            canvas, "* В другое удобное для вас время проводим индивидуальные мастер-классы",  # noqa: RUF001
            349, last_baseline + 28.1, 390, 9, layout,
        )
    canvas.showPage()
    canvas.save()
    if not jpeg and not preview:
        return output.getvalue(), layout.overflow

    dpi = 110 if preview else 300
    with _PDFIUM_LOCK, pypdfium2.PdfDocument(output.getvalue()) as pdf:
        page = pdf[0]
        bitmap = page.render(scale=dpi / 72)
        try:
            with bitmap.to_pil() as image:
                size = tuple(round(dimension * dpi / 72) for dimension in A4)
                jpeg_output = BytesIO()
                image.convert("RGB").crop((0, 0, *size)).save(
                    jpeg_output, "JPEG", quality=95, dpi=(dpi, dpi)
                )
                return jpeg_output.getvalue(), layout.overflow
        finally:
            bitmap.close()
            page.close()
