import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Mock } from 'vitest';
import { useGallery } from '../useGallery';
import type { PhotoPublicResponse } from '@memo/api-client';

// ─── Mock @memo/api-client ─────────────────────────────────────────────────
vi.mock('@memo/api-client', () => ({
  getPublicPhotos: vi.fn(),
}));

import { getPublicPhotos } from '@memo/api-client';

const mockedGetPublicPhotos = getPublicPhotos as Mock;

const contractPhotos: PhotoPublicResponse[] = [
  { id: 'p1', filename: '/images/gallery/p1.jpg', tags: ['масло', 'акварель'] },
  { id: 'p2', filename: 'images/gallery/p2.jpg', tags: [] },
  { id: 'p3', filename: 'https://cdn.example.com/p3.jpg', tags: ['масло'] },
];

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Client-owning wrapper (GH #694 refresh cases): the test gets the client so
 * it can call invalidateQueries() and read getQueryState(['photos', 'public']).
 * retry: false by default — error tests must not wait on retries;
 * retryDelay: 5000 (the retry: 1 case) keeps the retry outside the assertions. */
function createClientWrapper(retry: false | number = false) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry, retryDelay: 5000 },
    },
  });
  return {
    queryClient,
    Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    },
  };
}

/** Fresh QueryClient with retry: false — error tests must not wait on retries. */
function createWrapper() {
  return createClientWrapper().Wrapper;
}

// GH #493: the gallery rides the public route getPublicPhotos({ per_page: 12 })
// on the ['photos', 'public'] react-query cache (ADR-015).
describe('useGallery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetPublicPhotos.mockResolvedValue({
      items: contractPhotos,
      total: contractPhotos.length,
      page: 1,
      per_page: 12,
    });
  });

  it('fetches public photos and maps the paged envelope to view models', async () => {
    const { result } = renderHook(() => useGallery(), {
      wrapper: createWrapper(),
    });

    expect(result.current.isLoaded).toBe(false);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(mockedGetPublicPhotos).toHaveBeenCalledTimes(1);
    expect(mockedGetPublicPhotos).toHaveBeenCalledWith({ per_page: 12 });
    expect(result.current.photos).toStrictEqual([
      { id: 'p1', url: '/images/gallery/p1.jpg', caption: 'масло · акварель' },
      { id: 'p2', url: 'images/gallery/p2.jpg', caption: '' },
      { id: 'p3', url: 'https://cdn.example.com/p3.jpg', caption: 'масло' },
    ]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoaded).toBe(true);
  });

  it('drops photos whose filename fails the url allowlist', async () => {
    mockedGetPublicPhotos.mockResolvedValue({
      items: [
        { id: 'ok', filename: '/images/ok.jpg', tags: [] },
        { id: 'evil', filename: 'javascript:alert(1)', tags: [] },
        { id: 'evil2', filename: '//evil.example.com/x.jpg', tags: [] },
      ],
      total: 3,
      page: 1,
      per_page: 12,
    });

    const { result } = renderHook(() => useGallery(), {
      wrapper: createWrapper(),
    });

    expect(result.current.isLoaded).toBe(false);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.photos).toStrictEqual([
      { id: 'ok', url: '/images/ok.jpg', caption: '' },
    ]);
    expect(result.current.isLoaded).toBe(true);
  });

  it('empty page → empty photos, no error (isLoaded: true, section stays)', async () => {
    mockedGetPublicPhotos.mockResolvedValue({ items: [], total: 0, page: 1, per_page: 12 });

    const { result } = renderHook(() => useGallery(), {
      wrapper: createWrapper(),
    });

    expect(result.current.isLoaded).toBe(false);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.photos).toStrictEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoaded).toBe(true);
  });

  it('surfaces a failed fetch as error with an empty list', async () => {
    mockedGetPublicPhotos.mockRejectedValue(new Error('backend down'));

    const { result } = renderHook(() => useGallery(), {
      wrapper: createWrapper(),
    });

    expect(result.current.isLoaded).toBe(false);

    await waitFor(() => {
      expect(result.current.error).toBeInstanceOf(Error);
    });

    expect(result.current.error?.message).toBe('backend down');
    expect(result.current.photos).toStrictEqual([]);
    expect(result.current.isLoaded).toBe(false);
  });

  // ─── GH #694: isLoaded — a successful answer stays in force ───────────────

  it('all items outside the url allowlist → empty photos, isLoaded true, no error', async () => {
    mockedGetPublicPhotos.mockResolvedValue({
      items: [
        { id: 'evil', filename: 'javascript:alert(1)', tags: [] },
        { id: 'evil2', filename: '//evil.example.com/x.jpg', tags: [] },
      ],
      total: 2,
      page: 1,
      per_page: 12,
    });

    const { Wrapper } = createClientWrapper();
    const { result } = renderHook(() => useGallery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });

    expect(result.current.photos).toStrictEqual([]);
    expect(result.current.error).toBeNull();
  });

  it('background refresh in flight keeps the successful answer in force', async () => {
    mockedGetPublicPhotos.mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });

    const { queryClient, Wrapper } = createClientWrapper();
    const { result } = renderHook(() => useGallery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });

    // The second answer never settles — the refresh stays in flight.
    const never: ReturnType<typeof getPublicPhotos> = new Promise(() => {});
    mockedGetPublicPhotos.mockReturnValueOnce(never);
    act(() => {
      void queryClient.invalidateQueries();
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(['photos', 'public'])?.fetchStatus).toBe('fetching');
    });

    expect(result.current.isLoaded).toBe(true);
    expect(result.current.photos).toStrictEqual([]);
  });

  it('failed background refresh keeps the cached answer in force (isLoaded stays true)', async () => {
    mockedGetPublicPhotos.mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });

    const { queryClient, Wrapper } = createClientWrapper();
    const { result } = renderHook(() => useGallery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });

    mockedGetPublicPhotos.mockRejectedValueOnce(new Error('refresh failed'));
    await act(() => queryClient.invalidateQueries());

    // The status-based signal (isSuccess) would flip to false here — the
    // data-based isLoaded must not: the cached answer is still in force.
    await waitFor(() => {
      expect(result.current.error?.message).toBe('refresh failed');
    });
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.photos).toStrictEqual([]);
  });

  it('successful background refresh brings photos and keeps isLoaded true', async () => {
    mockedGetPublicPhotos.mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });

    const { queryClient, Wrapper } = createClientWrapper();
    const { result } = renderHook(() => useGallery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoaded).toBe(true);
    });

    mockedGetPublicPhotos.mockResolvedValueOnce({
      items: [contractPhotos[0]],
      total: 1,
      page: 1,
      per_page: 12,
    });
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => {
      expect(result.current.photos).toStrictEqual([
        { id: 'p1', url: '/images/gallery/p1.jpg', caption: 'масло · акварель' },
      ]);
    });
    expect(result.current.isLoaded).toBe(true);
  });

  it('first fetch failure awaiting a retry: isLoading true, isLoaded false, no error', async () => {
    mockedGetPublicPhotos.mockRejectedValue(new Error('backend down'));

    const { queryClient, Wrapper } = createClientWrapper(1);
    const { result } = renderHook(() => useGallery(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(queryClient.getQueryState(['photos', 'public'])?.fetchFailureCount).toBe(1);
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.isLoaded).toBe(false);
    expect(result.current.error).toBeNull();
  });
});
