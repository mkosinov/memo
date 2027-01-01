'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateEntities } from '@/lib/invalidate';
import { apiResponse } from '@memo/api-client';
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
  locationId, imageId, layout: initialLayout,
}: {
  locationId: string;
  imageId?: string | null;
  layout?: PrintTemplateLayout | null;
}) {
  const client = useQueryClient();
  const path = `/api/v1/locations/${encodeURIComponent(locationId)}/print-template`;
  const [library, setLibrary] = useState(false);
  const [layout, setLayout] = useState<Layout | null>(() => imageId ? fromTemplate(imageId, initialLayout) : null);
  const [saved, setSaved] = useState(layout);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [preview, setPreview] = useState('');
  const [overflow, setOverflow] = useState(false);
  const background = layout && libraryPreviewSrc(
    `/api/v1/photo-library/files/${encodeURIComponent(layout.image_id)}/preview?purpose=general`,
  );
  const [dates, setDates] = useState(true);
  const [dragging, setDragging] = useState(false);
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

  async function save(next: Layout | null) {
    setBusy(true);
    setError('');
    try {
      await apiResponse(path, next
        ? { method: 'PUT', body: JSON.stringify(toTemplate(next)) }
        : { method: 'DELETE' });
      void invalidateEntities(client, ['locations']);
      setSaved(next);
      setLayout(next);
      if (!next) {
        setPreview('');
        setPreviewError('');
        setOverflow(false);
      }
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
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
    if (!layout || busy || !event.isPrimary || event.button !== 0) return;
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
    const dx = x - start.x;
    const dy = y - start.y;
    let changes: Partial<Layout>;
    switch (handle) {
      case 'draw': {
        const width = Math.max(0.15, Math.abs(dx));
        const height = Math.max(0.05, Math.abs(dy));
        changes = { width, height, x: Math.min(x, start.x, 1 - width), y: Math.min(y, start.y, 1 - height) };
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
    setLayout({ ...initial, ...changes });
  }

  function stopDrag() {
    drag.current = null;
    setDragging(false);
  }

  return (
    <fieldset className="space-y-3 rounded-lg border border-line p-3 text-sm">
      <legend className="px-1 font-medium">Печатный макет расписания</legend>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => setLibrary(true)}>
          {layout ? 'Заменить изображение' : 'Выбрать изображение'}
        </button>
        {saved && <button type="button" className={button} disabled={busy} onClick={() => void save(null)}>Вернуть стандартный макет</button>}
      </div>
      <p>Выберите готовое изображение A4 с логотипами и QR-кодом. Поддерживаются PNG, JPEG и WebP.</p>
      {layout && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              Шрифт, пт
              <input type="range" min={6} max={36} value={layout.font_size} disabled={busy}
                onChange={(event) => {
                  const size = event.target.valueAsNumber;
                  setLayout({ ...layout, font_size: size, line_height: Math.max(size, layout.line_height) });
                }} />
              <output>{layout.font_size}</output>
            </label>
            <label className="flex flex-col gap-1">
              Интервал строк, пт
              <input type="range" min={Math.max(8, layout.font_size)} max={60} value={layout.line_height} disabled={busy}
                onChange={(event) => setLayout({ ...layout, line_height: event.target.valueAsNumber })} />
              <output>{layout.line_height}</output>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={dates} onChange={(event) => setDates(event.target.checked)} />
              Даты в примере
            </label>
          </div>
          <p>Выделите область на листе. Перетащите рамку, нижний правый угол или разделители колонок.</p>
          <div ref={sheet} className="relative mx-auto aspect-[210/297] w-full max-w-[480px] touch-none select-none bg-white"
            onPointerDown={(event) => startDrag(event, 'draw')} onPointerMove={moveDrag}
            onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
            {(preview || background) && (
              // eslint-disable-next-line @next/next/no-img-element -- защищённое превью или Blob серверного рендера
              <img src={preview || background || undefined} alt="Предпросмотр макета A4" draggable={false}
                className="absolute inset-0 h-full w-full object-contain" />
            )}
            <div className="absolute border-2 border-blue-600"
              style={{ left: percent(layout.x), top: percent(layout.y), width: percent(layout.width), height: percent(layout.height) }}
              onPointerDown={(event) => startDrag(event, 'move')}>
              {(['day_end', 'time_end'] as const).map((handle) => (
                <div key={handle} className="absolute inset-y-0 w-5 -translate-x-1/2 cursor-col-resize"
                  style={{ left: percent(layout[handle]) }} onPointerDown={(event) => startDrag(event, handle)}>
                  <div className="mx-auto h-full w-px bg-blue-600" />
                </div>
              ))}
              <div className="absolute -bottom-2 -right-2 h-5 w-5 cursor-nwse-resize rounded bg-blue-600"
                onPointerDown={(event) => startDrag(event, 'resize')} />
            </div>
          </div>
          {overflow && <p role="status" className="text-red-700">Пример не помещается. Увеличьте область или уменьшите шрифт.</p>}
          {previewError && <p role="alert" className="text-red-700">{previewError}</p>}
          <button type="button" className={button} disabled={busy || dragging || saved === layout}
            onClick={() => void save(layout)}>Сохранить макет</button>
          {saved === layout && <span className="ml-2" role="status">Макет сохранён</span>}
        </>
      )}
      {library && <MediaLibrary open purpose="general" includeLegacy={false} mode="single" onClose={() => setLibrary(false)}
        onSelect={([file]) => {
          if (!file) return;
          setPreview('');
          setOverflow(false);
          setLayout({ ...defaults, ...layout, image_id: file.id });
        }} />}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </fieldset>
  );
}
