'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { apiResponse, ApiError, getAllServices, type ServiceResponse } from '@memo/api-client';
import { DataTable } from '@/app/components/shared/DataTable';
import { Modal } from '@/app/components/shared/modal/Modal';
import { parseRubToKopecks, basisPointsToPercentInput, kopecksToRubInput, parsePercentToBasisPoints } from '@/app/lib/format/money';

type Rate = { kind: 'percent' | 'fixed'; value: number };
type Threshold = { count: number; amount_kopecks: number };
type Rules = {
  name: string; starts_on: string | null; standard: Rate | null;
  services: Record<string, Rate>; tariffs: Record<string, number>;
  ordinary: Threshold[]; remote: Threshold[]; author_basis_points: number;
};
type Version = { id: string; rule_id: string; revision: number; state: string; rules: Rules; starts_on: string | null };
type Rule = { id: string; name: string; draft: Version | null; published: Version | null };
const empty = (): Rules => ({
  name: '', starts_on: null, standard: null, services: {}, tariffs: {},
  ordinary: [{ count: 1, amount_kopecks: 0 }], remote: [{ count: 1, amount_kopecks: 0 }], author_basis_points: 0,
});
async function request<T>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const response = await apiResponse('/api/v1/payroll/rules' + path, {
    method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return response.json() as Promise<T>;
}
const fieldClass = 'w-full rounded-lg border px-3 py-2 text-sm';
const buttonClass = 'rounded-lg border px-3 py-2 text-sm';

export default function PayrollRulesPage() {
  const [rows, setRows] = useState<Rule[]>([]);
  const [services, setServices] = useState<ServiceResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(20);
  const [selected, setSelected] = useState<Version | null>(null);
  const [rules, setRules] = useState<Rules>(empty);
  const [history, setHistory] = useState<Version[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [invalidField, setInvalidField] = useState('');
  const [readonly, setReadonly] = useState(false);
  const [addService, setAddService] = useState('');
  const [addTariff, setAddTariff] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await request<Rule[]>()); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Ошибка загрузки'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void load();
    void getAllServices().then(setServices).catch(() => setError('Не удалось загрузить услуги'));
  }, [load]);
  const open = (v: Version, read = false) => {
    setSelected(v); setRules(structuredClone(v.rules)); setReadonly(read); setHistory(null);
    setFormError(''); setInvalidField(''); setAddService(''); setAddTariff('');
  };
  const action = async (fn: () => Promise<void>) => {
    setBusy(true); setFormError('');
    try { await fn(); }
    catch (e) {
      setFormError(e instanceof Error ? e.message : 'Ошибка');
      if (e instanceof ApiError && e.status === 409 && selected?.rule_id) {
        try {
          const versions = await request<Version[]>('/' + selected.rule_id + '/versions');
          const current = versions.find(v => v.state === 'draft');
          if (current) { setSelected(current); setRules(structuredClone(current.rules)); }
          else { setSelected(null); await load(); }
        } catch { setFormError('Не удалось перечитать версию'); }
      }
    } finally { setBusy(false); }
  };
  const save = async (): Promise<Version> => {
    if (!selected?.rule_id) return request<Version>('', 'POST', { rules });
    return request<Version>('/' + selected.rule_id + '/draft', 'PUT', { rules, revision: selected.revision });
  };
  const submit = (publish: boolean) => {
    setInvalidField('');
    if (publish) {
      const field = !rules.name.trim() ? 'name' : !rules.starts_on ? 'starts_on' :
        !rules.standard ? 'standard' : !rules.ordinary.length ? 'ordinary' : !rules.remote.length ? 'remote' :
        (['ordinary', 'remote'] as const).find(k => rules[k][0].count !== 1 ||
          rules[k].some((t, i) => i > 0 && t.count <= rules[k][i - 1].count));
      if (field) { setInvalidField(field); setFormError('Проверьте выделенное поле'); return; }
    }
    void action(async () => {
      const v = await save();
      setSelected(v);
      if (publish) {
        try {
          await request('/' + v.rule_id + '/publish', 'POST', { revision: v.revision });
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            const versions = await request<Version[]>('/' + v.rule_id + '/versions');
            const current = versions.find(x => x.state === 'draft');
            if (current) { setSelected(current); setRules(structuredClone(current.rules)); }
          }
          throw e;
        }
        setSelected(null); await load();
      } else { setRules(structuredClone(v.rules)); await load(); }
    });
  };
  const create = () => open({ id: '', rule_id: '', revision: 1, state: 'draft', starts_on: null, rules: empty() });
  const edit = (r: Rule) => void action(async () => {
    const v = r.draft ?? await request<Version>('/' + r.id + '/draft', 'POST');
    open(v);
  });
  const changeRate = (rate: Rate | null, set: (r: Rate | null) => void) => (
    <div className="flex gap-2">
      <select className={fieldClass} value={rate?.kind ?? ''} disabled={readonly} onChange={e =>
        set(e.target.value ? { kind: e.target.value as Rate['kind'], value: 0 } : null)}>
        <option value="">Не задана</option><option value="percent">Процент</option><option value="fixed">Рубли</option>
      </select>
      {rate && <input className={fieldClass} disabled={readonly} key={rate.kind}
        defaultValue={rate.kind === 'percent' ? basisPointsToPercentInput(rate.value) : kopecksToRubInput(rate.value)}
        onChange={e => {
          const n = rate.kind === 'percent' ? parsePercentToBasisPoints(e.target.value) : parseRubToKopecks(e.target.value);
          e.target.setCustomValidity(n === null || (rate.kind === 'percent' && n > 10000) ? 'Недопустимая ставка' : '');
          if (n !== null && (rate.kind !== 'percent' || n <= 10000)) set({ ...rate, value: n });
        }} />}
    </div>
  );
  const columns = [
    { key: 'name', label: 'Название', defaultVisible: true, sortable: false, accessor: (r: Rule) => r.name },
    { key: 'state', label: 'Версия', defaultVisible: true, sortable: false,
      accessor: (r: Rule) => r.published?.starts_on ?? 'Черновик' },
  ];
  const tariffs = services.flatMap(s => s.tariffs.map(t => ({ ...t, serviceTitle: s.title })));
  const setRateFor = (id: string, rate: Rate | null) => setRules(old => {
    const next = { ...old.services };
    if (rate) next[id] = rate; else delete next[id];
    return { ...old, services: next };
  });
  return <div className="p-4 space-y-4">
    <div className="flex justify-between items-center">
      <h1 className="text-lg font-semibold">Правила расчёта</h1>
      <button className={buttonClass} onClick={create}>Создать правило</button>
    </div>
    {error && <div role="alert">{error} <button onClick={() => void load()}>Повторить</button></div>}
    {!error && <DataTable<Rule> storageKey="payroll-rules-columns" columns={columns}
      tableState={{ items: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage,
        sortBy: null, sortOrder: 'asc', isPending: false, isLoading: loading, isFetching: loading, error: null,
        setPage, setPerPage: n => { setPerPage(n); setPage(1); }, setSort: () => {}, refetch: () => void load() }}
      rowKey={r => r.id} emptyLabel="Нет правил расчёта" actions={r => [
        { label: 'Редактировать черновик', onClick: () => edit(r) },
        { label: 'История', onClick: () => void action(async () => {
          setHistory(await request<Version[]>('/' + r.id + '/versions')); setSelected(null);
        }) },
      ]} />}
    {history && <div className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center">
      <Modal title="История версий" onClose={() => setHistory(null)}>
        {history.filter(v => v.state === 'published').map(v => <button key={v.id} className={buttonClass} onClick={() => open(v, true)}>
          {v.starts_on} · {v.rules.name}
        </button>)}
      </Modal>
    </div>}
    {selected && <div className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center">
      <Modal title={readonly ? 'Опубликованная версия' : 'Правило расчёта'} onClose={() => setSelected(null)}>
        <form key={selected.id + selected.revision} className="w-full overflow-y-auto p-5 space-y-4" onSubmit={e => { e.preventDefault(); submit(true); }}>
          {formError && <div role="alert" className="text-red-600">{formError}</div>}
          <label className={invalidField === 'name' ? 'block text-red-600' : 'block'} aria-invalid={invalidField === 'name'}>Название<input className={fieldClass} disabled={readonly} value={rules.name}
            onChange={e => setRules({ ...rules, name: e.target.value })} /></label>
          <label className={invalidField === 'starts_on' ? 'block text-red-600' : 'block'} aria-invalid={invalidField === 'starts_on'}>Действует с<input type="date" className={fieldClass} disabled={readonly}
            value={rules.starts_on ?? ''} onChange={e => setRules({ ...rules, starts_on: e.target.value || null })} /></label>
          <fieldset className={invalidField === 'standard' ? 'border border-red-500' : ''} aria-invalid={invalidField === 'standard'}><legend>Стандартная ставка</legend>{changeRate(rules.standard, standard => setRules({ ...rules, standard }))}</fieldset>
          <fieldset className="space-y-2"><legend>Исключения по услугам</legend>
            {Object.entries(rules.services).map(([id, rate]) => <div key={id}>
              {services.find(s => s.id === id)?.title ?? id}{changeRate(rate, r => setRateFor(id, r))}
            </div>)}
            {!readonly && <div className="flex gap-2"><select className={fieldClass} value={addService} onChange={e => setAddService(e.target.value)}>
              <option value="">Выберите услугу</option>{services.filter(s => !rules.services[s.id]).map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select><button type="button" className={buttonClass} disabled={!addService} onClick={() => { setRateFor(addService, { kind: 'percent', value: 0 }); setAddService(''); }}>Добавить</button></div>}
          </fieldset>
          <fieldset className="space-y-2"><legend>Процент по тарифам</legend>
            {Object.entries(rules.tariffs).map(([id, value]) => <div className="flex gap-2" key={id}>
              <span>{tariffs.find(t => t.id === id)?.title ?? id}</span>
              <input className={fieldClass} disabled={readonly} defaultValue={basisPointsToPercentInput(value)} onChange={e => {
                const n = parsePercentToBasisPoints(e.target.value);
                e.target.setCustomValidity(n === null || n > 10000 ? 'Недопустимый процент' : '');
                if (n !== null && n <= 10000) setRules(old => ({ ...old, tariffs: { ...old.tariffs, [id]: n } }));
              }} />
              {!readonly && <button type="button" onClick={() => setRules(old => { const t = { ...old.tariffs }; delete t[id]; return { ...old, tariffs: t }; })}>Удалить</button>}
            </div>)}
            {!readonly && <div className="flex gap-2"><select className={fieldClass} value={addTariff} onChange={e => setAddTariff(e.target.value)}>
              <option value="">Выберите тариф</option>{tariffs.filter(t => !(t.id in rules.tariffs)).map(t => <option key={t.id} value={t.id}>{t.serviceTitle} · {t.title}</option>)}
            </select><button type="button" disabled={!addTariff} className={buttonClass} onClick={() => { setRules({ ...rules, tariffs: { ...rules.tariffs, [addTariff]: 0 } }); setAddTariff(''); }}>Добавить</button></div>}
          </fieldset>
          {(['ordinary', 'remote'] as const).map(key => <fieldset key={key} aria-invalid={invalidField === key} className={`space-y-2 ${invalidField === key ? 'border border-red-500' : ''}`}>
            <legend>{key === 'ordinary' ? 'Дневная минималка' : 'Дальние локации'}</legend>
            {rules[key].map((t, i) => <div className="flex gap-2" key={i}>
              <input aria-label="Число МК" type="number" min={1} step={1} disabled={readonly} className={fieldClass} value={t.count}
                onChange={e => setRules(old => ({ ...old, [key]: old[key].map((x, j) => i === j ? { ...x, count: Number(e.target.value) } : x) }))} />
              <input aria-label="Сумма в рублях" className={fieldClass} disabled={readonly} defaultValue={kopecksToRubInput(t.amount_kopecks)}
                onChange={e => { const n = parseRubToKopecks(e.target.value); e.target.setCustomValidity(n === null ? 'Недопустимая сумма' : '');
                  if (n !== null) setRules(old => ({ ...old, [key]: old[key].map((x, j) => i === j ? { ...x, amount_kopecks: n } : x) })); }} />
              {!readonly && <button type="button" onClick={() => setRules({ ...rules, [key]: rules[key].filter((_, j) => i !== j) })}>Удалить</button>}
            </div>)}
            {!readonly && <button type="button" className={buttonClass} onClick={() => setRules({ ...rules, [key]: [...rules[key], { count: (rules[key].at(-1)?.count ?? 0) + 1, amount_kopecks: 0 }] })}>Добавить порог</button>}
          </fieldset>)}
          <label className="block">Процент автору<input className={fieldClass} disabled={readonly}
            defaultValue={basisPointsToPercentInput(rules.author_basis_points)} onChange={e => {
              const n = parsePercentToBasisPoints(e.target.value);
              e.target.setCustomValidity(n === null || n > 10000 ? 'Недопустимый процент' : '');
              if (n !== null && n <= 10000) setRules({ ...rules, author_basis_points: n });
            }} /></label>
          {!readonly && <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={buttonClass} onClick={() => {
              const form = document.activeElement?.closest('form');
              if (!form || form.reportValidity()) submit(false);
            }}>Сохранить черновик</button>
            <button disabled={busy} className={buttonClass} type="submit">Опубликовать</button>
            {selected.rule_id && <button type="button" disabled={busy} className={buttonClass} onClick={() => void action(async () => {
              await request('/' + selected.rule_id + '/draft', 'DELETE', { revision: selected.revision });
              setSelected(null); await load();
            })}>Удалить черновик</button>}
          </div>}
        </form>
      </Modal>
    </div>}
    {!selected && !history && formError && <div role="alert">{formError}</div>}
  </div>;
}
