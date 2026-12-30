/**
 * #850 (coordinator addition to Task 9.2) — MasterRecordCard payment rows
 * carry the REAL cashbox name.
 *
 * Regression being pinned: the master record contract (getMyMasterRecord)
 * gained the `cashbox_id`/`cashbox_name` pair; the card used to map BOTH to
 * null, so a master saw «Касса не указана» on payments that HAVE a cashbox.
 * The mapping now passes the real pair through, and the read-only
 * RecordPaymentsTable cell renders it with the same legacy fallback as the
 * admin surfaces («Касса не указана» only when both fields are null).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import type { MyMasterRecordDetail, MyMasterRecordSummary } from '@memo/api-client';

// ─── Mock battery ────────────────────────────────────────────────────────────

vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  useCertificatePayments: () => ({ data: [] }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: vi.fn(),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/hooks/useActiveCashboxes', () => ({
  useActiveCashboxes: vi.fn(),
}));

vi.mock('../app/components/shared/record/blocks/RecordSummary', () => ({
  RecordSummary: () => <div data-testid="record-summary" />,
}));

vi.mock('../app/components/shared/record/blocks/RecordVisitsTable', () => ({
  RecordVisitsTable: () => <div data-testid="record-visits-table" />,
}));

import { useQuery } from '@tanstack/react-query';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';
import { MasterRecordCard } from '../app/components/shared/record/MasterRecordCard';

const mockUseQuery = vi.mocked(useQuery);
const mockUseUI = vi.mocked(useUI);
const mockUseAuth = vi.mocked(useAuth);
const mockUseActiveCashboxes = vi.mocked(useActiveCashboxes);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const SUMMARY: MyMasterRecordSummary = {
  id: 'rec-1',
  activity_id: 'act-1',
  client_name: 'Анна Петрова',
  client_phone: '+• ••• •••-45-67',
  activity_start: '2026-12-20T10:00:00',
  service_title: 'Гончарный круг',
  location_name: 'Студия',
  status: 'waiting',
  seats: 1,
  total: 1500,
  paid: 500,
  comment: null,
  visits: [
    {
      id: 'vis-1',
      visitor_id: 'vis-1',
      visitor_name: 'Гость А',
      status: 'waiting',
      price: 1500,
      custom_price: null,
      tariff_id: null,
      tariff_title: null,
    },
  ],
};

function detailFixture(
  payments: MyMasterRecordDetail['payments'],
): MyMasterRecordDetail {
  return { ...SUMMARY, payments };
}

function renderCard(detail: MyMasterRecordDetail) {
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast: vi.fn(),
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  });
  mockUseAuth.mockReturnValue({
    user: { role: 'master' },
  } as unknown as ReturnType<typeof useAuth>);
  mockUseActiveCashboxes.mockReturnValue({
    data: [{ id: 'cb-active-1', name: 'Основная касса' }],
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useActiveCashboxes>);
  mockUseQuery.mockReturnValue({
    data: detail,
    isLoading: false,
  } as unknown as ReturnType<typeof useQuery>);

  render(<MasterRecordCard record={SUMMARY} defaultExpanded />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── Payment rows carry the real cashbox pair (#850) ─────────────────────────

describe('MasterRecordCard — payment cashbox labels (#850)', () => {
  it('a payment WITH a cashbox shows its real name (regression: no forced «Касса не указана»)', () => {
    renderCard(
      detailFixture([
        {
          id: 'p-1',
          amount: 500,
          cashbox_id: 'cb-1',
          cashbox_name: 'Основная касса',
          method: 'card',
          created_at: '2026-12-20T10:00:00',
        },
      ]),
    );

    expect(screen.getByTestId('payment-p-1').textContent).toContain('Основная касса');
    expect(screen.getByTestId('payment-p-1').textContent).not.toContain('Касса не указана');
  });

  it('a custom-cashbox payment shows its own name', () => {
    renderCard(
      detailFixture([
        {
          id: 'p-custom',
          amount: 300,
          cashbox_id: 'cb-custom',
          cashbox_name: 'Кофейня',
          method: null,
          created_at: '2026-12-20T10:00:00',
        },
      ]),
    );

    expect(screen.getByTestId('payment-p-custom').textContent).toContain('Кофейня');
  });

  it('a LEGACY payment (both cashbox fields null) still shows «Касса не указана»', () => {
    renderCard(
      detailFixture([
        {
          id: 'p-legacy',
          amount: 100,
          cashbox_id: null,
          cashbox_name: null,
          method: 'cash',
          created_at: null,
        },
      ]),
    );

    expect(screen.getByTestId('payment-p-legacy').textContent).toContain('Касса не указана');
  });
});
