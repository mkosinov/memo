/**
 * #850 Task 9.2 — RecordDetailsBody payment-row labels.
 *
 * The records detail panel (desktop 360px panel + mobile fullscreen stage)
 * reads each payment's `cashbox_name`; a legacy payment (both cashbox
 * fields null) renders «Касса не указана». The legacy `method` enum is
 * gone from the display entirely — neither the method map («Наличные» /
 * «Карта» / «Перевод») nor the old «Без метода» placeholder may leak back.
 *
 * The component is pure (props in, DOM out) — no provider mocks needed.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import type { PaymentResponse, RecordView } from '@memo/api-client';
import { RecordDetailsBody } from '../app/(main)/records/components/RecordDetailsBody';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const BASE_RECORD: RecordView = {
  id: 'rec-1',
  activity_id: 'act-1',
  client_id: 'client-1',
  status: 'waiting',
  seats: 1,
  comment: null,
  custom_price: null,
  source: 'staff',
  created_at: '2026-12-20T10:00:00Z',
  updated_at: '2026-12-20T10:00:00Z',
  visits: [
    {
      id: 'vis-1',
      record_id: 'rec-1',
      visitor_id: null,
      price: 1500,
      custom_price: null,
      status: 'waiting',
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:00:00Z',
    },
  ],
  client_name: 'Анна Смирнова',
  activity_start: '2026-12-20T10:00:00Z',
  service_title: 'Рисование акварелью',
  master_name: 'Иванова Мария',
  location_name: 'Студия на Арбате',
  master_color: null,
  is_private: false,
  paid: 0,
};

function paymentFixture(overrides: Partial<PaymentResponse> = {}): PaymentResponse {
  return {
    id: 'p1',
    record_id: 'rec-1',
    amount: 5000,
    method: 'card',
    cashbox_id: 'cb-1',
    cashbox_name: 'Основная касса',
    created_at: '2026-12-20T10:00:00',
    updated_at: '2026-12-20T10:00:00',
    ...overrides,
  };
}

function renderBody(payments: PaymentResponse[]) {
  render(<RecordDetailsBody record={BASE_RECORD} payments={payments} />);
}

// ─── Payment-row labels: cashbox_name + legacy fallback (#850) ───────────────

vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  useCertificatePayments: () => ({ data: [] }),
}));

describe('RecordDetailsBody — payment-row labels (#850 Task 9.2)', () => {
  it('a payment with a cashbox shows its real cashbox_name', () => {
    renderBody([paymentFixture()]);

    expect(screen.getByText('Основная касса')).toBeInTheDocument();
  });

  it('a custom-cashbox payment shows its name (not a method-enum label)', () => {
    renderBody([
      paymentFixture({
        id: 'p-custom',
        cashbox_id: 'cb-custom',
        cashbox_name: 'Кофейня',
        // A custom cashbox carries NO legacy_code → method is null.
        method: null,
      }),
    ]);

    expect(screen.getByText('Кофейня')).toBeInTheDocument();
    // The legacy method map must not render «Наличные»/«Карта»/«Перевод»
    // for it either way.
    expect(screen.queryByText('Карта')).toBeNull();
  });

  it('a built-in (legacy_code) payment shows the cashbox name, not the method label', () => {
    renderBody([
      paymentFixture({ method: 'cash', cashbox_name: 'Наличные' }),
    ]);

    expect(screen.getByText('Наличные')).toBeInTheDocument();
  });

  it('a legacy payment (no cashbox) shows «Касса не указана» — never the old «Без метода»', () => {
    renderBody([
      paymentFixture({ id: 'p-legacy', cashbox_id: null, cashbox_name: null, method: 'card' }),
    ]);

    expect(screen.getByText('Касса не указана')).toBeInTheDocument();
    expect(screen.queryByText('Без метода')).toBeNull();
  });

  it('mixed rows keep each payment its own label', () => {
    renderBody([
      paymentFixture({ id: 'p-a', cashbox_name: 'Эквайринг' }),
      paymentFixture({ id: 'p-legacy', cashbox_id: null, cashbox_name: null }),
    ]);

    expect(screen.getByText('Эквайринг')).toBeInTheDocument();
    expect(screen.getByText('Касса не указана')).toBeInTheDocument();
  });
});
