import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { ApiError } from '@memo/api-client';
import type { Cashbox } from '@memo/api-client';
import {
  CashboxModal,
  parsePercentToBasisPoints,
  basisPointsToPercentInput,
  kopecksToRubInput,
} from '../app/(main)/cashboxes/components/CashboxModal';
import type { CashboxModalProps } from '../app/(main)/cashboxes/components/CashboxModal';

// ─── Fixtures (GH #850 — the seeded-directory row shapes) ───────────────────

const PERCENT_CASHBOX: Cashbox = {
  id: 'cb-1',
  name: 'Карта',
  commission_kind: 'percent',
  commission_basis_points: 250,
  commission_fixed_kopecks: null,
  is_active: true,
  balance_kopecks: 0,
  operations_count: 0,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

const FIXED_CASHBOX: Cashbox = {
  id: 'cb-2',
  name: 'Терминал',
  commission_kind: 'fixed',
  commission_basis_points: 0,
  commission_fixed_kopecks: 3000,
  is_active: true,
  balance_kopecks: 0,
  operations_count: 0,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

/**
 * The rate-locked shape: ANY operations history freezes the rule (spec —
 * a payment row locks even after reversal; the directory row exposes only
 * the aggregate count, so the UI locks conservatively on it).
 */
const LOCKED_CASHBOX: Cashbox = {
  ...PERCENT_CASHBOX,
  id: 'cb-3',
  name: 'Наличные',
  operations_count: 3,
};

// ─── Helpers ────────────────────────────────────────────────────────────────

function renderModal(overrides: Partial<CashboxModalProps> = {}) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <CashboxModal
      cashbox={null}
      onSubmit={onSubmit}
      onClose={onClose}
      title="Новая касса"
      {...overrides}
    />,
  );
  return { onSubmit, onClose };
}

function nameInput(): HTMLInputElement {
  // The label carries the required-star span — match by prefix (the
  // ServiceModal suite precedent), exact text would miss «Название *».
  return screen.getByLabelText(/^Название/) as HTMLInputElement;
}

/** The ONE rate input on the page — label flips with the commission kind. */
function rateInput(kind: 'percent' | 'fixed'): HTMLInputElement {
  return screen.getByLabelText(kind === 'percent' ? 'Ставка, %' : 'Сумма, ₽') as HTMLInputElement;
}

function clickSave() {
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
}

function type(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

// ─── Pure conversions ───────────────────────────────────────────────────────

describe('CashboxModal rate conversions', () => {
  it('parsePercentToBasisPoints: «2,50»/«2,5»/«2.5» → 250 (percent ×100 as whole hundredths)', () => {
    expect(parsePercentToBasisPoints('2,50')).toBe(250);
    expect(parsePercentToBasisPoints('2,5')).toBe(250);
    expect(parsePercentToBasisPoints('2.5')).toBe(250);
    expect(parsePercentToBasisPoints(' 2,50 ')).toBe(250);
  });

  it('parsePercentToBasisPoints: 100% ceiling and zero', () => {
    expect(parsePercentToBasisPoints('100')).toBe(10000);
    expect(parsePercentToBasisPoints('0')).toBe(0);
    expect(parsePercentToBasisPoints('0,01')).toBe(1);
  });

  it('parsePercentToBasisPoints: junk, minus and three decimals are null (client-error signal)', () => {
    expect(parsePercentToBasisPoints('2,505')).toBeNull();
    expect(parsePercentToBasisPoints('-5')).toBeNull();
    expect(parsePercentToBasisPoints('abc')).toBeNull();
    expect(parsePercentToBasisPoints('1 000')).toBeNull();
    expect(parsePercentToBasisPoints('')).toBeNull();
  });

  it('basisPointsToPercentInput / kopecksToRubInput: comma + exactly two decimals', () => {
    expect(basisPointsToPercentInput(250)).toBe('2,50');
    expect(basisPointsToPercentInput(0)).toBe('0,00');
    expect(basisPointsToPercentInput(10000)).toBe('100,00');
    expect(kopecksToRubInput(3000)).toBe('30,00');
    expect(kopecksToRubInput(0)).toBe('0,00');
  });
});

// ─── Create payloads: exclusive rate field per kind ─────────────────────────

describe('CashboxModal — create', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('percent create sends ONLY commission_basis_points — the fixed field never travels', async () => {
    const { onSubmit, onClose } = renderModal();
    type(nameInput(), 'Онлайн');
    type(rateInput('percent'), '2,50');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Онлайн',
      commission_kind: 'percent',
      commission_basis_points: 250,
    });
    const payload = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('commission_fixed_kopecks');
    expect(onClose).toHaveBeenCalled();
  });

  it('fixed create sends ONLY commission_fixed_kopecks — rubles → kopecks («30,5» → 3050)', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Терминал у входа');
    fireEvent.click(screen.getByTestId('cashbox-kind-fixed'));
    type(rateInput('fixed'), '30,5');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Терминал у входа',
      commission_kind: 'fixed',
      commission_fixed_kopecks: 3050,
    });
    const payload = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('commission_basis_points');
  });

  it('percent create with an empty rate sends 0 basis points («Без комиссии» by spec)', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Без комиссии');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Без комиссии',
      commission_kind: 'percent',
      commission_basis_points: 0,
    });
  });

  // ─── Client validation before the request ──────────────────────────────

  it('whitespace-only name is a client error — no request', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), '   ');
    clickSave();

    expect(await screen.findByText('Обязательное поле')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('percent above 100% is a client error — no request', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Жадная касса');
    type(rateInput('percent'), '150');
    clickSave();

    expect(
      await screen.findByText('Ставка не может быть больше 100%'),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('percent with three decimals is a client error — no request', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Дробная ставка');
    type(rateInput('percent'), '2,505');
    clickSave();

    expect(
      await screen.findByText('Ставка — число с максимум двумя знаками после запятой'),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('fixed with an empty amount is a client error (a fixed rule without a sum is incomplete)', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Терминал');
    fireEvent.click(screen.getByTestId('cashbox-kind-fixed'));
    clickSave();

    expect(await screen.findByText('Укажите сумму комиссии')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('fixed with fractional kopecks («30,005») and a typed minus are client errors', async () => {
    const { onSubmit } = renderModal();
    type(nameInput(), 'Терминал');
    fireEvent.click(screen.getByTestId('cashbox-kind-fixed'));
    type(rateInput('fixed'), '30,005');
    clickSave();

    expect(
      await screen.findByText('Сумма — в рублях, максимум два знака после запятой'),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // The same format guard covers a typed negative rate («отрицательная
    // ставка отвергается» — the regex admits no minus sign).
    type(rateInput('fixed'), '-30');
    clickSave();
    expect(
      await screen.findByText('Сумма — в рублях, максимум два знака после запятой'),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

// ─── Edit: prefill + diff-only PATCH ────────────────────────────────────────

describe('CashboxModal — edit (PATCH semantics)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prefills a percent row: name, rate «2,50», percent radio checked', () => {
    renderModal({ cashbox: PERCENT_CASHBOX, title: 'Редактировать кассу' });

    expect(nameInput().value).toBe('Карта');
    expect(rateInput('percent').value).toBe('2,50');
    expect(screen.getByTestId('cashbox-kind-percent')).toBeChecked();
    expect(screen.getByTestId('cashbox-kind-fixed')).not.toBeChecked();
  });

  it('prefills a fixed row: «30,00», fixed radio checked', () => {
    renderModal({ cashbox: FIXED_CASHBOX, title: 'Редактировать кассу' });

    expect(nameInput().value).toBe('Терминал');
    expect(rateInput('fixed').value).toBe('30,00');
    expect(screen.getByTestId('cashbox-kind-fixed')).toBeChecked();
  });

  it('a rate-only change sends ONLY commission_basis_points (name/kind stay absent)', async () => {
    const { onSubmit } = renderModal({
      cashbox: PERCENT_CASHBOX,
      title: 'Редактировать кассу',
    });
    type(rateInput('percent'), '3,00');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ commission_basis_points: 300 });
  });

  it('a rename sends ONLY name (the rule is untouched)', async () => {
    const { onSubmit } = renderModal({
      cashbox: PERCENT_CASHBOX,
      title: 'Редактировать кассу',
    });
    type(nameInput(), 'Карта курьера');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Карта курьера' });
  });

  it('a kind switch sends the new kind + its rate field (percent → fixed 30 ₽)', async () => {
    const { onSubmit } = renderModal({
      cashbox: PERCENT_CASHBOX,
      title: 'Редактировать кассу',
    });
    fireEvent.click(screen.getByTestId('cashbox-kind-fixed'));
    type(rateInput('fixed'), '30,00');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      commission_kind: 'fixed',
      commission_fixed_kopecks: 3000,
    });
  });

  it('a fully unchanged edit closes without a request (nothing to patch)', async () => {
    const { onSubmit, onClose } = renderModal({
      cashbox: PERCENT_CASHBOX,
      title: 'Редактировать кассу',
    });
    clickSave();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // ─── Server errors surface inline, form state intact ────────────────────

  it('409 CASHBOX_NAME_CONFLICT shows the backend message and KEEPS the typed input', async () => {
    const onSubmit = vi.fn().mockRejectedValue(
      new ApiError(409, 'Касса с таким названием уже существует', 'CASHBOX_NAME_CONFLICT'),
    );
    const onClose = vi.fn();
    render(
      <CashboxModal
        cashbox={PERCENT_CASHBOX}
        onSubmit={onSubmit}
        onClose={onClose}
        title="Редактировать кассу"
      />,
    );

    type(nameInput(), 'Наличные'); // collide with another active cashbox
    clickSave();

    const errorLine = await screen.findByTestId('cashbox-modal-error');
    expect(errorLine).toHaveTextContent('Касса с таким названием уже существует');
    // The form survives: typed name + prefilled rate are all still there.
    expect(nameInput().value).toBe('Наличные');
    expect(rateInput('percent').value).toBe('2,50');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a 422 rejection shows inline without changing form state', async () => {
    // VALIDATION_ERROR rides parseApiError's CODE_DEFAULTS copy — the same
    // text the real backend validation 422 surfaces in the modal.
    const onSubmit = vi.fn().mockRejectedValue(
      new ApiError(422, 'Проверьте правильность заполнения полей', 'VALIDATION_ERROR'),
    );
    const onClose = vi.fn();
    render(
      <CashboxModal
        cashbox={PERCENT_CASHBOX}
        onSubmit={onSubmit}
        onClose={onClose}
        title="Редактировать кассу"
      />,
    );

    type(rateInput('percent'), '4');
    clickSave();

    expect(await screen.findByTestId('cashbox-modal-error')).toHaveTextContent(
      'Проверьте правильность заполнения полей',
    );
    expect(rateInput('percent').value).toBe('4');
    expect(nameInput().value).toBe('Карта');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a successful retry after a conflict closes the modal', async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'Касса с таким названием уже существует', 'CASHBOX_NAME_CONFLICT'))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(
      <CashboxModal
        cashbox={PERCENT_CASHBOX}
        onSubmit={onSubmit}
        onClose={onClose}
        title="Редактировать кассу"
      />,
    );

    type(nameInput(), 'Карта курьера');
    clickSave();
    await screen.findByTestId('cashbox-modal-error');

    clickSave();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('cashbox-modal-error')).not.toBeInTheDocument();
  });
});

// ─── Rate lock (operations_count > 0 — the conservative UI agreement) ───────

describe('CashboxModal — rate lock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a row with operations_count > 0 disables the kind radios and the rate input; the name stays editable', () => {
    renderModal({ cashbox: LOCKED_CASHBOX, title: 'Редактировать кассу' });

    expect(screen.getByTestId('cashbox-kind-percent')).toBeDisabled();
    expect(screen.getByTestId('cashbox-kind-fixed')).toBeDisabled();
    expect(rateInput('percent')).toBeDisabled();
    expect(nameInput()).not.toBeDisabled();
    // The user gets an explanation, not a silent freeze.
    expect(screen.getByTestId('cashbox-rate-locked-hint')).toBeInTheDocument();
    // Rates keep showing the stored rule (the «не менять» state).
    expect(rateInput('percent').value).toBe('2,50');
  });

  it('a locked rename sends ONLY the name — no rate field ever travels', async () => {
    const { onSubmit } = renderModal({
      cashbox: LOCKED_CASHBOX,
      title: 'Редактировать кассу',
    });
    type(nameInput(), 'Наличные у окна');
    clickSave();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Наличные у окна' });
    const payload = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('commission_kind');
    expect(payload).not.toHaveProperty('commission_basis_points');
    expect(payload).not.toHaveProperty('commission_fixed_kopecks');
  });

  it('a locked unchanged edit closes without a request', async () => {
    const { onSubmit, onClose } = renderModal({
      cashbox: LOCKED_CASHBOX,
      title: 'Редактировать кассу',
    });
    clickSave();

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('an unlocked row (operations_count = 0) keeps the rate editable', () => {
    renderModal({ cashbox: PERCENT_CASHBOX, title: 'Редактировать кассу' });

    expect(screen.getByTestId('cashbox-kind-percent')).not.toBeDisabled();
    expect(rateInput('percent')).not.toBeDisabled();
    expect(screen.queryByTestId('cashbox-rate-locked-hint')).not.toBeInTheDocument();
  });
});
