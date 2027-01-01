'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiResponse } from '@memo/api-client';

type Assignment = {
  starts_on: string;
  rule_id: string;
  remote_location_ids: string[];
};

type PayrollSettings = {
  assignments: Assignment[];
  rules: { id: string; name: string; starts_on: string }[];
  locations: { id: string; title: string; is_active: boolean }[];
};

const empty: Assignment = { starts_on: '', rule_id: '', remote_location_ids: [] };
const control = 'rounded-lg border px-3 py-2 text-sm disabled:opacity-50';

export function StaffPayrollPanel({ staffId }: { staffId: string }) {
  const path = '/api/v1/payroll/assignments/' + encodeURIComponent(staffId);
  const [settings, setSettings] = useState<PayrollSettings | null>(null);
  const [draft, setDraft] = useState<Assignment>(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await apiResponse(path);
      setSettings(await response.json() as PayrollSettings);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось загрузить назначения');
    }
  }, [path]);

  useEffect(() => { void load(); }, [load]);

  if (!settings) {
    return error
      ? <div role="alert">{error} <button type="button" onClick={() => void load()}>Повторить</button></div>
      : <p role="status">Загрузка назначений…</p>;
  }

  const effective = settings.assignments.find(item => item.starts_on <= draft.starts_on);
  const sameDate = effective?.starts_on === draft.starts_on;
  const rules = settings.rules.filter(rule => rule.starts_on <= draft.starts_on);

  function changeDate(starts_on: string) {
    const previous = settings?.assignments.find(item => item.starts_on <= starts_on);
    const locationIds = new Set(settings?.locations.map(loc => loc.id));
    setDraft({
      starts_on,
      rule_id: previous?.rule_id ?? '',
      remote_location_ids: previous?.remote_location_ids.filter(id => locationIds.has(id)) ?? [],
    });
    setError('');
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const response = await apiResponse(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const saved = await response.json() as Assignment;
      setSettings(current => current && ({
        ...current,
        assignments: [...current.assignments, saved].sort((a, b) => b.starts_on.localeCompare(a.starts_on)),
      }));
      setDraft(empty);
    } catch (e) {
      if (e instanceof Error) {
        setError(e.message);
      } else {
        setError('Не удалось сохранить назначение');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pt-3">
      <fieldset disabled={busy} className="space-y-3">
        <legend className="mb-2 text-sm font-medium">Новое назначение</legend>
        <label className="flex flex-col gap-1 text-sm">
          Действует с
          <input type="date" className={control} value={draft.starts_on} onChange={event => changeDate(event.target.value)} />
        </label>
        {sameDate && <p className="text-sm">На эту дату уже внесено назначение.</p>}
        <label className="flex flex-col gap-1 text-sm">
          Правило расчёта
          <select
            className={control}
            disabled={!draft.starts_on || sameDate}
            value={draft.rule_id}
            onChange={event => setDraft({ ...draft, rule_id: event.target.value })}
          >
            <option value="">Выберите правило</option>
            {rules.map(rule => <option key={rule.id} value={rule.id}>{rule.name}</option>)}
          </select>
        </label>
        {draft.starts_on && rules.length === 0 && <p className="text-sm">На эту дату нет опубликованных правил.</p>}
        <fieldset disabled={!draft.starts_on || sameDate} className="space-y-1">
          <legend className="text-sm font-medium">Дальние локации</legend>
          {settings.locations.filter(loc => loc.is_active || draft.remote_location_ids.includes(loc.id)).map(loc => (
            <label key={loc.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.remote_location_ids.includes(loc.id)}
                onChange={event => setDraft({
                  ...draft,
                  remote_location_ids: event.target.checked
                    ? [...draft.remote_location_ids, loc.id]
                    : draft.remote_location_ids.filter(id => id !== loc.id),
                })}
              />
              {loc.title}{loc.is_active ? '' : ' (архив)'}
            </label>
          ))}
        </fieldset>
        <button type="button" className={control} disabled={!draft.rule_id || sameDate} onClick={() => void save()}>
          {busy ? 'Сохранение…' : 'Сохранить назначение'}
        </button>
        {error && <p role="alert" className="text-sm">{error}</p>}
      </fieldset>
      <section className="space-y-1 text-sm">
        <h3 className="font-medium">История назначений</h3>
        {settings.assignments.length === 0 && <p>Назначений пока нет.</p>}
        <ul className="space-y-2">
          {settings.assignments.map(item => (
            <li key={item.starts_on}>
              <time dateTime={item.starts_on}>{item.starts_on.split('-').reverse().join('.')}</time>
              {' · '}{settings.rules.find(rule => rule.id === item.rule_id)?.name ?? item.rule_id}
              <div>
                {item.remote_location_ids.length
                  ? item.remote_location_ids.map(id => settings.locations.find(loc => loc.id === id)?.title ?? id).join(', ')
                  : 'Дальних локаций нет'}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
