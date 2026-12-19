'use client';

import { QueryClient } from '@tanstack/react-query';
import { experimental_createQueryPersister } from '@tanstack/react-query-persist-client';
import type { Query } from '@tanstack/react-query';

/**
 * GH #809 — offline layer 1: the PERSISTED cache of the master's list
 * queries (spec «Офлайн-слой 1 (сохранённые данные)»).
 *
 * Mechanism: the STAFF storage persister of TanStack Query over
 * localStorage — the per-query storage keys carry the ACCOUNT in the
 * prefix (the cache of one master is unreachable to another). Only LIST
 * queries of the master contract persist (the schedule range + the
 * records lists — see {@link isMasterListQueryKey}); by-id details (root
 * 'master-record-detail') never persist — the spec caps growth by
 * construction (visits/payments tables load online only).
 *
 * Semantics (all pinned by the spec + the unit tests):
 * - `buster` — the contract version: bump on ANY wire-contract change so
 *   the stale shape is discarded, never served;
 * - `maxAge` = 24 h — the persister DISCARDS older entries (restore + GC);
 *   the display rule (OfflineBanner hides stale data → the screen's empty
 *   state) reads the SAME constant, one source for both;
 * - the restore runs on the MASTER session only; a logout / 401 / role
 *   change removes the storage entries (see AuthContext wiring + the
 *   bridge in app/providers.tsx);
 * - the cache is SERVED only on a network failure: TanStack Query shows
 *   the restored data while refetches fail offline; online the live
 *   refetch replaces it — no code path serves the cache over a server
 *   answer (401/403/5xx error states surface as usual, the cache never
 *   masks a refusal). `refetchOnRestore: false` — the mounting screens
 *   fetch anyway (the restored data is stale by definition); no double
 *   fetch storm.
 */

export const OFFLINE_CACHE_BUSTER = '809-r1';

export const OFFLINE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const OFFLINE_STORAGE_PREFIX = 'memo-master-offline';

/**
 * The persistence predicate: TRUE for the master's LIST queries only.
 *
 * The master keys are TAGGED under their entity families (so the SSE
 * invalidations and the invalidation map reach them unchanged):
 * `['activities', 'my-master', weekStart, weekEnd]` and
 * `['records', 'my-master', …]`. The tag doubles as the persister's
 * selector — an admin session never matches, its schedule never persists.
 */
export function isMasterListQueryKey(key: readonly unknown[]): boolean {
  return (
    (key[0] === 'activities' && key[1] === 'my-master') ||
    (key[0] === 'records' && key[1] === 'my-master')
  );
}

/** The account-scoped storage prefix (the cache key includes the account). */
export function accountStorageKey(userId: string): string {
  return `${OFFLINE_STORAGE_PREFIX}:${userId}`;
}

/** Remove ONE account's persisted entries (role change / logout of that user). */
export function removeMasterOfflineStorage(userId: string): void {
  removeStorageByPrefix(accountStorageKey(userId));
}

/** Remove EVERY persisted master entry (logout / 401 — any account). */
export function clearMasterOfflineStorage(): void {
  removeStorageByPrefix(`${OFFLINE_STORAGE_PREFIX}:`);
}

function removeStorageByPrefix(prefix: string): void {
  if (typeof window === 'undefined') return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(prefix)) stale.push(key);
    }
    for (const key of stale) window.localStorage.removeItem(key);
  } catch {
    // A full/quota-locked storage must never break the auth flow — the
    // cleanup is best-effort, the app works purely online without it.
  }
}

function createAccountPersister(userId: string) {
  return experimental_createQueryPersister({
    // The persister's restore/GC iterate the storage via `entries()` —
    // plain localStorage lacks that method, so the adapter adds it (the
    // restore silently no-ops without it).
    storage: localStorageWithEntries(),
    // The ACCOUNT is part of every storage key — one master's cache is not
    // readable under another account's entries (spec: ключ кэша включает
    // аккаунт).
    prefix: accountStorageKey(userId),
    buster: OFFLINE_CACHE_BUSTER,
    maxAge: OFFLINE_CACHE_MAX_AGE_MS,
    refetchOnRestore: false,
  });
}

/** localStorage + the async `entries()` pair list the persister iterates. */
function localStorageWithEntries(): {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  entries: () => Promise<Array<[string, string]>>;
} {
  return {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
    entries: async () => {
      const out: Array<[string, string]> = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key !== null) out.push([key, window.localStorage.getItem(key) ?? '']);
      }
      return out;
    },
  };
}

/**
 * Restore THIS account's persisted master lists into the live cache. The
 * persister discards entries past maxAge or a buster mismatch (restore-time
 * half of the freshness rule); nothing persisted → the screens render their
 * empty states.
 */
export async function restoreMasterOfflineCache(
  queryClient: QueryClient,
  userId: string,
): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const persister = createAccountPersister(userId);
    // Both master families — the schedule range and the records lists.
    await persister.restoreQueries(queryClient, { queryKey: ['activities', 'my-master'] });
    await persister.restoreQueries(queryClient, { queryKey: ['records', 'my-master'] });
    await persister.persisterGc();
  } catch {
    // A broken/undecodable entry is dropped by the persister; restore is
    // best-effort — the app works purely online without it.
  }
}

/**
 * Keep persisting the master's list queries on every cache change. ONLY
 * the predicate's queries pass {@link isMasterListQueryKey} — successful
 * lists of the master contract; an admin's identical-family keys are
 * filtered out by the 'my-master' tag, and by-id details never persist.
 */
export function subscribeMasterOfflineCache(
  queryClient: QueryClient,
  userId: string,
): () => void {
  const persister = createAccountPersister(userId);
  const unsubscribe = queryClient
    .getQueryCache()
    .subscribe((event: { type: string; action?: { type?: string }; query: Query }) => {
      if (event.type !== 'updated') return;
      if (event.action?.type !== 'success') return;
      if (!isMasterListQueryKey(event.query.queryKey)) return;
      void persister.persistQuery(event.query);
    });
  return unsubscribe;
}
