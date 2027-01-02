'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Trash2 } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  debitRecordCertificate, getCertificate, getRecordCertificatePayments, listCertificates,
  reverseRecordCertificate,
  type CertificateCard, type CertificatePayment,
} from '@memo/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { qk } from '@/lib/queryKeys';
import { isNetworkError, parseApiError } from '@/app/lib/api/parseApiError';

const fieldClass = 'w-full min-w-0 rounded border border-[var(--line)] bg-white px-2 py-1 max-md:min-h-11';
const buttonClass = 'shrink-0 rounded border border-[var(--line)] px-2 py-1 disabled:opacity-50 max-md:min-h-11';
export const CERTIFICATE_METHOD = '__certificate__';

export function useCertificatePayments(recordId: string) {
  return useQuery({
    queryKey: qk.recordCertificatePayments(recordId),
    queryFn: () => getRecordCertificatePayments(recordId),
    enabled: Boolean(recordId),
  });
}

export function certificatePaidAmount(rows: CertificatePayment[] = []) {
  return rows.reduce((total, row) => total + (row.reversed ? 0 : row.amount_rub), 0);
}

function useRefreshCertificatePayments() {
  const queryClient = useQueryClient();
  return () => Promise.all([
    qk.certificates, ['payments'], ['records'], ['record'], ['activities'], ['clients'], ['client'],
  ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** Shared number / balance / amount UI; no cashbox income is created. */
export function CertificateDebitForm({ recordId, due, onClose }: {
  recordId: string;
  due: number;
  onClose: () => void;
}) {
  const refresh = useRefreshCertificatePayments();
  const [number, setNumber] = useState('');
  const [certificate, setCertificate] = useState<CertificateCard>();
  const [amount, setAmount] = useState('');
  const command = useRef<{ fingerprint: string; id: string }>();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function find() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const match = (await listCertificates(number)).items.find((item) => item.number === number);
      setCertificate(match);
      setAmount(match ? String(Math.min(match.balance_rub, due)) : '');
      if (!match) setError('Сертификат не найден');
      else if (match.status === 'expired') setError('Срок действия сертификата истёк');
      else if (match.status === 'spent') setError('Сертификат уже использован');
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const value = Number(amount);
  const validAmount = certificate?.status === 'active' && Number.isSafeInteger(value) &&
    value > 0 && value <= certificate.balance_rub && value <= due;

  async function debit() {
    if (!certificate || !validAmount || busyRef.current) return;
    busyRef.current = true;
    const fingerprint = JSON.stringify([certificate.number, value]);
    const id = command.current?.fingerprint === fingerprint ? command.current.id : crypto.randomUUID();
    command.current = { fingerprint, id };
    setBusy(true);
    setError('');
    try {
      await debitRecordCertificate(recordId, {
        request_id: id, certificate_number: certificate.number, amount_rub: value,
      });
      await refresh();
      onClose();
    } catch (failure) {
      setError(parseApiError(failure).message);
      if (isNetworkError(failure)) await refresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-[var(--line)] p-3 text-sm" aria-label="Оплата сертификатом">
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          Номер сертификата
          <input className={fieldClass} value={number} maxLength={6} disabled={busy}
            onChange={(event) => {
              setNumber(event.target.value);
              setCertificate(undefined);
              setError('');
            }} />
        </label>
        <button type="button" className={buttonClass} disabled={busy || !/^[A-Za-z0-9]{6}$/.test(number)}
          onClick={() => void find()}>Найти</button>
      </div>
      {certificate && <p>Остаток {certificate.balance_rub.toLocaleString('ru-RU')} ₽</p>}
      {certificate?.status === 'active' && (
        <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-end">
          <label className="grid min-w-0 flex-1 gap-1">
            Сумма списания, ₽
            <input className={fieldClass} type="number" min={1} step={1} max={Math.min(certificate.balance_rub, due)} value={amount} disabled={busy}
              onChange={(event) => setAmount(event.target.value)} />
          </label>
          <button type="button" className={buttonClass} disabled={busy || !validAmount}
            onClick={() => void debit()}>Списать</button>
        </div>
      )}
      <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Закрыть</button>
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  );
}

export function CertificatePaymentLabel({ row }: { row: CertificatePayment }) {
  const [open, setOpen] = useState(false);
  const popupId = useId();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: qk.certificate(row.certificate_id ?? ''),
    queryFn: () => getCertificate(row.certificate_id!),
    enabled: open && Boolean(row.certificate_id),
  });
  return (
    <div className="relative min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <span>Сертификат{row.certificate_number ? ` ${row.certificate_number}` : ''}</span>
        {row.certificate_id && (
          <button type="button" aria-label={`Информация о сертификате ${row.certificate_number ?? ''}`}
            aria-expanded={open} aria-controls={open ? popupId : undefined}
            onClick={() => setOpen((prev) => !prev)}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px] font-semibold leading-none text-brand">i</button>
        )}
        {row.reversed && <span className="text-xs text-ink-light">Возврат</span>}
      </div>
      {open && row.certificate_id && (
        <div id={popupId} role="dialog" aria-label="Информация о сертификате"
          onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false); }}
          className="absolute left-0 top-full z-30 mt-2 w-56 max-w-[calc(100vw-40px)] space-y-2 rounded-lg bg-brand px-3 py-2 text-left text-xs font-normal text-white shadow-lg md:left-auto md:right-0">
          <div className="flex justify-between gap-2">
            <b>Сертификат {row.certificate_number}</b>
            <button type="button" aria-label="Закрыть подсказку" onClick={() => setOpen(false)}>×</button>
          </div>
          {isFetching && !data && <p>Загрузка…</p>}
          {isError && <button type="button" className="underline" onClick={() => void refetch()}>Не удалось загрузить. Повторить</button>}
          {data && <>
            <p>Номинал: {data.nominal_rub.toLocaleString('ru-RU')} ₽</p>
            <p>Остаток: {data.balance_rub.toLocaleString('ru-RU')} ₽</p>
            <p>Действует до {new Date(data.expires_at).toLocaleDateString('ru-RU')}</p>
            <p>{({ active: 'Активен', expired: 'Истёк', spent: 'Использован' })[data.status]}</p>
          </>}
          <Link className="block underline" href={`/certificates/${row.certificate_id}`}>Открыть в реестре сертификатов ↗</Link>
        </div>
      )}
    </div>
  );
}

/** The table's ordinary remove affordance reverses the certificate debit. */
export function CertificatePaymentDelete({ row, recordId, readOnly, mobile }: {
  row: CertificatePayment; recordId: string; readOnly?: boolean; mobile?: boolean;
}) {
  const { user } = useAuth();
  const refresh = useRefreshCertificatePayments();
  const [requestId, setRequestId] = useState<string>();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (readOnly || user?.role !== 'admin' || !row.can_reverse || row.reversed) return null;

  async function reverse() {
    if (!requestId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await reverseRecordCertificate(recordId, row.debit_id, requestId);
      await refresh();
      setRequestId(undefined);
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <button type="button" className={`text-ink-light hover:text-red-600 ${mobile ? 'flex min-h-11 min-w-8 items-center justify-center' : ''}`}
        aria-label="Удалить оплату сертификатом" title="Вернуть сумму на сертификат"
        data-testid={`certificate-payment-delete-${row.debit_id}`}
        onClick={() => { setError(''); setRequestId(crypto.randomUUID()); }}>{mobile ? <Trash2 size={14} /> : '×'}</button>
      {requestId && (
        <div role="dialog" aria-label="Отменить списание" className="absolute right-0 top-full z-30 mt-2 w-64 max-w-[calc(100vw-40px)] space-y-2 rounded-lg border border-[var(--line)] bg-white p-3 text-left text-sm shadow-lg">
          <p>Вернуть {row.amount_rub} ₽ на сертификат {row.certificate_number}? Денежная доплата останется проведённой.</p>
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void reverse()}>Подтвердить возврат</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setRequestId(undefined)}>Закрыть</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Read-only summary/panel entry point, which does not host a cashbox editor. */
export function CertificatePayments({ recordId, due, readOnly }: { recordId: string; due: number; readOnly?: boolean }) {
  const { user } = useAuth();
  const query = useCertificatePayments(recordId);
  const [open, setOpen] = useState(false);
  const canWrite = user?.role === 'admin' && !readOnly;
  return (
    <div className="space-y-2 text-sm" aria-label="Оплаты сертификатом">
      {query.isError && <button type="button" className={buttonClass} onClick={() => void query.refetch()}>Не удалось загрузить оплаты сертификатом. Повторить</button>}
      {query.data?.map((row) => (
        <div key={row.debit_id} className="flex items-center justify-between gap-2">
          <CertificatePaymentLabel row={row} />
          <span className="shrink-0">{row.amount_rub.toLocaleString('ru-RU')} ₽</span>
          <CertificatePaymentDelete recordId={recordId} row={row} readOnly={readOnly} />
        </div>
      ))}
      {canWrite && due > 0 && !open && <button type="button" className={buttonClass} onClick={() => setOpen(true)}>Оплатить сертификатом</button>}
      {canWrite && open && <CertificateDebitForm recordId={recordId} due={due} onClose={() => setOpen(false)} />}
    </div>
  );
}
