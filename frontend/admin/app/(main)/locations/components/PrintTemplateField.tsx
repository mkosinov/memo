'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiResponse } from '@memo/api-client';
import { MediaLibrary } from '@/app/components/shared/media-library/MediaLibrary';
import { libraryPreviewSrc } from '@/app/components/shared/media-library/mediaLibraryApi';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { invalidateEntities } from '@/lib/invalidate';

export interface PrintTemplateLayout {
  day_x: number;
  time_x: number;
  title_x: number;
  start_y: number;
  right: number;
  font_size: number;
  line_height: number;
}

const DEFAULT_LAYOUT: PrintTemplateLayout = {
  day_x: 25, time_x: 34, title_x: 43, start_y: 40, right: 92, font_size: 12, line_height: 16,
};
const FIELDS: Array<[keyof PrintTemplateLayout, string]> = [
  ['day_x', 'День, X %'], ['time_x', 'Время, X %'], ['title_x', 'Название, X %'],
  ['start_y', 'Первая строка, Y %'], ['right', 'Правый край, %'],
  ['font_size', 'Размер шрифта, pt'], ['line_height', 'Интервал строк, pt'],
];

export function PrintTemplateField({
  locationId, imageId, layout: initialLayout,
}: {
  locationId: string;
  imageId?: string | null;
  layout?: PrintTemplateLayout | null;
}) {
  const client = useQueryClient();
  const [selected, setSelected] = useState(imageId ?? '');
  const [layout, setLayout] = useState<PrintTemplateLayout>(initialLayout ?? DEFAULT_LAYOUT);
  const [picker, setPicker] = useState(false);
  const [anchor, setAnchor] = useState<'day_x' | 'time_x' | 'title_x'>('day_x');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const path = `/api/v1/locations/${encodeURIComponent(locationId)}/print-template`;
  const preview = selected ? libraryPreviewSrc(`/api/v1/photo-library/files/${encodeURIComponent(selected)}/preview?purpose=general`) : '';

  function changeLayout(next: PrintTemplateLayout) {
    setLayout(next);
    setMessage('');
    setError('');
  }

  async function save(remove = false) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiResponse(path, remove ? { method: 'DELETE' } : {
        method: 'PUT', body: JSON.stringify({ image_id: selected, layout }),
      });
      if (remove) {
        setSelected('');
        setLayout(DEFAULT_LAYOUT);
      }
      setMessage(remove ? 'Макет удалён' : 'Макет сохранён');
      void invalidateEntities(client, ['locations']);
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="space-y-3 rounded-lg border border-line p-3 text-sm">
      <legend className="px-1 text-xs font-medium text-ink-light">Макет расписания</legend>
      <p className="text-xs text-ink-light">Выберите вертикальное изображение A4 из медиатеки. Все элементы оформления разместите на самом макете.</p>
      <button type="button" className="rounded border border-line px-3 py-2" onClick={() => setPicker(true)}>
        {selected ? 'Заменить макет' : 'Выбрать макет из медиатеки'}
      </button>
      {picker && <MediaLibrary open purpose="general" mode="single" onClose={() => setPicker(false)}
        onSelect={(files) => { if (files[0]) { setSelected(files[0].id); setMessage(''); setError(''); } }} />}
      {selected && <>
        <label className="flex flex-col gap-1 text-xs">
          На предпросмотре выберите колонку, затем нажмите на её начало.
          <select className="rounded border border-line p-2" value={anchor}
            onChange={(event) => setAnchor(event.target.value as typeof anchor)}>
            <option value="day_x">День</option>
            <option value="time_x">Время</option>
            <option value="title_x">Название</option>
          </select>
        </label>
        <button type="button" aria-label="Указать начало колонки на макете"
          className="relative block w-full max-w-sm overflow-hidden border border-line"
          style={{ aspectRatio: '210 / 297' }}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            changeLayout({ ...layout,
              [anchor]: Math.round((event.clientX - rect.left) / rect.width * 1000) / 10,
              start_y: Math.round((event.clientY - rect.top) / rect.height * 1000) / 10,
            });
          }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- protected library preview */}
          <img src={preview} alt="Предпросмотр макета" className="absolute inset-0 h-full w-full object-fill" />
          {(['day_x', 'time_x', 'title_x'] as const).map((key, index) =>
            <span key={key} className="absolute border-l-2 border-red-600 bg-red-600/20 text-xs text-red-700"
              style={{ left: `${layout[key]}%`, top: `${layout.start_y}%` }}>{index + 1}</span>)}
        </button>
        <div className="grid grid-cols-2 gap-2">
          {FIELDS.map(([key, label]) => <label key={key} className="flex flex-col gap-1 text-xs">
            {label}
            <input type="number" step="0.1" value={layout[key]} className="min-w-0 rounded border border-line p-2"
              onChange={(event) => changeLayout({ ...layout, [key]: Number(event.target.value) })} />
          </label>)}
        </div>
        <button type="button" className="rounded bg-brand px-3 py-2 text-white" onClick={() => void save()}>Сохранить макет</button>
        {imageId && <button type="button" className="ml-3 text-brand underline" onClick={() => void save(true)}>Удалить макет</button>}
      </>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </fieldset>
  );
}
