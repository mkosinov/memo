'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  debitRecordCertificate, getRecordCertificatePayments, listCertificates,
  reverseRecordCertificate,
  type CertificateCard, type CertificatePayment,
} from '@memo/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { qk } from '@/lib/queryKeys';
import { parseApiError } from '@/app/lib/api/parseApiError';

const fieldClass = 'rounded border border-[var(--line)] bg-white px-2 py-1';
const buttonClass = 'rounded border border-[var(--line)] px-2 py-1 disabled:opacity-50';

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

export function CertificatePayments({ recordId, due, readOnly }: {
  recordId: string;
  due: number;
  readOnly?: boolean;
}) {
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' && !readOnly;
  const query = useCertificatePayments(recordId);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState('');
  const [certificate, setCertificate] = useState<CertificateCard>();
  const [amount, setAmount] = useState('');
  const [command, setCommand] = useState<{ fingerprint: string; id: string }>();
  const [reversal, setReversal] = useState<{ row: CertificatePayment; id: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    await Promise.all([
      qk.certificates, ['payments'], ['records'], ['record'], ['activities'], ['clients'], ['client'],
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }

  async function find() {
    setBusy(true);
    setError('');
    try {
      const match = (await listCertificates(number)).items[0];
      setCertificate(match);
      setAmount(match ? String(Math.min(match.balance_rub, due)) : '');
      if (!match) setError('Сертификат не найден');
      else if (match.status === 'expired') setError('Срок действия сертификата истёк');
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }

  async function debit() {
    if (!certificate || busy) return;
    const value = Number(amount);
    const fingerprint = JSON.stringify([certificate.number, value]);
    const id = command?.fingerprint === fingerprint ? command.id : crypto.randomUUID();
    setCommand({ fingerprint, id });
    setBusy(true);
    setError('');
    try {
      await debitRecordCertificate(recordId, {
        request_id: id, certificate_number: certificate.number, amount_rub: value,
      });
      setOpen(false);
      setCertificate(undefined);
      setNumber('');
      setAmount('');
      setCommand(undefined);
      await refresh();
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }

  async function reverse() {
    if (!reversal || busy) return;
    setBusy(true);
    setError('');
    try {
      await reverseRecordCertificate(recordId, reversal.row.debit_id, reversal.id);
      setReversal(undefined);
      await refresh();
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }

  const validAmount = Number.isSafeInteger(Number(amount)) && Number(amount) > 0;
  if (!query.isError && !query.data?.length && !open && !(canWrite && due > 0)) return null;
  return (
    <div className="space-y-2 text-sm" aria-label="Оплаты сертификатом">
      {query.isError && <button type="button" className={buttonClass} onClick={() => void query.refetch()}>
        Не удалось загрузить оплаты сертификатом. Повторить
      </button>}
      {query.data?.map((row) => (
        <div key={row.debit_id} className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Сертификат {row.certificate_id && (
              <Link className="underline" href={`/certificates/${row.certificate_id}`}>
                {row.certificate_number}
              </Link>
            )} · {row.amount_rub.toLocaleString('ru-RU')} ₽
            {row.reversed && ' · Возврат'}
            <span className="text-ink-mid"> · {new Date(row.operation_at).toLocaleString('ru-RU', {
              dateStyle: 'short', timeStyle: 'short',
            })}</span>
          </span>
          {canWrite && row.can_reverse && !row.reversed && (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => {
              setError('');
              setReversal({ row, id: crypto.randomUUID() });
            }}>Отменить списание</button>
          )}
        </div>
      ))}
      {reversal && (
        <div role="dialog" aria-label="Отменить списание" className="space-y-2 rounded border border-[var(--line)] p-2">
          <p>Вернуть {reversal.row.amount_rub} ₽ на сертификат {reversal.row.certificate_number}?
            Денежная доплата останется проведённой.</p>
          <div className="flex gap-2">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void reverse()}>
              Подтвердить возврат
            </button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setReversal(undefined)}>
              Закрыть
            </button>
          </div>
        </div>
      )}
      {canWrite && due > 0 && !open && (
        <button type="button" className={buttonClass} onClick={() => {
          setError('');
          setOpen(true);
        }}>Оплатить сертификатом</button>
      )}
      {canWrite && open && (
        <div className="space-y-2 rounded border border-[var(--line)] p-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">
              Номер сертификата
              <input className={fieldClass} value={number} maxLength={6} disabled={busy}
                onChange={(event) => {
                  setNumber(event.target.value);
                  setCertificate(undefined);
                }} />
            </label>
            <button type="button" className={buttonClass} disabled={busy || !/^[A-Za-z0-9]{6}$/.test(number)}
              onClick={() => void find()}>Найти</button>
          </div>
          {certificate && <p>Остаток {certificate.balance_rub.toLocaleString('ru-RU')} ₽</p>}
          {certificate?.status === 'active' && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1">
                Сумма списания, ₽
                <input className={fieldClass} type="number" min={1} step={1} value={amount} disabled={busy}
                  onChange={(event) => setAmount(event.target.value)} />
              </label>
              <button type="button" className={buttonClass} disabled={busy || !validAmount}
                onClick={() => void debit()}>Списать</button>
            </div>
          )}
          <button type="button" className={buttonClass} disabled={busy} onClick={() => {
            setOpen(false);
            setError('');
          }}>Закрыть</button>
        </div>
      )}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  );
}
