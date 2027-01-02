import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { CertificateDebitForm, CertificatePaymentDelete, CertificatePaymentLabel } from '@/app/components/shared/record/blocks/CertificatePayments';
import { debitRecordCertificate, getCertificate, listCertificates, reverseRecordCertificate } from '@memo/api-client';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }));
vi.mock('@memo/api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@memo/api-client')>(),
  listCertificates: vi.fn(),
  getCertificate: vi.fn(),
  debitRecordCertificate: vi.fn(),
  reverseRecordCertificate: vi.fn(),
}));

const card = { id: 'cert-1', number: 'AB12CD', nominal_rub: 5000, balance_rub: 3000,
  issued_at: '2026-01-01', expires_at: '2028-01-01', status: 'active' as const };
const row = { debit_id: 17, amount_rub: 1500, operation_at: '2027-01-02T10:00:00Z',
  reversed: false, can_reverse: true, certificate_id: card.id, certificate_number: card.number };

function show(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

describe('certificate payment controls', () => {
  it('prefills the smaller of due and balance, supports a partial debit', async () => {
    vi.mocked(listCertificates).mockResolvedValue({ items: [card], page: 1, per_page: 20, total: 1 });
    vi.mocked(debitRecordCertificate).mockResolvedValue({ operation_id: 1, balance_rub: 1500 });
    const close = vi.fn();
    show(<CertificateDebitForm recordId="record-1" due={2000} onClose={close} />);
    fireEvent.change(screen.getByLabelText('Номер сертификата'), { target: { value: card.number } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    const amount = await screen.findByLabelText('Сумма списания, ₽');
    expect(amount).toHaveValue(2000);
    fireEvent.change(amount, { target: { value: '2500' } });
    expect(screen.getByRole('button', { name: 'Списать' })).toBeDisabled();
    fireEvent.change(amount, { target: { value: '1500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Списать' }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(debitRecordCertificate).toHaveBeenCalledWith('record-1', expect.objectContaining({
      request_id: expect.any(String), certificate_number: card.number, amount_rub: 1500,
    }));
  });

  it('opens the info popover with a live balance and deeplink', async () => {
    vi.mocked(getCertificate).mockResolvedValue(card);
    show(<CertificatePaymentLabel row={row} />);
    fireEvent.click(screen.getByRole('button', { name: /Информация о сертификате/ }));
    expect(await screen.findByRole('link', { name: /Открыть в реестре сертификатов/ })).toHaveAttribute('href', '/certificates/cert-1');
    await waitFor(() => expect(screen.getByText(/Остаток: 3/)).toBeInTheDocument());
  });

  it('delete confirms and reverses the certificate instead of deleting a cash payment', async () => {
    vi.mocked(reverseRecordCertificate).mockResolvedValue({ operation_id: 2, balance_rub: 4500 });
    show(<CertificatePaymentDelete row={row} recordId="record-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить оплату сертификатом' }));
    expect(reverseRecordCertificate).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Денежная доплата останется проведённой');
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить возврат' }));
    await waitFor(() => expect(reverseRecordCertificate).toHaveBeenCalledWith('record-1', 17, expect.any(String)));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
