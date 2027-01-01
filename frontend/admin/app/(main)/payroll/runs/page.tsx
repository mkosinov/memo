'use client';

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiResponse, ApiError } from '@memo/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { formatKopecks } from '@/app/lib/format/money';

type Charge = {
  source_id: string;
  amount_kopecks: number;
  kind: 'fixed' | 'percent' | 'included';
  visitor: string | null;
};
type Workshop = {
  id: string;
  title: string;
  start: string;
  remote: boolean;
  total_kopecks: number;
  rows: Charge[];
};
type Timesheet = {
  staff_id: string;
  name: string;
  total_kopecks: number;
  days: {
    day: string;
    workshops: Workshop[];
    royalties: { source_id: string; title: string; amount_kopecks: number }[];
    supplement_kopecks: number;
    total_kopecks: number;
  }[];
};
type Run = {
  id: string;
  starts_on: string;
  ends_on: string;
  approved_at: string | null;
  revision: number;
  total_kopecks: number;
};
type Detail = Run & {
  staff: Timesheet[];
  warnings?: { staff_name: string; day: string }[];
  pending_workshops?: number;
};

const path = '/api/v1/payroll/runs';
const button = 'rounded-lg border px-3 py-2 text-sm disabled:opacity-50';
const dateLabel = (value: string) => value.split('-').reverse().join('.');
const periodLabel = (run: Run) => `${dateLabel(run.starts_on)} – ${dateLabel(run.ends_on)}`;

async function request<T>(suffix: string, options?: RequestInit): Promise<T> {
  const response = await apiResponse(path + suffix, { cache: 'no-store', ...options });
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

function TimesheetView({ sheet }: { sheet: Timesheet }) {
  return (
    <details className="rounded-lg border p-3" open>
      <summary className="cursor-pointer font-medium">{sheet.name} · {formatKopecks(sheet.total_kopecks)}</summary>
      {sheet.days.map((day) => (
        <section key={day.day} className="mt-3 border-t pt-3">
          <h4 className="font-medium">{dateLabel(day.day)}</h4>
          <ul className="mt-2 space-y-2 text-sm">
            {day.workshops.map((workshop) => (
              <li key={workshop.id}>
                <details>
                  <summary className="cursor-pointer">
                    {workshop.start.slice(11, 16)} · {workshop.title}{workshop.remote ? ' · Выезд' : ''} · {formatKopecks(workshop.total_kopecks)}
                  </summary>
                  <ul className="ml-5 mt-1 list-disc">
                    {workshop.rows.map((row) => (
                      <li key={row.source_id}>
                        {row.kind === 'fixed' ? 'Фиксированная ставка за МК' : row.visitor || 'Посетитель'} — {
                          row.kind === 'included' ? 'входит в ставку за МК' : formatKopecks(row.amount_kopecks)
                        }
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
            {day.workshops.length > 0 && <li>Надбавка до дневного минимума — {formatKopecks(day.supplement_kopecks)}</li>}
            {day.royalties.map((row) => <li key={row.source_id}>Продажа картины «{row.title}» — {formatKopecks(row.amount_kopecks)}</li>)}
            <li className="font-medium">Итого за день — {formatKopecks(day.total_kopecks)}</li>
          </ul>
        </section>
      ))}
    </details>
  );
}

export default function PayrollRunsPage() {
  const { user } = useAuth();
  const admin = user?.role === 'admin';
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<'approve' | 'delete' | null>(null);
  const before = pages.at(-1);
  const key = ['payroll-runs', user?.id, user?.role];
  const list = useQuery({
    queryKey: [...key, 'list', before],
    queryFn: ({ signal }) => request<Run[]>(before ? `?before=${before}` : '', { signal }),
    enabled: Boolean(user),
    gcTime: 0,
  });
  const detail = useQuery({
    queryKey: [...key, 'detail', selected],
    queryFn: ({ signal }) => request<Detail>(`/${selected}`, { signal }),
    enabled: Boolean(user && selected),
    gcTime: 0,
  });
  const change = useMutation({
    mutationFn: ({ suffix, method, body }: { suffix: string; method: string; body?: object }) =>
      request<Detail | undefined>(suffix, { method, body: JSON.stringify(body) }),
    onSuccess: async (run, { suffix }) => {
      setConfirm(null);
      if (run) client.setQueryData([...key, 'detail', run.id], run);
      setSelected(run?.id ?? null);
      if (!suffix) setPages([]);
      await client.invalidateQueries({ queryKey: [...key, 'list'] });
    },
  });
  function selectRun(id: string) {
    change.reset();
    setConfirm(null);
    setSelected(id);
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    change.mutate({ suffix: '', method: 'POST', body: { starts_on: data.get('start'), ends_on: data.get('end') } });
  }
  function update(action: 'approve' | 'delete' | 'recalculate', run: Run) {
    if (action === 'delete') {
      change.mutate({ suffix: `/${run.id}?revision=${run.revision}`, method: 'DELETE' });
      return;
    }
    change.mutate({ suffix: `/${run.id}/${action}`, method: 'POST', body: { revision: run.revision } });
  }
  const run = detail.data;
  const nextBefore = list.data?.length === 20 ? list.data[19].starts_on : undefined;
  const error = change.error ?? detail.error ?? list.error;
  return (
    <main className="mx-auto max-w-5xl space-y-5 p-4">
      <h1 className="text-xl font-semibold">{admin ? 'Реестр расчётов зарплаты' : 'Мои расчёты зарплаты'}</h1>
      {admin && (
        <form onSubmit={create} className="flex flex-wrap items-end gap-3 rounded-lg border p-3">
          <label className="grid gap-1 text-sm">Начало периода <input type="date" name="start" required className={button} /></label>
          <label className="grid gap-1 text-sm">Конец периода <input type="date" name="end" required className={button} /></label>
          <button className={button} disabled={change.isPending}>Рассчитать</button>
        </form>
      )}
      {error && <p role="alert">{error instanceof ApiError ? error.message : 'Не удалось загрузить или сохранить расчёт.'}</p>}
      {list.isFetching && <p role="status">Загрузка расчётов…</p>}
      {list.data?.length === 0 && <p>Расчётов пока нет</p>}
      <ul className="space-y-2">
        {list.data?.map((row) => (
          <li key={row.id}>
            <button type="button" className={`${button} w-full text-left`} aria-expanded={selected === row.id}
              onClick={() => selectRun(row.id)} disabled={change.isPending}>
              {periodLabel(row)} · {row.approved_at ? 'Утверждён' : 'Черновик'} · {formatKopecks(row.total_kopecks)}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        {before && <button className={button} onClick={() => setPages(pages.slice(0, -1))}>Назад</button>}
        {nextBefore && <button className={button} onClick={() => setPages([...pages, nextBefore])}>Далее</button>}
      </div>
      {selected && detail.isFetching && <p role="status">Загрузка табеля…</p>}
      {run && (
        <section aria-label="Табель" className="space-y-3 rounded-lg border p-4">
          <h2 className="text-lg font-semibold">Табель за {periodLabel(run)}</h2>
          {admin && !run.approved_at && (
            <div className="flex flex-wrap gap-2">
              <button className={button} disabled={change.isPending} onClick={() => update('recalculate', run)}>Пересчитать</button>
              <button className={button} disabled={change.isPending} onClick={() => setConfirm('approve')}>Утвердить</button>
              <button className={button} disabled={change.isPending} onClick={() => setConfirm('delete')}>Удалить черновик</button>
              {confirm && <div role="group" aria-label="Подтверждение" className="flex flex-wrap items-center gap-2">
                <span>{confirm === 'approve' ? 'Опубликовать табели для сотрудников?' : 'Удалить этот черновик?'}</span>
                <button className={button} disabled={change.isPending} onClick={() => update(confirm, run)}>Подтвердить</button>
                <button className={button} disabled={change.isPending} onClick={() => setConfirm(null)}>Отмена</button>
              </div>}
            </div>
          )}
          {change.error instanceof ApiError && change.error.status === 409 && (
            <button className={button} onClick={() => { change.reset(); void detail.refetch(); }}>Обновить расчёт</button>
          )}
          {!!run.pending_workshops && <p>МК, которые ещё идут или не начались: {run.pending_workshops}</p>}
          {!!run.warnings?.length && <details>
            <summary className="cursor-pointer">Дни без назначенного правила ({run.warnings.length})</summary>
            <ul>{run.warnings.map((warning, index) => <li key={index}>{dateLabel(warning.day)} · {warning.staff_name}</li>)}</ul>
          </details>}
          {run.staff.length === 0 && <p>За период начислений нет</p>}
          {run.staff.map((sheet) => <TimesheetView key={sheet.staff_id} sheet={sheet} />)}
          <p className="font-semibold">Итого за период — {formatKopecks(run.total_kopecks)}</p>
        </section>
      )}
    </main>
  );
}
