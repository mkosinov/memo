'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { getCertificate, listCertificateOperations } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';

const labels = { issue: 'Выпуск', debit: 'Списание', refund: 'Возврат' };

export default function CertificatePage() {
  const { id } = useParams<{ id: string }>();
  const [page, setPage] = useState(1);
  const [operationTarget, setOperationTarget] = useState<number>();
  const certificate = useQuery({ queryKey: qk.certificate(id), queryFn: () => getCertificate(id) });
  const operations = useQuery({
    queryKey: qk.certificateOperations(id, page),
    queryFn: () => listCertificateOperations(id, page),
    enabled: Boolean(certificate.data),
  });
  useEffect(() => {
    if (operationTarget === undefined || !operations.data) return;
    const target = document.getElementById(`operation-${operationTarget}`);
    if (target) {
      target.focus();
      setOperationTarget(undefined);
    }
  }, [operationTarget, operations.data]);
  const card = certificate.data;
  return (
    <main className="space-y-4 p-4 md:p-6">
      <Link href="/certificates" className="underline">К реестру</Link>
      {certificate.isPending && <p role="status">Загрузка сертификата…</p>}
      {certificate.isError && <button type="button" className="underline" onClick={() => void certificate.refetch()}>
        Не удалось открыть сертификат. Повторить
      </button>}
      {card && (
        <>
          <h1 className="text-xl font-semibold">Сертификат {card.number}</h1>
          <dl className="grid max-w-lg grid-cols-2 gap-2 rounded border border-[var(--line)] p-3">
            <dt>Номинал</dt><dd>{card.nominal_rub.toLocaleString('ru-RU')} ₽</dd>
            <dt>Остаток</dt><dd>{card.balance_rub.toLocaleString('ru-RU')} ₽</dd>
            <dt>Выпущен</dt><dd>{new Date(card.issued_at).toLocaleString('ru-RU')}</dd>
            <dt>Действует до</dt><dd>{new Date(card.expires_at).toLocaleString('ru-RU')}</dd>
            <dt>Статус</dt><dd>{{ active: 'Действующий', expired: 'Истёк', spent: 'Израсходован' }[card.status]}</dd>
          </dl>
          <h2 className="font-semibold">История операций</h2>
          {operations.isPending && <p role="status">Загрузка истории…</p>}
          {operations.isError && <button type="button" className="underline" onClick={() => void operations.refetch()}>
            Не удалось загрузить историю. Повторить
          </button>}
          <ul className="max-w-3xl divide-y divide-[var(--line)]">
            {operations.data?.items.map((row) => (
              <li key={row.id} className="space-y-1 py-3" id={`operation-${row.id}`} tabIndex={-1}>
                <p className="font-medium">{labels[row.kind]} · {row.amount_rub.toLocaleString('ru-RU')} ₽</p>
                <p>Остаток {row.balance_after_rub.toLocaleString('ru-RU')} ₽ · {new Date(row.operation_at).toLocaleString('ru-RU')}</p>
                {row.actor_id && <p>Оператор {row.actor_name ?? row.actor_id}</p>}
                {row.target_id && <p>
                  {row.record_exists ? (
                    <Link className="underline" href={`/records/${encodeURIComponent(row.target_id)}`}>
                      Запись {row.target_id}
                    </Link>
                  ) : <>{row.target_kind === 'record' ? 'Запись' : 'Заказ'} {row.target_id}</>}
                </p>}
                {row.reversal_of_id !== null && row.reversal_page != null && (
                  <a className="underline" href={`#operation-${row.reversal_of_id}`} onClick={(event) => {
                    event.preventDefault();
                    if (row.reversal_of_id === null || row.reversal_page == null) return;
                    setPage(row.reversal_page);
                    setOperationTarget(row.reversal_of_id);
                  }}>Исходное списание № {row.reversal_of_id}</a>
                )}
              </li>
            ))}
          </ul>
          {operations.data && (page > 1 || operations.data.total > operations.data.per_page) && (
            <div className="flex gap-3">
              <button type="button" className="underline disabled:opacity-50"
                onClick={() => setPage(page - 1)} disabled={page === 1}>Назад</button>
              <span>Страница {page}</span>
              <button type="button" className="underline disabled:opacity-50" onClick={() => setPage(page + 1)}
                disabled={page * operations.data.per_page >= operations.data.total}>Дальше</button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
