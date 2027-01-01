'use client';

import { useId, useState } from 'react';
import { apiResponse } from '@memo/api-client';
import { useScheduleLocations } from '@/hooks/useLocations';
import { formatDateRu, getMonday, shiftDateKey, toISODate } from '@/lib/datetime';
import { parseApiError } from '../../lib/api/parseApiError';
import { Modal } from '../shared/modal/Modal';

interface Props {
  selectedDay: Date;
  filterLocationIds: readonly string[];
  onClose: () => void;
}

export function PrintScheduleDialog({ selectedDay, filterLocationIds, onClose }: Props) {
  const titleId = useId();
  const { data, isError } = useScheduleLocations();
  const studios = data?.filter((location) => !location.archived && location.is_public);
  const filtered = studios?.filter((studio) => filterLocationIds.includes(studio.id));
  const [chosenLocation, chooseLocation] = useState<string>();
  const location = chosenLocation ?? (filtered?.length === 1 ? filtered[0].id : '');
  const [mode, setMode] = useState<'week' | 'period'>('week');
  const [week, setWeek] = useState(toISODate(getMonday(selectedDay)));
  const [start, setStart] = useState(toISODate(selectedDay));
  const [days, setDays] = useState('7');
  const [includeDate, setIncludeDate] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [overflow, setOverflow] = useState(false);
  const duration = mode === 'week' ? 7 : Number(days);
  const validDuration = Number.isInteger(duration) && duration >= 1 && duration <= 31;
  const from = mode === 'week' ? week : start;
  const until = from && validDuration ? shiftDateKey(from, duration - 1) : '';

  async function download(format: 'pdf' | 'jpg') {
    setPending(true);
    setError('');
    setOverflow(false);
    const params = new URLSearchParams({ location_id: location, mode, start: from, format, include_date: String(includeDate) });
    if (mode === 'period') params.set('days', days);
    try {
      const response = await apiResponse(`/api/v1/locations/print-schedule?${params}`);
      setOverflow(response.headers.get('X-Print-Schedule-Overflow') === 'true');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]
        ?? `schedule-${from}.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center bg-black/30">
      <Modal title="Печать расписания" titleId={titleId} onClose={onClose} size="small"
        footer={
          <div className="flex justify-end gap-2">
            {(['pdf', 'jpg'] as const).map((format) => (
              <button key={format} type="button"
                disabled={pending || !studios?.some((studio) => studio.id === location) || !until}
                className="rounded border px-3 py-2 text-sm disabled:opacity-50"
                onClick={() => void download(format)}>
                Скачать {format.toUpperCase()}
              </button>
            ))}
          </div>
        }>
        <div className="space-y-3 overflow-auto px-6 pb-4 text-sm">
          {isError && <p role="alert">Не удалось загрузить список локаций</p>}
          {studios?.length === 0 && <p>Нет публичных локаций</p>}
          <label className="flex flex-col gap-1">
            Локация
            <select className="rounded border p-2" value={location}
              onChange={(event) => chooseLocation(event.target.value)}>
              <option value="">Выберите локацию</option>
              {studios?.map((studio) => <option key={studio.id} value={studio.id}>{studio.title}</option>)}
            </select>
          </label>
          <fieldset className="flex gap-4">
            <legend>Интервал</legend>
            <label><input type="radio" name={titleId} checked={mode === 'week'} onChange={() => setMode('week')} /> Неделя</label>
            <label><input type="radio" name={titleId} checked={mode === 'period'} onChange={() => setMode('period')} /> Период</label>
          </fieldset>
          {mode === 'week' ? (
            <label className="flex flex-col gap-1">
              Понедельник недели
              <input className="rounded border p-2" type="date" value={week}
                onChange={(event) => {
                  const value = event.target.value;
                  setWeek(value ? toISODate(getMonday(new Date(`${value}T12:00:00`))) : '');
                }} />
            </label>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                Начало периода
                <input className="rounded border p-2" type="date" value={start}
                  onChange={(event) => setStart(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1">
                Количество дней
                <input className="rounded border p-2" type="number" min={1} max={31} step={1} value={days}
                  onChange={(event) => setDays(event.target.value)} />
              </label>
            </>
          )}
          {until && <p>Окончание {formatDateRu(until)}</p>}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={includeDate} onChange={(event) => setIncludeDate(event.target.checked)} />
            Добавлять дату к дню недели
          </label>
          {overflow && <p role="alert" className="text-red-700">
            Текст не помещается на афише. Файл скачан, часть текста может перекрываться или обрезаться.
          </p>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
        </div>
      </Modal>
    </div>
  );
}
