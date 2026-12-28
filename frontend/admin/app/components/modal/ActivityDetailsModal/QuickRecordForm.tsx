'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, createQuickRecord, type QuickRecordCreate } from '@memo/api-client';
import type { Tariff } from '@memo/domain';
import { StepperInput } from '@/app/components/shared/StepperInput';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';
import { invalidateEntities } from '@/lib/invalidate';
import { qk } from '@/lib/queryKeys';
import { resolveDefaultTariff } from '@/lib/tariff-resolver';

type TariffRow = { id: string; tariffId: string; quantity: number };
type PaymentRow = { id: string; cashboxId: string; amount: string };

const guestLimit = 99;
const inputClass = 'min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-2 text-sm';
const linkClass = 'min-h-11 text-sm font-medium text-brand hover:underline';
const rubles = new Intl.NumberFormat('ru-RU');

function money(amount: number) {
  return `${rubles.format(amount)} ₽`;
}

export function QuickRecordForm({
  activityId,
  serviceTariffs,
  cashboxIds,
  onCreated,
}: {
  activityId: string;
  serviceTariffs: Tariff[];
  cashboxIds?: string[];
  onCreated: () => void;
}) {
  const formId = useId();
  const queryClient = useQueryClient();
  const cashboxesQuery = useActiveCashboxes();
  const availableCashboxes = (cashboxesQuery.data ?? []).filter(
    (cashbox) => !cashboxIds?.length || cashboxIds.includes(cashbox.id),
  );
  const defaultTariffId = resolveDefaultTariff(serviceTariffs, null)?.id ?? '';
  const onlyCashboxId = availableCashboxes.length === 1 ? availableCashboxes[0].id : '';
  const [tariffRows, setTariffRows] = useState<TariffRow[]>([{ id: 'initial', tariffId: '', quantity: 1 }]);
  const [cashboxId, setCashboxId] = useState('');
  const [paymentRows, setPaymentRows] = useState<PaymentRow[] | null>(null);
  const [status, setStatus] = useState<NonNullable<QuickRecordCreate['status']>>('visited');
  const [isSaving, setIsSaving] = useState(false);
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);

  const getTariff = (id: string) => serviceTariffs.find((tariff) => tariff.id === (id || defaultTariffId));
  const priceOf = (row: TariffRow) => getTariff(row.tariffId)?.price ?? 0;
  const guestCount = tariffRows.reduce((sum, row) => sum + row.quantity, 0);
  const total = tariffRows.reduce((sum, row) => sum + priceOf(row) * row.quantity, 0);
  const selectedCashbox = (id: string) =>
    id ? (availableCashboxes.find((box) => box.id === id)?.id ?? '') : onlyCashboxId;
  const payments =
    total === 0
      ? []
      : paymentRows
        ? paymentRows.map((row) => ({
            cashbox_id: selectedCashbox(row.cashboxId),
            amount: Number(row.amount),
          }))
        : [{ cashbox_id: selectedCashbox(cashboxId), amount: total }];
  const difference = total - payments.reduce((sum, payment) => sum + payment.amount, 0);
  const canSave =
    !unknownOutcome &&
    tariffRows.every((row) => serviceTariffs.length === 0 || getTariff(row.tariffId)) &&
    difference === 0 &&
    payments.every(
      (payment) => payment.cashbox_id && Number.isSafeInteger(payment.amount) && payment.amount > 0,
    );

  const updateTariff = (id: string, patch: Partial<Pick<TariffRow, 'tariffId' | 'quantity'>>) =>
    setTariffRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const updatePayment = (id: string, patch: Partial<Pick<PaymentRow, 'cashboxId' | 'amount'>>) =>
    setPaymentRows((rows) => rows?.map((row) => (row.id === id ? { ...row, ...patch } : row)) ?? null);

  function addTariff() {
    const unused = serviceTariffs.find(
      (tariff) => !tariffRows.some((row) => getTariff(row.tariffId)?.id === tariff.id),
    );
    if (unused && guestCount < guestLimit) {
      setTariffRows([...tariffRows, { id: crypto.randomUUID(), tariffId: unused.id, quantity: 1 }]);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || !canSave) return;
    saving.current = true;
    setIsSaving(true);
    setError('');
    try {
      await createQuickRecord({
        activity_id: activityId,
        status,
        tariffs: tariffRows.map((row) => ({
          tariff_id: getTariff(row.tariffId)?.id ?? null,
          quantity: row.quantity,
        })),
        payments,
      });
      invalidateEntities(queryClient, ['records', 'visits', 'payments']);
      if (payments.length) void queryClient.invalidateQueries({ queryKey: qk.cashboxes });
      onCreated();
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500) {
        setUnknownOutcome(true);
        invalidateEntities(queryClient, ['records', 'payments']);
        setError('Не удалось подтвердить сохранение. Проверьте список записей перед повторной попыткой.');
      } else {
        setError(parseApiError(cause).message);
        if (cause.code === 'CASHBOX_UNAVAILABLE' || cause.code === 'CASHBOX_NOT_FOUND') {
          void cashboxesQuery.refetch();
        }
      }
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  const cashboxOptions = (
    <>
      <option value="">Выберите кассу</option>
      {availableCashboxes.map((box) => (
        <option key={box.id} value={box.id}>
          {box.name}
        </option>
      ))}
    </>
  );

  return (
    <form className="p-4" onSubmit={submit}>
      <fieldset disabled={isSaving} className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink">Тарифы и гости</legend>
          {tariffRows.map((row, index) => (
            <div key={row.id} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <select
                aria-label={`Тариф ${index + 1}`}
                className={`${inputClass} min-w-0 flex-1`}
                value={row.tariffId || defaultTariffId}
                onChange={(event) => updateTariff(row.id, { tariffId: event.target.value })}
              >
                <option value="" disabled>
                  {serviceTariffs.length ? 'Выберите тариф' : 'Без тарифа'}
                </option>
                {serviceTariffs.map((tariff) => (
                  <option key={tariff.id} value={tariff.id}>
                    {tariff.title} · {money(tariff.price)}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor={`${formId}-quantity-${row.id}`}>
                Гостей по тарифу {index + 1}
              </label>
              <div className="w-32 shrink-0">
                <StepperInput
                  value={row.quantity}
                  onChange={(quantity) => updateTariff(row.id, { quantity })}
                  min={1}
                  max={guestLimit - guestCount + row.quantity}
                  id={`${formId}-quantity-${row.id}`}
                  decrementLabel={`Убрать гостя из строки ${index + 1}`}
                  incrementLabel={`Добавить гостя в строку ${index + 1}`}
                />
              </div>
              <span className="whitespace-nowrap text-sm tabular-nums">
                {money(priceOf(row) * row.quantity)}
              </span>
              {tariffRows.length > 1 && (
                <button
                  type="button"
                  className="min-h-11 min-w-8 text-ink-mid"
                  aria-label={`Удалить тариф ${index + 1}`}
                  onClick={() => setTariffRows(tariffRows.filter((item) => item.id !== row.id))}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {serviceTariffs.some(
            (tariff) => !tariffRows.some((row) => getTariff(row.tariffId)?.id === tariff.id),
          ) && (
            <button
              type="button"
              className={linkClass}
              disabled={guestCount === guestLimit}
              onClick={addTariff}
            >
              + Добавить тариф
            </button>
          )}
        </fieldset>

        <div className="flex items-center justify-between border-t border-[var(--line)] pt-3 text-sm">
          <span>Гостей: {guestCount}</span>
          <strong className="tabular-nums">Итого {money(total)}</strong>
        </div>

        {total > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">
              {paymentRows ? 'Детализация оплаты' : 'Оплата'}
            </legend>
            {cashboxesQuery.data === undefined && cashboxesQuery.isError ? (
              <button type="button" className={linkClass} onClick={() => void cashboxesQuery.refetch()}>
                Не удалось загрузить кассы. Повторить
              </button>
            ) : cashboxesQuery.data === undefined ? (
              <p className="text-sm text-ink-mid">Загрузка касс…</p>
            ) : availableCashboxes.length === 0 ? (
              <p className="text-sm text-ink-mid">
                Нет доступных касс. Проверьте кассы в настройках локации.
              </p>
            ) : !paymentRows ? (
              <>
                <select
                  aria-label="Касса"
                  className={inputClass}
                  value={selectedCashbox(cashboxId)}
                  onChange={(event) => setCashboxId(event.target.value)}
                >
                  {cashboxOptions}
                </select>
                {availableCashboxes.length > 1 && (
                  <button
                    type="button"
                    className={linkClass}
                    onClick={() =>
                      setPaymentRows([
                        {
                          id: crypto.randomUUID(),
                          cashboxId: selectedCashbox(cashboxId),
                          amount: String(total),
                        },
                        { id: crypto.randomUUID(), cashboxId: '', amount: '' },
                      ])
                    }
                  >
                    Детализация оплаты
                  </button>
                )}
              </>
            ) : (
              <>
                {paymentRows.map((row, index) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <select
                      aria-label={`Касса ${index + 1}`}
                      className={`${inputClass} min-w-0 flex-1`}
                      value={selectedCashbox(row.cashboxId)}
                      onChange={(event) => updatePayment(row.id, { cashboxId: event.target.value })}
                    >
                      {cashboxOptions}
                    </select>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      placeholder="₽"
                      aria-label={`Сумма оплаты ${index + 1}, ₽`}
                      className={`${inputClass} max-w-28`}
                      value={row.amount}
                      onChange={(event) => updatePayment(row.id, { amount: event.target.value })}
                    />
                    {paymentRows.length > 1 && (
                      <button
                        type="button"
                        className="min-h-11 min-w-8 text-ink-mid"
                        aria-label={`Удалить оплату ${index + 1}`}
                        onClick={() => setPaymentRows(paymentRows.filter((item) => item.id !== row.id))}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                <div className="flex flex-wrap gap-x-4">
                  <button
                    type="button"
                    className={linkClass}
                    disabled={paymentRows.length === 99}
                    onClick={() =>
                      setPaymentRows([
                        ...paymentRows,
                        {
                          id: crypto.randomUUID(),
                          cashboxId: '',
                          amount: difference > 0 ? String(difference) : '',
                        },
                      ])
                    }
                  >
                    + Добавить оплату
                  </button>
                  <button type="button" className={linkClass} onClick={() => setPaymentRows(null)}>
                    Одна касса
                  </button>
                </div>
                <p className="text-sm text-ink-mid" aria-live="polite">
                  {difference > 0
                    ? `Осталось распределить ${money(difference)}`
                    : difference < 0
                      ? `Сумма превышена на ${money(-difference)}`
                      : `Распределено ${money(total)}`}
                </p>
              </>
            )}
          </fieldset>
        )}

        <div className="flex items-center gap-3">
          <label htmlFor={`${formId}-status`} className="shrink-0 text-sm">
            Посещение
          </label>
          <select
            id={`${formId}-status`}
            className={inputClass}
            value={status}
            onChange={(event) => setStatus(event.target.value === 'waiting' ? 'waiting' : 'visited')}
          >
            <option value="visited">Пришел</option>
            <option value="waiting">Ожидается</option>
          </select>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={!canSave || isSaving}
          className="min-h-11 w-full rounded-lg bg-brand px-3 text-sm font-medium text-white disabled:opacity-50"
        >
          {isSaving ? 'Сохранение…' : `Сохранить · ${guestCount} гост. · ${money(total)}`}
        </button>
      </fieldset>
    </form>
  );
}
