/**
 * Tests for the RecordsTable mobile/desktop branching (#808 Task 6, spec
 * docs/specs/2026-12-15-mobile-admin-pwa-design.md §«Записи (/records)» +
 * §«Точка перелома и механизм переключения»).
 *
 * Below Tailwind md the table is replaced by the RecordCard list (the two
 * markups never coexist in the DOM — JS condition on the shared useIsMobile
 * hook, desktop-first SSR default: mobile content mounts only when
 * `isMobile && isReady`, the same gating pattern as the schedule page).
 * The mobile empty list is the unified «Нет записей». The desktop table
 * markup is pinned here explicitly (no cards at/above md) and by the
 * untouched RecordsTable.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { RecordsContextType } from '../contexts/RecordsContext';
import type { PaymentResponse } from '@memo/api-client';
import { mockPayment, createMockRecordView } from './helpers/mockData';
import { createMockRecordsContext } from './helpers/mockContexts';

// ─── useIsMobile seam — controllable per-test (canon: page.test.tsx) ────────

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => ({ isMobile: false, isReady: false })),
}));

// ─── RecordsContext seam — mutable per-test (canon: RecordsTable.test.tsx) ──

const mockRecord = createMockRecordView();

let mockContextValue: RecordsContextType;

vi.mock('@/contexts/RecordsContext', () => ({
  useRecords: () => mockContextValue,
}));

// ─── The remaining RecordsTable seams (payments / delete / toasts) ──────────

let mockRecordPayments: PaymentResponse[] = [mockPayment];

vi.mock('@/hooks/useRecordData', () => ({
  useRecordData: () => ({
    recordData: null,
    record: null,
    visitors: [],
    activity: undefined,
    services: [],
    masters: [],
    locations: [],
    payments: mockRecordPayments,
    visitorsMap: new Map(),
    tariffs: [],
    isLoading: false,
    status: 'waiting' as const,
  }),
}));

vi.mock('@/hooks/useDeleteRecord', () => ({
  useDeleteRecord: () => ({
    removeRecord: vi.fn().mockResolvedValue(undefined),
    removeRecordResolved: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn() }),
}));

import { RecordsTable } from '../app/(main)/records/components/RecordsTable';
import { useIsMobile } from '@/hooks/useIsMobile';

function renderTable(overrides: Partial<RecordsContextType> = {}) {
  mockContextValue = createMockRecordsContext({ records: [mockRecord], ...overrides });
  return render(<RecordsTable />);
}

/** Point the useIsMobile seam at a specific breakpoint state. */
function atBreakpoint(isMobile: boolean, isReady: boolean) {
  vi.mocked(useIsMobile).mockReturnValue({ isMobile, isReady });
}

describe('RecordsTable below md — cards list (#808 spec «Записи (/records)»)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRecordPayments = [mockPayment];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
  });

  it('renders one RecordCard per record and NO table element', () => {
    atBreakpoint(true, true);
    const second = createMockRecordView({ id: 'rec-2', client_name: 'Пётр Петров' });
    renderTable({ records: [mockRecord, second] });

    expect(screen.getByTestId('record-card-rec-1')).toBeInTheDocument();
    expect(screen.getByTestId('record-card-rec-2')).toBeInTheDocument();
    expect(document.querySelector('table')).toBeNull();
    // The card carries the same row vocabulary as the desktop cells.
    expect(screen.getByText('Анна Смирнова')).toBeInTheDocument();
    expect(screen.getByText('Пётр Петров')).toBeInTheDocument();
  });

  it('empty list renders the unified «Нет записей» empty state', () => {
    atBreakpoint(true, true);
    renderTable({ records: [] });

    expect(screen.getByText('Нет записей')).toBeInTheDocument();
    expect(screen.queryByTestId(/^record-card-/)).not.toBeInTheDocument();
    expect(document.querySelector('table')).toBeNull();
  });

  it('card tap toggles the selection WITHOUT rendering the 360px detail panel below md', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    // Spec: below md the sidebar panel next to the list is not rendered —
    // part 1b opens the fullscreen details from the same selection state.
    expect(screen.queryByText('Детали записи')).not.toBeInTheDocument();
  });
});

describe('RecordsTable at/above md — desktop unchanged (#808 «Точка перелома»)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRecordPayments = [mockPayment];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
  });

  it('SSR/first-frame default (!isReady): the table renders, NO cards', () => {
    atBreakpoint(false, false);
    renderTable();

    expect(document.querySelector('table')).not.toBeNull();
    expect(screen.getByText('Анна Смирнова')).toBeInTheDocument();
    expect(screen.queryByTestId(/^record-card-/)).not.toBeInTheDocument();
    expect(screen.getByText(/Дата \/ Время/)).toBeInTheDocument();
  });

  it('desktop ready (isMobile: false, isReady: true): the table renders, NO cards', () => {
    atBreakpoint(false, true);
    renderTable();

    expect(document.querySelector('table')).not.toBeNull();
    expect(screen.queryByTestId(/^record-card-/)).not.toBeInTheDocument();
    expect(screen.getByText(/Клиент/)).toBeInTheDocument();
  });

  it('isMobile but !isReady (SSR first frame on a phone): desktop table renders', () => {
    atBreakpoint(true, false);
    renderTable();

    expect(document.querySelector('table')).not.toBeNull();
    expect(screen.queryByTestId(/^record-card-/)).not.toBeInTheDocument();
    expect(screen.queryByText('Нет записей')).not.toBeInTheDocument();
  });
});
