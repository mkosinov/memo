'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { apiResponse, type PrintTemplateSelection } from '@memo/api-client';
import { libraryPreviewSrc } from '@/app/components/shared/media-library/mediaLibraryApi';
import { MediaLibrary } from '@/app/components/shared/media-library/MediaLibrary';
import { parseApiError } from '@/app/lib/api/parseApiError';

const defaults = {
  x: 0.15, y: 0.38, width: 0.75, height: 0.35,
  day_end: 0.22, time_end: 0.38, font_size: 12, line_height: 16,
};
type Layout = typeof defaults & { image_id: string };
type Handle = 'draw' | 'move' | 'resize' | 'day_end' | 'time_end';
type Point = { x: number; y: number };
type Drag = { handle: Handle; start: Point; initial: Layout };

const button = 'rounded border border-line px-3 py-2 text-sm disabled:opacity-50';
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const percent = (value: number) => `${100 * value}%`;

export interface PrintTemplateLayout {
  day_x: number;
  time_x: number;
  title_x: number;
  start_y: number;
  right: number;
  bottom?: number | null;
  font_size: number;
  line_height: number;
}

function fromTemplate(imageId: string, value?: PrintTemplateLayout | null): Layout {
  if (!value) return { ...defaults, image_id: imageId };
  const width = value.right - value.day_x;
  return {
    image_id: imageId,
    x: value.day_x / 100,
    y: value.start_y / 100,
    width: width / 100,
    height: ((value.bottom ?? (value.start_y < 95 ? 95 : 100)) - value.start_y) / 100,
    day_end: (value.time_x - value.day_x) / width,
    time_end: (value.title_x - value.day_x) / width,
    font_size: value.font_size,
    line_height: value.line_height,
  };
}

function toTemplate(value: Layout) {
  return {
    image_id: value.image_id,
    layout: {
      day_x: value.x * 100,
      time_x: (value.x + value.width * value.day_end) * 100,
      title_x: (value.x + value.width * value.time_end) * 100,
      start_y: value.y * 100,
      right: Math.min(100, (value.x + value.width) * 100),
      bottom: Math.min(100, (value.y + value.height) * 100),
      font_size: value.font_size,
      line_height: value.line_height,
    },
  };
}

export function PrintTemplateField({
  locationId, imageId, layout: initialLayout, onChange, disabled,
}: {
  locationId: string;
  imageId?: string | null;
  layout?: PrintTemplateLayout | null;
  onChange: (selection: PrintTemplateSelection | null) => void;
  disabled: boolean;
}) {
  const path = `/api/v1/locations/${encodeURIComponent(locationId)}/print-template`;
  const [library, setLibrary] = useState(false);
  const titleId = useId();
  const editor = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [layout, setLayout] = useState<Layout | null>(() => imageId ? fromTemplate(imageId, initialLayout) : null);
  const [previewError, setPreviewError] = useState('');
  const [preview, setPreview] = useState('');
  const [overflow, setOverflow] = useState(false);
  const background = layout && libraryPreviewSrc(
    `/api/v1/photo-library/files/${encodeURIComponent(layout.image_id)}/preview?purpose=general`,
  );
  const [dates, setDates] = useState(true);
  const [dragging, setDragging] = useState(false);
  const displayedImage = dragging ? background : preview || background;
  const sheet = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const blob = useRef('');

  useEffect(() => () => {
    URL.revokeObjectURL(blob.current);
    blob.current = '';
  }, []);

  useEffect(() => {
    if (!layout || dragging) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setPreviewError('');
      try {
        const response = await apiResponse(`${path}/preview?include_date=${dates}`, {
          method: 'POST', body: JSON.stringify(toTemplate(layout)), signal: controller.signal,
        });
        const image = await response.blob();
        if (controller.signal.aborted) return;
        URL.revokeObjectURL(blob.current);
        blob.current = URL.createObjectURL(image);
        setPreview(blob.current);
        setOverflow(response.headers.get('X-Print-Schedule-Overflow') === 'true');
      } catch (failure) {
        if (!controller.signal.aborted) {
          setPreview('');
          setOverflow(false);
          setPreviewError(parseApiError(failure).message);
        }
      }
    }, 180);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [path, layout, dates, dragging]);

  function changeLayout(next: Layout | null) {
    setLayout(next);
    onChange(next ? toTemplate(next) : null);
    if (!next) {
      setPreview('');
      setPreviewError('');
      setOverflow(false);
    }
  }

  function point(event: PointerEvent): Point {
    const rect = sheet.current!.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
    };
  }

  function startDrag(event: PointerEvent, handle: Handle) {
    if (!layout || disabled || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    sheet.current?.setPointerCapture(event.pointerId);
    drag.current = { handle, start: point(event), initial: layout };
    setDragging(true);
  }

  function moveDrag(event: PointerEvent) {
    if (!drag.current || !event.isPrimary) return;
    const { handle, start, initial } = drag.current;
    const { x, y } = point(event);
    adjustLayout(handle, initial, x - start.x, y - start.y, start);
  }

  function adjustLayout(handle: Handle, initial: Layout, dx: number, dy: number, start: Point) {
    let changes: Partial<Layout>;
    switch (handle) {
      case 'draw': {
        const width = Math.max(0.15, Math.abs(dx));
        const height = Math.max(0.05, Math.abs(dy));
        changes = { width, height, x: Math.min(start.x + dx, start.x, 1 - width), y: Math.min(start.y + dy, start.y, 1 - height) };
        break;
      }
      case 'move':
        changes = { x: clamp(initial.x + dx, 0, 1 - initial.width), y: clamp(initial.y + dy, 0, 1 - initial.height) };
        break;
      case 'resize':
        changes = { width: clamp(initial.width + dx, Math.min(0.15, initial.width), 1 - initial.x), height: clamp(initial.height + dy, Math.min(0.05, initial.height), 1 - initial.y) };
        break;
      case 'day_end':
        changes = { day_end: clamp(initial.day_end + dx / initial.width, 0.01, initial.time_end - 0.01) };
        break;
      case 'time_end':
        changes = { time_end: clamp(initial.time_end + dx / initial.width, initial.day_end + 0.01, 0.99) };
        break;
    }
    changeLayout({ ...initial, ...changes });
  }

  function stopDrag() {
    if (drag.current?.handle === 'draw') setDrawing(false);
    drag.current = null;
    setDragging(false);
  }

  function nudge(event: KeyboardEvent, handle: Exclude<Handle, 'draw'>) {
    if (!layout || disabled) return;
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const delta = offsets[event.key];
    if (!delta) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.02 : 0.005;
    adjustLayout(handle, layout, delta[0] * step, delta[1] * step, { x: 0, y: 0 });
  }

  return (
    <fieldset className="space-y-3 rounded-lg border border-line p-3 text-sm">
      <legend className="px-1 font-medium">Печатный макет расписания</legend>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={disabled} onClick={() => setLibrary(true)}>
          {layout ? 'Заменить изображение' : 'Выбрать изображение'}
        </button>
        {layout && <button type="button" className={button} disabled={disabled} onClick={() => changeLayout(null)}>Удалить выбранный макет</button>}
      </div>
      <p>Выберите готовое изображение A4 с логотипами и QR-кодом. Поддерживаются PNG, JPEG и WebP.</p>
      {layout && <button type="button" className={button} disabled={disabled}
        onClick={() => editor.current?.showModal()}>Открыть редактор на весь экран</button>}
      <dialog ref={editor} aria-labelledby={titleId}
        onClose={() => { stopDrag(); setDrawing(false); }}
        className="fixed inset-0 m-0 h-[100dvh] w-screen max-h-none max-w-none bg-white p-0 text-ink">
        {layout && (
          <div className="flex h-full flex-col">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
              <div>
                <h2 id={titleId} className="font-semibold">Печатный макет расписания</h2>
                <p className="text-xs text-ink-light">Изменения сохраняются вместе с карточкой локации.</p>
              </div>
              <button type="button" className={button} onClick={() => editor.current?.close()}>Готово</button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div className="shrink-0 space-y-3 overflow-auto border-line p-3 max-md:max-h-[38dvh] max-md:border-b md:w-72 md:border-r">
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={button} disabled={disabled} aria-pressed={drawing}
                    onClick={() => setDrawing((value) => !value)}>{drawing ? 'Отменить выделение' : 'Выделить заново'}</button>
                  <button type="button" className={button} aria-pressed={zoom}
                    onClick={() => setZoom((value) => !value)}>{zoom ? 'Уместить лист' : 'Увеличить лист'}</button>
                </div>
                <div className="grid gap-3 max-md:grid-cols-2">
                  <label className="flex min-w-0 flex-col gap-1">
                    Шрифт, пт
                    <input type="range" min={6} max={36} value={layout.font_size} disabled={disabled}
                      onChange={(event) => {
                        const size = event.target.valueAsNumber;
                        changeLayout({ ...layout, font_size: size, line_height: Math.max(size, layout.line_height) });
                      }} />
                    <output>{layout.font_size}</output>
                  </label>
                  <label className="flex min-w-0 flex-col gap-1">
                    Интервал строк, пт
                    <input type="range" min={Math.max(8, layout.font_size)} max={60} value={layout.line_height} disabled={disabled}
                      onChange={(event) => changeLayout({ ...layout, line_height: event.target.valueAsNumber })} />
                    <output>{layout.line_height}</output>
                  </label>
                </div>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={dates} onChange={(event) => setDates(event.target.checked)} />
                  Даты в примере
                </label>
                <p className="text-xs text-ink-light">
                  {drawing ? 'Проведите по листу от одного угла новой области до другого.'
                    : 'Перетаскивайте область за середину или за ручку со стрелками. Нижняя ручка меняет размер, вертикальные ручки — ширину колонок.'}
                </p>
                {overflow && <p role="status" className="text-red-700">Пример не помещается. Увеличьте область или уменьшите шрифт.</p>}
                {previewError && <p role="alert" className="text-red-700">{previewError}</p>}
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-gray-100 p-6">
                <div ref={sheet} className={`relative mx-auto aspect-[210/297] select-none bg-white shadow-sm ${drawing ? 'cursor-crosshair touch-none' : ''}`}
                  style={{ width: zoom ? 'min(950px, max(100%, 560px))' : 'min(100%, calc((100dvh - 9rem) * 0.707))' }}
                  onPointerDown={(event) => { if (drawing) startDrag(event, 'draw'); }}
                  onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
                  {displayedImage && (
                    // eslint-disable-next-line @next/next/no-img-element -- защищённое превью или Blob серверного рендера
                    <img src={displayedImage} alt="Предпросмотр макета A4" draggable={false}
                      className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
                  )}
                  <div className={`absolute border-2 border-blue-600 bg-blue-500/5 ${drawing ? 'pointer-events-none' : 'cursor-move touch-none'}`}
                    style={{ left: percent(layout.x), top: percent(layout.y), width: percent(layout.width), height: percent(layout.height) }}
                    onPointerDown={(event) => startDrag(event, 'move')}>
                    <button type="button" aria-label="Переместить область" title="Переместить область"
                      className="absolute -left-3 -top-3 z-[var(--z-base)] grid size-11 cursor-move touch-none place-items-center rounded-lg border border-blue-200 bg-white text-lg text-blue-700 shadow"
                      onPointerDown={(event) => startDrag(event, 'move')} onKeyDown={(event) => nudge(event, 'move')}>✥</button>
                    {(['day_end', 'time_end'] as const).map((handle) => (
                      <button key={handle} type="button"
                        aria-label={handle === 'day_end' ? 'Граница дня и времени' : 'Граница времени и названия'}
                        className="absolute inset-y-0 grid w-11 -translate-x-1/2 cursor-col-resize touch-none place-items-center"
                        style={{ left: percent(layout[handle]) }}
                        onPointerDown={(event) => startDrag(event, handle)} onKeyDown={(event) => nudge(event, handle)}>
                        <span className="absolute inset-y-0 w-px bg-blue-600" />
                        <span className="z-[var(--z-base)] rounded border border-blue-200 bg-white px-2 py-1 text-blue-700 shadow">↔</span>
                      </button>
                    ))}
                    <button type="button" aria-label="Изменить размер области" title="Изменить размер области"
                      className="absolute -bottom-3 -right-3 z-[var(--z-base)] grid size-11 cursor-nwse-resize touch-none place-items-center rounded-lg bg-blue-600 text-lg text-white shadow"
                      onPointerDown={(event) => startDrag(event, 'resize')} onKeyDown={(event) => nudge(event, 'resize')}>↘</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </dialog>
      {library && <MediaLibrary open purpose="general" includeLegacy={false} mode="single" onClose={() => setLibrary(false)}
        onSelect={([file]) => {
          if (!file) return;
          setPreview('');
          setOverflow(false);
          changeLayout({ ...defaults, ...layout, image_id: file.id });
          queueMicrotask(() => editor.current?.showModal());
        }} />}
    </fieldset>
  );
}
