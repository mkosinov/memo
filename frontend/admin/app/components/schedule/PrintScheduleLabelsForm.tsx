'use client';

import { useEffect, useState } from 'react';
import { apiResponse } from '@memo/api-client';
import { parseApiError } from '../../lib/api/parseApiError';

const path = '/api/v1/locations/print-schedule/labels';

const audienceFields = [
  ['children', 'Детская аудитория'],
  ['adults', 'Взрослая аудитория'],
  ['mixed', 'Смешанная аудитория'],
] as const;
const ruleFields = [
  ['from_age', 'От указанного возраста ({min})'],
  ['up_to_age', 'До указанного возраста ({max})'],
  ['age_range', 'Диапазон возрастов ({min}, {max})'],
  ['exact_age', 'Один возраст ({min})'],
] as const;

type LabelKey = (typeof audienceFields | typeof ruleFields)[number][0];
type Labels = Record<LabelKey, string> & { months: string[] };

const inputClass = 'min-w-0 rounded border border-line px-2 py-1.5';

export function PrintScheduleLabelsForm({ onSavingChange }: { onSavingChange: (saving: boolean) => void }) {
  const [values, setValues] = useState<Labels>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void apiResponse(path, { signal: controller.signal }).then(async (response) => {
      const current: Labels = await response.json();
      if (!controller.signal.aborted) setValues(current);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(parseApiError(failure).message);
    });
    return () => controller.abort();
  }, []);

  function change(next: Labels) {
    setValues(next);
    setSaved(false);
    setError('');
  }

  async function submit(reset = false) {
    setBusy(true);
    onSavingChange(true);
    setError('');
    try {
      const response = reset
        ? await apiResponse(`${path}/defaults`)
        : await apiResponse(path, { method: 'PUT', body: JSON.stringify(values) });
      setValues(await response.json());
      setSaved(!reset);
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
      onSavingChange(false);
    }
  }

  if (!values) return <p role={error ? 'alert' : 'status'}>{error || 'Загрузка подписей…'}</p>;

  const canSave = [...audienceFields, ...ruleFields].every(([key]) => values[key].trim())
    && values.months.every((month) => month.trim());
  return (
    <div className="space-y-4">
      <fieldset disabled={busy} className="space-y-2">
        <legend className="font-medium">Возрастные подписи</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {audienceFields.map(([key, title]) => (
            <label key={key} className="flex flex-col gap-1">
              {title}
              <input className={inputClass} value={values[key]} maxLength={40}
                onChange={(event) => change({ ...values, [key]: event.target.value })} />
            </label>
          ))}
        </div>
        <p className="text-xs text-ink-light">
          {'{audience}'} — аудитория, {'{min}'} и {'{max}'} — границы возраста,
          {' {unit}'} — «год», «года» или «лет».
        </p>
        {ruleFields.map(([key, title]) => (
          <label key={key} className="flex flex-col gap-1">
            {title}
            <input className={inputClass} value={values[key]} maxLength={120}
              onChange={(event) => change({ ...values, [key]: event.target.value })} />
          </label>
        ))}
      </fieldset>
      <fieldset disabled={busy}>
        <legend className="mb-2 font-medium">Месяцы на расписании</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {values.months.map((month, index) => {
            const title = new Intl.DateTimeFormat('ru', { month: 'long', timeZone: 'UTC' })
              .format(new Date(Date.UTC(2026, index, 1)));
            return (
              <label key={index} className="flex min-w-0 flex-col gap-1">
                {title}
                <input className={inputClass} value={month} maxLength={12}
                  onChange={(event) => change({
                    ...values, months: values.months.map((value, i) => i === index ? event.target.value : value),
                  })} />
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded border border-line px-3 py-2" disabled={busy}
          onClick={() => void submit(true)}>Подставить исходные значения</button>
        <button type="button" className="rounded bg-brand px-3 py-2 text-white disabled:opacity-50"
          disabled={busy || !canSave} onClick={() => void submit()}>Сохранить подписи</button>
      </div>
      {saved && <p role="status">Подписи сохранены для всех локаций</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  );
}
