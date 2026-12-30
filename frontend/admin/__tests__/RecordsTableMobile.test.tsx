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
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import type { RecordsContextType } from '../contexts/RecordsContext';
import type { PaymentResponse, DependencyNode } from '@memo/api-client';
import { ApiError } from '@memo/api-client';
import { mockPayment, createMockRecordView } from './helpers/mockData';
import { createMockRecordsContext } from './helpers/mockContexts';

// ─── useIsMobile seam — controllable per-test (canon: page.test.tsx) ────────

vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  useCertificatePayments: () => ({ data: [] }),
}));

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

// Mutable delete-hook seam (canon: RecordsTable.test.tsx) — removeRecord
// defaults to the clean 204 path; the conflict test swaps in a 409 dry-run.
const mockDeleteHook = {
  removeRecord: vi.fn().mockResolvedValue(undefined),
  removeRecordResolved: vi.fn().mockResolvedValue(undefined),
};

vi.mock('@/hooks/useDeleteRecord', () => ({
  useDeleteRecord: () => mockDeleteHook,
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: vi.fn() }),
}));

// ─── ClientQuickCard seams (part 1b: the quick card opens over the mobile ───
// fullscreen details; the card owns these hooks directly, no QueryClientProvider
// in this suite — static shapes, empty history is enough for layering tests).

vi.mock('@/hooks/useClient', () => ({
  useClient: () => ({
    data: { id: 'client-1', name: 'Анна Смирнова', phone: '+79991234567' },
    isPending: false,
  }),
  useClientRecords: () => ({ data: [] }),
}));

vi.mock('@/hooks/useServices', () => ({
  useServices: () => ({ data: [] }),
}));

vi.mock('@/hooks/useLocations', () => ({
  useLocations: () => ({ data: [] }),
}));

vi.mock('@/hooks/useActivities', () => ({
  useActivitiesForRecords: () => ({ data: [] }),
}));

vi.mock('@/hooks/usePayments', () => ({
  usePaymentTotals: () => ({ data: {} }),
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

  it('card tap opens the fullscreen details Modal — the 360px panel stays desktop-only', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    // Part 1b: the same selection state opens the fullscreen details modal.
    expect(screen.getByTestId('record-details-modal')).toBeInTheDocument();
    // The desktop sidebar panel (h3 «Детали записи» in a w-[360px] wrapper)
    // is NOT rendered below md — the Modal's h2 title serves the stage.
    expect(screen.queryByRole('heading', { level: 3, name: 'Детали записи' })).not.toBeInTheDocument();
  });
});

describe('RecordsTable below md — fullscreen record details (#808 part 1b)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRecordPayments = [mockPayment];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
  });

  it('details modal is the opted-in fullscreen Modal primitive with the SAME details body', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));

    const overlay = screen.getByTestId('record-details-modal');
    // Fullscreen stage on the shared Modal primitive (opt-in below md).
    const shell = within(overlay).getByTestId('record-details-modal-container');
    expect(shell.className).toMatch(/(?:^|\s)max-md:h-\[100dvh\]/);
    expect(shell.className).toMatch(/(?:^|\s)max-md:max-w-none/);
    // The SAME details body the desktop panel renders (no duplicated markup):
    expect(within(overlay).getByText('Детали записи')).toBeInTheDocument();
    expect(within(overlay).getByText('Посетители и цены')).toBeInTheDocument();
    expect(within(overlay).getByText('Оплата')).toBeInTheDocument();
    // #850: the shared mockPayment fixture is a legacy payment (no
    // cashbox) — the SAME details body reads cashbox_name with the
    // «Касса не указана» fallback (the old method label is gone).
    expect(within(overlay).getByText('Касса не указана')).toBeInTheDocument();
  });

  it('modal close clears the selection — tapping the same card reopens', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    expect(screen.getByTestId('record-details-modal')).toBeInTheDocument();

    fireEvent.click(
      within(screen.getByTestId('record-details-modal')).getByTestId('modal-close-btn'),
    );
    expect(screen.queryByTestId('record-details-modal')).not.toBeInTheDocument();

    // Selection was cleared (toggle state reset): the same card reopens.
    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    expect(screen.getByTestId('record-details-modal')).toBeInTheDocument();
  });

  it('backdrop click closes the fullscreen details', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    fireEvent.click(screen.getByTestId('record-details-modal'));
    expect(screen.queryByTestId('record-details-modal')).not.toBeInTheDocument();
  });

  it('ClientQuickCard opens ABOVE the details; its close returns to the details (selection kept)', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    fireEvent.click(within(screen.getByTestId('record-details-modal')).getByText('Анна Смирнова'));

    const quick = screen.getByTestId('client-quick-card');
    const details = screen.getByTestId('record-details-modal');
    // Modal over modal: the quick card overlay paints above the details
    // (same z tier, later sibling — both reuse the existing --z-popover var).
    expect(details.compareDocumentPosition(quick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(quick).getByTestId('modal-close-btn'));
    expect(screen.queryByTestId('client-quick-card')).not.toBeInTheDocument();
    // The record is still selected — the details stage is still open.
    expect(screen.getByTestId('record-details-modal')).toBeInTheDocument();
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

  it('desktop row click opens the side panel — NO fullscreen details modal at/above md', () => {
    atBreakpoint(false, true);
    renderTable();

    fireEvent.click(screen.getByText('Анна Смирнова').closest('tr')!);
    expect(screen.getByRole('heading', { level: 3, name: 'Детали записи' })).toBeInTheDocument();
    expect(screen.queryByTestId('record-details-modal')).not.toBeInTheDocument();
  });
});

// ─── Delete entry in the mobile fullscreen details (#808 architect addition) ─
// The desktop ⋯ menu's delete item (recordsActions) sets NO hidden(row)
// predicate — it renders for every row unconditionally (RowAction.hidden is
// the only visibility mechanism DataTable applies; recordsActions never uses
// it). The mobile entry therefore mirrors that same predicate: unconditional.
// Nothing to extract — an always-visible predicate has no shared logic; the
// equivalence is pinned by the wording + unconditional-presence assertions.

// Records delete dry-run dependency tree (mirrors backend FK_MATRIX Record
// root — Addendum 13; same fixture as RecordsTable.test.tsx).
const DEPS_RECORD: DependencyNode[] = [
  { entity: 'visits', auto: false, relation: 'Посетитель', count: 1, allowed_actions: ['cascade'], message: null },
  { entity: 'payments', auto: false, relation: 'Оплата', count: 1, allowed_actions: ['cascade'], message: null },
  { entity: 'record_tags', auto: true, relation: 'Тег', count: 1, allowed_actions: ['cascade'], message: null },
];

/** Delete hook whose dry-run rejects with a 409 carrying the records tree. */
function setupDeleteConflict() {
  mockDeleteHook.removeRecord = vi
    .fn()
    .mockRejectedValue(new ApiError(409, 'has_dependencies', 'has_dependencies', DEPS_RECORD));
}

describe('RecordsTable below md — delete entry in the fullscreen details (#808)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockRecordPayments = [mockPayment];
    mockDeleteHook.removeRecord = vi.fn().mockResolvedValue(undefined);
    mockDeleteHook.removeRecordResolved = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useIsMobile).mockReturnValue({ isMobile: false, isReady: false });
  });

  it('mobile details carry a ≥44px «Удалить» entry with the desktop menu wording', () => {
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    const btn = within(screen.getByTestId('record-details-modal')).getByTestId('record-details-delete-btn');
    // Touch target (jsdom has no layout — class-level pin).
    expect(btn.className).toMatch(/min-h-\[44px\]/);
    // Same label wording as the desktop ⋯ menu's delete item.
    expect(btn.textContent).toBe('Удалить');
  });

  it('delete entry is NOT in the desktop panel (desktop byte-identical)', () => {
    atBreakpoint(false, true);
    renderTable();

    fireEvent.click(screen.getByText('Анна Смирнова').closest('tr')!);
    expect(screen.queryByTestId('record-details-delete-btn')).not.toBeInTheDocument();
  });

  it('click runs the SAME delete flow — 409 dry-run opens the centered DeleteDialog', async () => {
    setupDeleteConflict();
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    fireEvent.click(
      within(screen.getByTestId('record-details-modal')).getByTestId('record-details-delete-btn'),
    );

    await waitFor(() => expect(screen.getByTestId('delete-dialog')).toBeInTheDocument());
    // The dialog is labelled from the same record (formatRecordLabel of
    // activity_start 2026-06-15T10:00Z → «15 июня · 10:00»).
    const title = screen.getByTestId('delete-dialog-title').textContent ?? '';
    expect(title).toContain('записи 15 июня · 10:00');
  });

  it('cancel closes the dialog and returns to the details (selection kept)', async () => {
    setupDeleteConflict();
    atBreakpoint(true, true);
    renderTable();

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    fireEvent.click(
      within(screen.getByTestId('record-details-modal')).getByTestId('record-details-delete-btn'),
    );
    await waitFor(() =>
      expect(screen.getByTestId('delete-dialog-cancel-btn')).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId('delete-dialog-cancel-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument(),
    );
    // The record is still selected — the fullscreen details stay open.
    expect(screen.getByTestId('record-details-modal')).toBeInTheDocument();
  });
});
