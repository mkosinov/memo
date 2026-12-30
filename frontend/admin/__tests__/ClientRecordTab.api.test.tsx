import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { createMockGridSettings } from './helpers/mockContexts';
import fs from 'fs';
import path from 'path';

// ─── Mock UIContext ────────────────────────────────────────────────────────

// #850: RecordPaymentsTable reads the session role for the US-7 empty-list
// branch — tests run as admin (the clients surfaces are admin-only).
vi.mock('@/app/components/shared/record/blocks/CertificatePayments', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/components/shared/record/blocks/CertificatePayments')>(),
  CertificatePayments: () => null,
  useCertificatePayments: () => ({ data: [] }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'admin' } }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast: vi.fn(),
    hideToast: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  }),
}));

// ─── Mock api-client ───────────────────────────────────────────────────────

// #480 §3.4: components import enum schemas at module level — spread the
// actual module, the fn mocks below stay as overrides.
vi.mock('@memo/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memo/api-client')>()),
  getRecord: vi.fn(),
  updateRecord: vi.fn(),
  patchRecord: vi.fn(),
  dryRunDeleteRecord: vi.fn(),
  resolveDeleteRecord: vi.fn(),
  createPayment: vi.fn(),
  patchPayment: vi.fn(),
  deletePayment: vi.fn(),
  getClientVisitors: vi.fn(),
  getActivity: vi.fn(),
  getServices: vi.fn(),
  getMasters: vi.fn(),
  getLocations: vi.fn(),
  getPayments: vi.fn(),
  updateVisitStatus: vi.fn(),
  patchActivity: vi.fn(),
  createVisitor: vi.fn(),
  deleteVisitor: vi.fn(),
  createVisit: vi.fn(),
  patchVisit: vi.fn(),
  deleteVisit: vi.fn(),
  patchVisitor: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    dependencies?: Array<{
      entity: string;
      relation: string;
      count: number;
      allowed_actions: string[];
      items?: { id: string; label: string }[];
    }>;
    constructor(
      status: number,
      message: string,
      code?: string,
      dependencies?: Array<{
        entity: string;
        relation: string;
        count: number;
        allowed_actions: string[];
        items?: { id: string; label: string }[];
      }>,
    ) {
      super(message);
      this.status = status;
      this.code = code;
      this.dependencies = dependencies;
    }
  },
}));

// ─── Mock schedule grid settings (GH #141) ────────────────────────────────
// ClientRecordTab reads gridFrequency from the grid-settings context only.

vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(() => createMockGridSettings()),
}));

vi.mock('@/contexts/PendingActionsContext', () => ({
  usePendingActions: () => ({ enqueuePendingAction: mockEnqueuePendingAction }),
}));

// ─── PendingActions mock (captures enqueuePendingAction calls) ─────────────

const mockEnqueuePendingAction = vi.fn();

// ─── Mock react-query ──────────────────────────────────────────────────────

const mockInvalidateQueries = vi.fn();
const mockSetQueryData = vi.fn();
const mockSetQueriesData = vi.fn();
const mockFetchQuery = vi.fn();
const mockGetQueryData = vi.fn(() => undefined);
const mockGetQueriesData = vi.fn(() => [] as Array<[readonly unknown[], unknown]>);
const mockQueryClient = {
  invalidateQueries: mockInvalidateQueries,
  setQueryData: mockSetQueryData,
  setQueriesData: mockSetQueriesData,
  fetchQuery: mockFetchQuery,
  getQueryData: mockGetQueryData,
  getQueriesData: mockGetQueriesData,
};

vi.mock('@tanstack/react-query', () => ({
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => mockQueryClient),
  // Executing mock: the tab's remaining mutations (useRecordMutations —
  // visits/payments/record-level saves) run mutationFn + onSuccess when
  // invoked; the record delete flow does NOT use useMutation anymore
  // (#285 — useDeleteRecord calls dryRunDeleteRecord/resolveDeleteRecord
  // directly via PendingActions).
  useMutation: vi.fn(
    (opts: {
      mutationFn?: (vars: unknown) => Promise<unknown>;
      onSuccess?: (data: unknown, variables: unknown) => void;
    }) => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(async (input: unknown) => {
        const result = opts.mutationFn ? await opts.mutationFn(input) : undefined;
        opts.onSuccess?.(result, input);
        return result;
      }),
      isPending: false,
      isSuccess: false,
      isError: false,
      status: 'idle',
    }),
  ),
}));

import { useQuery } from '@tanstack/react-query';
import {
  patchRecord,
  patchActivity,
  dryRunDeleteRecord,
  resolveDeleteRecord,
  createPayment,
  deletePayment,
  createVisitor,
  deleteVisitor,
  createVisit,
  deleteVisit as apiDeleteVisit,
  patchVisitor,
} from '@memo/api-client';

// ─── Shared mock data ──────────────────────────────────────────────────────

import {
  mockRecord,
  mockVisitors,
  mockActivityResponse,
  mockServiceResponse,
  mockMasters,
  mockLocations,
  mockPayments,
  buildDefaultQueryImpl,
} from './helpers/clientRecordTabSetup';

const mockUseQuery = vi.mocked(useQuery);

// ─── Component under test ──────────────────────────────────────────────────

import { ClientRecordTab } from '../app/(main)/clients/components/ClientRecordTab';

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('ClientRecordTab — API interactions', () => {


  beforeEach(() => {
    vi.clearAllMocks();
    buildDefaultQueryImpl(mockUseQuery);
    mockEnqueuePendingAction.mockReset();
    vi.mocked(patchRecord).mockResolvedValue(mockRecord);
    vi.mocked(patchActivity).mockResolvedValue(mockActivityResponse);
    vi.mocked(dryRunDeleteRecord).mockResolvedValue(undefined);
    vi.mocked(resolveDeleteRecord).mockResolvedValue(undefined);
    vi.mocked(createPayment).mockResolvedValue({
      id: 'p1', record_id: 'r1', amount: 1000, method: 'card',
      created_at: '', updated_at: '', cashbox_id: null, cashbox_name: null,
    });
    vi.mocked(deletePayment).mockResolvedValue(undefined);
    vi.mocked(createVisitor).mockResolvedValue({
      id: 'vis_new', client_id: 'c1', name: 'Новый Гость', age: 10,
      created_at: '', updated_at: '',
    });
    vi.mocked(deleteVisitor).mockResolvedValue(undefined);
    vi.mocked(createVisit).mockResolvedValue({
      id: 'v_new', record_id: 'r1', visitor_id: 'vis_new', tariff_id: 't1',
      price: 3500, custom_price: null, status: 'waiting',
      created_at: '', updated_at: '',
    });
    vi.mocked(apiDeleteVisit).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Delete record — GH #285 deferred flow (dry-run via the shared hook) ─

  it('click fires the dry-run DELETE via the hook (no window.confirm any more)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByText('Удалить запись'));

    await waitFor(() => {
      expect(dryRunDeleteRecord).toHaveBeenCalledWith('r1');
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('clean delete enqueues the deferred action; invalidations live in the commit', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByText('Удалить запись'));

    // D2: a clean 204 → the hook enqueued the deferred delete (5s undo window);
    // nothing is invalidated before the commit runs.
    await waitFor(() => {
      expect(mockEnqueuePendingAction).toHaveBeenCalledTimes(1);
    });
    const action = mockEnqueuePendingAction.mock.calls[0][0] as {
      id: string;
      kind: string;
      message: string;
      commit: () => Promise<void>;
    };
    expect(action.id).toBe('delete-record-r1');
    expect(action.kind).toBe('delete');
    expect(action.message).toBe('Удалено. Отменить');
    expect(mockInvalidateQueries).not.toHaveBeenCalled();

    // The commit carries the real DELETE with the expected-state body and the
    // non-fatal invalidation union — the provider owns the timer.
    await act(async () => {
      await action.commit();
    });
    expect(resolveDeleteRecord).toHaveBeenCalledWith('r1', { expected: {} });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['records'] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['record', 'r1'] });
  });

  it('409 dry-run opens DeleteDialog listing deps; confirm enqueues the cascade (expected ids from items)', async () => {
    const deps = [
      {
        entity: 'visits', auto: false,
        relation: 'Посещение',
        count: 2,
        allowed_actions: ['cascade'],
        message: null,
        items: [
          { id: 'visit-1', label: 'Гончарное дело, 10:00' },
          { id: 'visit-2', label: 'Лепка, 11:00' },
        ],
      },
      {
        entity: 'payments', auto: false,
        relation: 'Платёж',
        count: 1,
        allowed_actions: ['cascade'],
        message: null,
        items: [{ id: 'payment-1', label: '3500, card' }],
      },
      { entity: 'record_tags', auto: true, relation: 'Тег', count: 3, allowed_actions: ['cascade'], message: null },
    ];
    const { ApiError } = await import('@memo/api-client');
    vi.mocked(dryRunDeleteRecord).mockRejectedValue(new ApiError(409, 'has_dependencies', undefined, deps));

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByText('Удалить запись'));

    // Dialog opens with the dep list (visits/payments cascade, tags auto)
    await waitFor(() => {
      expect(screen.getByTestId('delete-dialog')).toBeInTheDocument();
    });
    expect(screen.getByTestId('dep-visits')).toBeInTheDocument();
    expect(screen.getByTestId('dep-payments')).toBeInTheDocument();

    // The confirm checkbox unlocks "Удалить" (visits+payments resolve cascade)
    fireEvent.click(screen.getByTestId('delete-dialog-confirm-checkbox'));
    fireEvent.click(screen.getByTestId('delete-dialog-confirm-btn'));

    // D3: enqueue is synchronous — dialog closes, tab stays open (modal stays open)
    await waitFor(() => {
      expect(mockEnqueuePendingAction).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'delete-record-r1', kind: 'delete' }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();

    // The commit carries the resolutions + the expected id-sets snapshotted
    // from the tree's items (auto record_tags — no items — is skipped).
    const action = mockEnqueuePendingAction.mock.calls.at(-1)![0] as {
      commit: () => Promise<void>;
    };
    await act(async () => {
      await action.commit();
    });
    expect(resolveDeleteRecord).toHaveBeenCalledWith('r1', {
      resolutions: { visits: 'cascade', payments: 'cascade' },
      expected: {
        visits: ['visit-1', 'visit-2'],
        payments: ['payment-1'],
      },
    });
  });

  it('dialog cancel closes without enqueuing or resolving', async () => {
    const deps = [
      {
        entity: 'visits', auto: false,
        relation: 'Посещение',
        count: 1,
        allowed_actions: ['cascade'],
        message: null,
        items: [{ id: 'visit-1', label: 'Гончарное дело, 10:00' }],
      },
    ];
    const { ApiError } = await import('@memo/api-client');
    vi.mocked(dryRunDeleteRecord).mockRejectedValue(new ApiError(409, 'has_dependencies', undefined, deps));

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByText('Удалить запись'));

    await waitFor(() => {
      expect(screen.getByTestId('delete-dialog')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('delete-dialog-cancel-btn'));

    expect(resolveDeleteRecord).not.toHaveBeenCalled();
    expect(mockEnqueuePendingAction).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  // ─── Save (patchRecord) calls ─────────────────────────────────────────

  it('calls patchRecord on save with comment', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    fireEvent.change(textarea, { target: { value: 'Новый комментарий' } });
    fireEvent.click(screen.getByTestId('btn-save-record'));

    await waitFor(() => {
      expect(patchRecord).toHaveBeenCalledWith('r1', expect.objectContaining({
        comment: 'Новый комментарий',
      }));
    });
  });

  it('patchActivity is called when date is changed', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const dateInput = screen.getByLabelText('Дата');
    fireEvent.change(dateInput, { target: { value: '2026-06-01' } });
    fireEvent.click(screen.getByTestId('btn-save-record'));

    await waitFor(() => {
      expect(patchActivity).toHaveBeenCalledWith('ev_1', expect.objectContaining({
        start: '2026-06-01T14:00:00',
      }));
    });
  });

  it('invalidates queries after save', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    fireEvent.change(textarea, { target: { value: 'test' } });
    fireEvent.click(screen.getByTestId('btn-save-record'));

    await waitFor(() => {
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['record', 'r1'] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['records'] });
    });
  });

  // ─── Add visitor via AddVisitorForm atom ───────────────────────────

  it('creates visitor and adds to record via AddVisitorForm', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));

    fireEvent.change(screen.getByTestId('add-visitor-name'), { target: { value: 'Новый Гость' } });
    fireEvent.change(screen.getByTestId('add-visitor-age'), { target: { value: '10' } });
    // The add visitor form auto-submits on blur (no explicit submit button)
    fireEvent.blur(screen.getByTestId('add-visitor-name'));

    await waitFor(() => {
      expect(createVisitor).toHaveBeenCalledWith({
        client_id: 'c1',
        name: 'Новый Гость',
        age: 10,
      });
    });
  });

  // ─── T8 RED: fine-grained visit CRUD (no coarse saveRecord({visits})) ──

  it('add visitor uses fine-grained addVisit (createVisit called, not coarse patchRecord with visits)', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.change(nameInput, { target: { value: 'Новый Гость' } });
    // The add visitor form auto-submits on blur (no explicit submit button)
    fireEvent.blur(nameInput);

    // Fine-grained path: addVisit in useRecordMutations calls createVisitor + createVisit.
    // The coarse path (handleAddVisitor using saveRecord({visits: [...]}) is gone.
    await waitFor(() => {
      expect(createVisit).toHaveBeenCalled();
    });
  });

  it('delete visit uses deleteVisitDeferred (enqueuePendingAction), not direct deleteVisit API', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // Click × button on the saved visit row
    fireEvent.click(screen.getByTestId('visit-row-v1-delete'));

    // deleteVisitDeferred delegates to PendingActions — must call enqueuePendingAction
    // and must NOT immediately call deleteVisit API (the provider owns the timer).
    await waitFor(() => {
      expect(mockEnqueuePendingAction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'delete',
          message: expect.stringContaining('Отменить'),
        }),
      );
    });
    expect(apiDeleteVisit).not.toHaveBeenCalled();

    // #324 family contract: the COMMIT carries the mandatory {expected} body —
    // visits are leaves → the clean snapshot {expected: {}} (bare DELETE → 422
    // expected_state_required server-side).
    const action = mockEnqueuePendingAction.mock.calls[0][0] as {
      commit: () => Promise<void>;
    };
    await act(async () => {
      await action.commit();
    });
    expect(apiDeleteVisit).toHaveBeenCalledTimes(1);
    expect(apiDeleteVisit).toHaveBeenCalledWith('v1', { expected: {} });
  });

  it('anonymous stepper «+» creates the visit with the resolver default tariff (first adult, GH #284)', async () => {
    // Kid-first tariff list proves the classifier (not array position) picks
    // the default: empty age → adult side → t1 (Взрослый, 3500).
    buildDefaultQueryImpl(mockUseQuery, {
      services: {
        data: [{
          ...mockServiceResponse,
          tariffs: [
            { id: 't2', service_id: 's1', title: 'Детский', price: 2500, description: null, audience: 'kid' },
            { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult' },
          ],
        }],
        isLoading: false,
        error: null,
      },
    });
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    fireEvent.click(screen.getByTestId('anonym-visits-inc'));

    await waitFor(() => {
      expect(createVisit).toHaveBeenCalledWith(
        expect.objectContaining({ visitor_id: null, tariff_id: 't1', price: 3500 }),
      );
    });
  });

  it('anonymous-visit "−" uses deleteVisitDeferred (enqueuePendingAction), not direct deleteVisit API (#243 S2)', async () => {
    // Record with an anonymous visit (visitor_id = null, #257 unified model)
    buildDefaultQueryImpl(mockUseQuery, {
      record: {
        data: {
          ...mockRecord,
          visits: [
            ...mockRecord.visits,
            {
              id: 'v-anon', record_id: 'r1', visitor_id: null,
              price: 3500, custom_price: null, status: 'waiting',
              created_at: '', updated_at: '',
            },
          ],
        },
        isLoading: false,
        error: null,
      },
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // Stepper "−" in RecordHeader deletes the last anonymous visit
    fireEvent.click(screen.getByTestId('anonym-visits-dec'));

    // Deferred contract: enqueuePendingAction with a delete-visit-<id> action;
    // no direct deleteVisit API call — the pending-actions pipeline owns
    // error handling (rollback + its own error toast).
    await waitFor(() => {
      expect(mockEnqueuePendingAction).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'delete-visit-v-anon',
          kind: 'delete',
          message: 'Удалено. Отменить',
          delayMs: 5000,
        }),
      );
    });
    expect(apiDeleteVisit).not.toHaveBeenCalled();
  });

  it('delete payment uses deletePaymentDeferred (enqueuePendingAction), not direct deletePayment API', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    // Click × button on a saved payment row (testIdPrefix 'payment')
    fireEvent.click(screen.getByTestId('payment-p1-delete'));

    // deletePaymentDeferred delegates to PendingActions — must call enqueuePendingAction
    // and must NOT immediately call deletePayment API (the provider owns the timer).
    await waitFor(() => {
      expect(mockEnqueuePendingAction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'delete',
          message: expect.stringContaining('Отменить'),
        }),
      );
    });
    expect(deletePayment).not.toHaveBeenCalled();

    // #324 family contract: the COMMIT carries the mandatory {expected} body —
    // payments are leaves → the clean snapshot {expected: {}} (bare DELETE →
    // 422 expected_state_required server-side).
    const action = mockEnqueuePendingAction.mock.calls[0][0] as {
      commit: () => Promise<void>;
    };
    await act(async () => {
      await action.commit();
    });
    expect(deletePayment).toHaveBeenCalledTimes(1);
    expect(deletePayment).toHaveBeenCalledWith('p1', { expected: {} });
  });

  it('record-level Save calls patchRecord with custom_price+comment (no visits field)', async () => {
    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const textarea = screen.getByPlaceholderText('Добавить комментарий...');
    fireEvent.change(textarea, { target: { value: 'Test comment' } });
    fireEvent.click(screen.getByTestId('btn-save-record'));

    // After T8: record-level Save does NOT include visits — visits are managed
    // by the fine-grained addVisit/patchVisit/deleteVisitDeferred mutations.
    await waitFor(() => {
      const lastCall = vi.mocked(patchRecord).mock.calls.at(-1);
      expect(lastCall).toBeDefined();
      expect(lastCall![0]).toBe('r1');
      // No visits field in the patchRecord body
      expect(lastCall![1]).not.toHaveProperty('visits');
    });
  });

  it('visitor name change calls patchVisitor (PATCH) directly (no optimistic override layer)', async () => {
    vi.mocked(patchVisitor).mockResolvedValue({
      id: 'vis1', client_id: 'c1', name: 'Новое Имя', age: 30,
      created_at: '', updated_at: '',
    });

    render(<ClientRecordTab recordId="r1" clientId="c1" />);
    const visitRow = screen.getByTestId('visit-row-v1');
    const nameInput = visitRow.querySelector('input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Новое Имя' } });
    fireEvent.blur(nameInput);

    // Direct path: handleVisitorChange calls patchVisitor immediately,
    // not via the optimistic override layer.
    await waitFor(() => {
      expect(patchVisitor).toHaveBeenCalledWith(
        'vis1',
        expect.objectContaining({ name: 'Новое Имя' }),
      );
    });
  });

  it('ClientRecordTab.tsx does not import useOptimisticVisitMutation', () => {
    const filePath = path.resolve(
      __dirname,
      '../app/(main)/clients/components/ClientRecordTab.tsx',
    );
    const src = fs.readFileSync(filePath, 'utf-8');
    expect(src).not.toMatch(/useOptimisticVisitMutation/);
  });
});
