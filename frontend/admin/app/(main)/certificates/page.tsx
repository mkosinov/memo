'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCertificateSettings, issueCertificate, listCertificates, publishCertificateOffer,
  suggestCertificateNumber, updateCertificateSettings,
} from '@memo/api-client';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { qk } from '@/lib/queryKeys';

const input = 'rounded border border-[var(--line)] bg-white px-3 py-2';
const button = 'rounded border border-[var(--line)] px-3 py-2 disabled:opacity-50';
const numberPattern = /^[A-Za-z0-9]{6}$/;
const statusLabel = { active: 'Действующий', expired: 'Истёк', spent: 'Израсходован' };
const rubles = (value: number) => `${value.toLocaleString('ru-RU')} ₽`;

export default function CertificatesPage() {
  const [number, setNumber] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [section, setSection] = useState<'registry' | 'issue' | 'settings'>('registry');
  const registry = useQuery({
    queryKey: qk.certificateRegistry(filter, page),
    queryFn: () => listCertificates(filter, page),
    enabled: section === 'registry',
  });

  function search(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilter(number);
  }

  return (
    <main className="space-y-4 p-4 md:p-6">
      <h1 className="text-xl font-semibold">Сертификаты</h1>
      <nav className="flex flex-wrap gap-2" aria-label="Разделы сертификатов">
        <button type="button" className={button} aria-pressed={section === 'registry'}
          onClick={() => setSection('registry')}>Реестр</button>
        <button type="button" className={button} aria-pressed={section === 'issue'}
          onClick={() => setSection('issue')}>Выпустить сертификат</button>
        <button type="button" className={button} aria-pressed={section === 'settings'}
          onClick={() => setSection('settings')}>Настройки</button>
      </nav>
      {section === 'issue' && <IssueForm />}
      {section === 'settings' && <CertificateSettings />}
      {section === 'registry' && (
        <>
          <form onSubmit={search} className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">
              Номер сертификата
              <input value={number} maxLength={6} onChange={(event) => setNumber(event.target.value)} className={input} />
            </label>
            <button type="submit" className={button} disabled={Boolean(number) && !numberPattern.test(number)}>Найти</button>
            {filter && <button type="button" className={button}
              onClick={() => { setNumber(''); setFilter(''); setPage(1); }}>Сбросить</button>}
          </form>
          {registry.isPending && <p role="status">Загрузка сертификатов…</p>}
          {registry.isError && <button type="button" className={button} onClick={() => void registry.refetch()}>
            Не удалось загрузить сертификаты. Повторить
          </button>}
          {registry.data?.items.length === 0 && <p>{filter ? 'Сертификат не найден' : 'Сертификатов пока нет'}</p>}
          {!!registry.data?.items.length && (
            <div className="overflow-x-auto rounded border border-[var(--line)]">
              <table className="w-full whitespace-nowrap text-left text-sm">
                <thead className="border-b border-[var(--line)]">
                  <tr>{['Номер', 'Номинал', 'Остаток', 'Выпущен', 'Действует до', 'Статус'].map((title) => (
                    <th key={title} scope="col" className="p-3">{title}</th>
                  ))}</tr>
                </thead>
                <tbody>
                  {registry.data.items.map((row) => (
                    <tr key={row.id} className="border-b border-[var(--line)] last:border-b-0">
                      <td className="p-3"><Link className="underline" href={`/certificates/${row.id}`}>{row.number}</Link></td>
                      <td className="p-3">{rubles(row.nominal_rub)}</td>
                      <td className="p-3">{rubles(row.balance_rub)}</td>
                      <td className="p-3">{new Date(row.issued_at).toLocaleDateString('ru-RU')}</td>
                      <td className="p-3">{new Date(row.expires_at).toLocaleDateString('ru-RU')}</td>
                      <td className="p-3">{statusLabel[row.status]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {registry.data && (page > 1 || registry.data.total > registry.data.per_page) && (
            <div className="flex items-center gap-2">
              <button type="button" className={button} disabled={page === 1} onClick={() => setPage(page - 1)}>Назад</button>
              <span>Страница {page}</span>
              <button type="button" className={button} disabled={page * registry.data.per_page >= registry.data.total}
                onClick={() => setPage(page + 1)}>Дальше</button>
            </div>
          )}
        </>
      )}
    </main>
  );
}

function IssueForm() {
  const queryClient = useQueryClient();
  const [number, setNumber] = useState('');
  const [nominal, setNominal] = useState('');
  const [expiry, setExpiry] = useState('');
  const [inscription, setInscription] = useState('');
  const [command, setCommand] = useState<{ fingerprint: string; id: string }>();
  const suggestion = useMutation({
    mutationFn: suggestCertificateNumber,
    onSuccess: ({ number }) => setNumber(number),
  });
  const issue = useMutation({
    mutationFn: issueCertificate,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.certificates }),
  });
  const error = issue.error ? parseApiError(issue.error) : undefined;
  const numberError = error?.code === 'certificate_number_taken';
  const nominalRub = Number(nominal);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (issue.isPending) return;
    const values = { number, nominal_rub: nominalRub, expires_at: new Date(expiry).toISOString(), inscription };
    const fingerprint = JSON.stringify(values);
    const id = command?.fingerprint === fingerprint ? command.id : crypto.randomUUID();
    setCommand({ fingerprint, id });
    issue.mutate({ ...values, request_id: id });
  }

  if (issue.data) return <p role="status">
    Сертификат выпущен.{' '}<Link className="underline" href={`/certificates/${issue.data.id}`}>{issue.data.number}</Link>
  </p>;

  return (
    <form className="grid max-w-md gap-3" onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          Номер
          <input required maxLength={6} pattern="[A-Za-z0-9]{6}" value={number}
            aria-invalid={numberError} className={input} onChange={(event) => setNumber(event.target.value)} />
        </label>
        <button type="button" className={button} disabled={suggestion.isPending || issue.isPending}
          onClick={() => suggestion.mutate()}>Сгенерировать</button>
      </div>
      {numberError && <p className="text-red-700" role="alert">{error.message}</p>}
      {suggestion.isError && <p className="text-red-700" role="alert">
        Не удалось сгенерировать номер. Попробуйте ещё раз.
      </p>}
      <label className="grid gap-1">
        Номинал, ₽
        <input required type="number" min={1} step={1} value={nominal} className={input}
          onChange={(event) => setNominal(event.target.value)} />
      </label>
      <label className="grid gap-1">
        Действует до ({Intl.DateTimeFormat().resolvedOptions().timeZone})
        <input required type="datetime-local" value={expiry} className={input}
          onChange={(event) => setExpiry(event.target.value)} />
      </label>
      <label className="grid gap-1">
        Надпись
        <input value={inscription} className={input} onChange={(event) => setInscription(event.target.value)} />
      </label>
      {error && !numberError && <p className="text-red-700" role="alert">{error.message}</p>}
      <button type="submit" className={button} disabled={issue.isPending || !Number.isSafeInteger(nominalRub)}>
        Выпустить
      </button>
    </form>
  );
}

function CertificateSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: qk.certificateSettings, queryFn: getCertificateSettings });
  const [days, setDays] = useState<string>();
  const refresh = () => queryClient.invalidateQueries({ queryKey: qk.certificateSettings });
  const save = useMutation({
    mutationFn: updateCertificateSettings,
    onSuccess: async () => { await refresh(); setDays(undefined); },
  });
  const publish = useMutation({
    mutationFn: ({ id, published }: { id: string; published: boolean }) => publishCertificateOffer(id, published),
    onSuccess: refresh,
  });
  if (settings.isPending) return <p role="status">Загрузка настроек…</p>;
  if (settings.isError) return <button type="button" className={button} onClick={() => void settings.refetch()}>
    Не удалось загрузить настройки. Повторить
  </button>;

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (days !== undefined && !save.isPending) save.mutate(days === '' ? null : Number(days));
      }}>
        <label className="grid gap-1">
          Срок по умолчанию, дней
          <input type="number" min={1} step={1} className={input}
            value={days ?? settings.data.validity_days ?? ''} onChange={(event) => setDays(event.target.value)} />
        </label>
        <button type="submit" className={button} disabled={days === undefined || save.isPending}>Сохранить</button>
      </form>
      {save.isError && <p className="text-red-700" role="alert">{parseApiError(save.error).message}</p>}
      <h2 className="font-semibold">Номиналы на витрине</h2>
      {!settings.data.offers.length && <p>В каталоге пока нет номиналов</p>}
      {settings.data.offers.map((offer) => (
        <div key={offer.id} className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={offer.published} disabled={publish.isPending}
              onChange={(event) => publish.mutate({ id: offer.id, published: event.target.checked })} />
            {rubles(offer.nominal_rub)}
          </label>
          <Link className="underline" href={`/shop?offer=${offer.id}`}>Редактировать в витрине</Link>
        </div>
      ))}
      {publish.isError && <p className="text-red-700" role="alert">{parseApiError(publish.error).message}</p>}
    </div>
  );
}
