'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRecordData } from '@/hooks/useRecordData';
import { useRecordMutations } from '@/hooks/useRecordMutations';
import { RecordPaymentsTable } from '@/app/components/shared/record/blocks/RecordPaymentsTable';
import { certificatePaidAmount, useCertificatePayments } from '@/app/components/shared/record/blocks/CertificatePayments';

export default function RecordPaymentsPage() {
  const { id } = useParams<{ id: string }>();
  const { record, payments, isLoading } = useRecordData(id, '');
  const { data: certificatePayments } = useCertificatePayments(id);
  const { addPayment, patchPayment, refreshPayments, deletePaymentDeferred } = useRecordMutations(record?.activity_id ?? '', id);
  const certificatePaid = certificatePaidAmount(certificatePayments);
  const total = record?.visits.reduce((sum, visit) => sum + (visit.custom_price ?? visit.price), 0) ?? 0;
  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0) + certificatePaid;
  return (
    <main className="space-y-4 p-4 md:p-6">
      <Link href="/records" className="underline">К записям</Link>
      <h1 className="text-xl font-semibold">Оплата записи</h1>
      {isLoading && <p role="status">Загрузка записи…</p>}
      {!isLoading && !record && <p role="alert">Не удалось загрузить запись</p>}
      {record && (
        <>
          <p>Оплачено {paid.toLocaleString('ru-RU')} ₽ из {total.toLocaleString('ru-RU')} ₽</p>
          <RecordPaymentsTable recordId={id} payments={payments} certificatePaid={certificatePaid}
            defaultAmount={Math.max(0, total - paid)} certificateDebitDisabled={record.status === 'cancelled'}
            onAddPayment={addPayment} onRefreshPayments={refreshPayments} onPatchPayment={patchPayment}
            onDeletePayment={deletePaymentDeferred} />
        </>
      )}
    </main>
  );
}
