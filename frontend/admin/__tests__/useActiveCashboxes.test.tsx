/**
 * Tests for useActiveCashboxes (GH #850 Task 9) — the record payment form's
 * cashbox select source.
 *
 * Verified contract:
 *   - queryFn = getActiveCashboxes (GET /cashboxes/active — active id+name
 *     rows; the ACTIVE filter is the server's, the hook just carries it);
 *   - the key nests under the ['cashboxes'] family prefix so the directory's
 *     archive/restore invalidations refresh the payment select;
 *   - an EMPTY array is a real resolved state (all cashboxes archived — the
 *     US-7 blocked-form branch), not an error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@memo/api-client', () => ({
  getActiveCashboxes: vi.fn(),
}));

import { getActiveCashboxes } from '@memo/api-client';
import { useActiveCashboxes } from '../hooks/useActiveCashboxes';

const mockGetActive = vi.mocked(getActiveCashboxes);

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { wrapper, queryClient };
}

beforeEach(() => {
  mockGetActive.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe('useActiveCashboxes (#850 Task 9)', () => {
  it('fetches via getActiveCashboxes and returns the active id+name rows', async () => {
    const active = [
      { id: 'cb-1', name: 'Основная касса' },
      { id: 'cb-2', name: 'Эквайринг' },
    ];
    mockGetActive.mockResolvedValue(active);
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useActiveCashboxes(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockGetActive).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual(active);
  });

  it('keys under the [cashboxes] family prefix (directory invalidations reach the payment select)', async () => {
    mockGetActive.mockResolvedValue([]);
    const { wrapper, queryClient } = createWrapper();

    renderHook(() => useActiveCashboxes(), { wrapper });
    await waitFor(() => expect(mockGetActive).toHaveBeenCalled());

    // The prefix invalidation must match the hook's key — the archive flow
    // relies on it to drop an archived cashbox from the select.
    expect(queryClient.getQueryCache().getAll().map((q) => q.queryKey)).toEqual([['cashboxes', 'active']]);
  });

  it('an empty array resolves as a REAL state (all cashboxes archived), not an error', async () => {
    mockGetActive.mockResolvedValue([]);
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useActiveCashboxes(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
    expect(result.current.isError).toBe(false);
  });
});
