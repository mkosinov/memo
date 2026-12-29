import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuickRecord } from '@memo/api-client';
import { QuickRecordForm } from '@/app/components/modal/ActivityDetailsModal/QuickRecordForm';

vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  createQuickRecord: vi.fn(),
}));

vi.mock('@/hooks/useActiveCashboxes', () => ({
  useActiveCashboxes: () => ({
    data: [
      { id: 'cash', name: 'Наличные' },
      { id: 'qr', name: 'QR' },
    ],
  }),
}));

const tariffs = [
  { id: 'main', title: 'Основной', price: 1900, audience: 'all', description: null },
  { id: 'extended', title: 'Расширенный', price: 4000, audience: 'all', description: null },
] as const;

function renderForm(cashboxIds?: string[]) {
  const onCreated = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <QuickRecordForm
        activityId="activity"
        serviceTariffs={[...tariffs]}
        cashboxIds={cashboxIds}
        onCreated={onCreated}
      />
    </QueryClientProvider>,
  );
  return onCreated;
}

describe('Быстрая запись', () => {
  beforeEach(() => vi.clearAllMocks());

  it('substitutes the single configured cashbox and saves anonymously', async () => {
    const onCreated = renderForm(['qr']);
    expect(screen.getByLabelText('Касса')).toHaveValue('qr');
    expect(screen.getByLabelText('Посещение')).toHaveDisplayValue('Пришел');
    fireEvent.click(screen.getByRole('button', { name: 'Создать запись' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(createQuickRecord).toHaveBeenCalledWith({
      activity_id: 'activity',
      status: 'visited',
      tariffs: [{ tariff_id: 'main', quantity: 1 }],
      payments: [{ cashbox_id: 'qr', amount: 1900 }],
    });
  });

  it('splits the total across cashboxes independently of tariff amounts', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Добавить гостя в строку 1' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Добавить тариф' }));
    fireEvent.change(screen.getByLabelText('Касса'), { target: { value: 'cash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Детализация оплаты' }));
    fireEvent.change(screen.getByLabelText('Касса 2'), { target: { value: 'qr' } });
    fireEvent.change(screen.getByLabelText('Сумма оплаты 1, ₽'), { target: { value: '3000' } });
    const save = screen.getByRole('button', { name: 'Создать запись' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Сумма оплаты 2, ₽'), { target: { value: '4800' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(createQuickRecord).toHaveBeenCalledWith({
        activity_id: 'activity',
        status: 'visited',
        tariffs: [
          { tariff_id: 'main', quantity: 2 },
          { tariff_id: 'extended', quantity: 1 },
        ],
        payments: [
          { cashbox_id: 'cash', amount: 3000 },
          { cashbox_id: 'qr', amount: 4800 },
        ],
      }),
    );
  });
});
