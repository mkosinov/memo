import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    archiveCashbox: vi.fn(),
    restoreCashbox: vi.fn(),
  };
});

import { useArchiveCashbox, useRestoreCashbox } from '../hooks/useCashboxesMutations';
import { archiveCashbox, restoreCashbox } from '@memo/api-client';

const mockArchiveCashbox = vi.mocked(archiveCashbox);
const mockRestoreCashbox = vi.mocked(restoreCashbox);

function createQueryClientWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  };
}

// GH #850 Task 7 — archive/restore invalidation rides the ['cashboxes']
// PREFIX directly (specialties precedent: not in INVALIDATION_MAP), so one
// call covers the paged directory AND the Task 8 history keys nested under
// it (qk.cashboxOperations). The spy assertions pin the prefix shape.
describe('useCashboxesMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('useArchiveCashbox calls archiveCashbox and invalidates the cashboxes prefix on success', async () => {
    const { queryClient, wrapper } = createQueryClientWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    mockArchiveCashbox.mockResolvedValue({
      id: 'cb-1',
      name: 'Наличные',
      commission_kind: 'percent',
      commission_basis_points: 0,
      commission_fixed_kopecks: null,
      is_active: false,
      balance_kopecks: 0,
      operations_count: 0,
      created_at: '',
      updated_at: '',
    });

    const { result } = renderHook(() => useArchiveCashbox(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync('cb-1');
    });

    expect(mockArchiveCashbox).toHaveBeenCalledWith('cb-1');
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalled());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['cashboxes'] });
  });

  it('useRestoreCashbox calls restoreCashbox and invalidates the cashboxes prefix on success', async () => {
    const { queryClient, wrapper } = createQueryClientWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    mockRestoreCashbox.mockResolvedValue({
      id: 'cb-2',
      name: 'Карта',
      commission_kind: 'fixed',
      commission_basis_points: 0,
      commission_fixed_kopecks: 3000,
      is_active: true,
      balance_kopecks: 12000,
      operations_count: 4,
      created_at: '',
      updated_at: '',
    });

    const { result } = renderHook(() => useRestoreCashbox(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync('cb-2');
    });

    expect(mockRestoreCashbox).toHaveBeenCalledWith('cb-2');
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalled());
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['cashboxes'] });
  });
});
