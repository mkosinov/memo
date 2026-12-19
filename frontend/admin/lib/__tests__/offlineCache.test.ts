import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  OFFLINE_CACHE_BUSTER,
  OFFLINE_CACHE_MAX_AGE_MS,
  accountStorageKey,
  isMasterListQueryKey,
  removeMasterOfflineStorage,
  clearMasterOfflineStorage,
  restoreMasterOfflineCache,
  subscribeMasterOfflineCache,
} from '../offlineCache';

/**
 * GH #809 — the offline layer 1 unit contour (plan Task 7): the account
 * key, the master-lists-only predicate, the persist→restore roundtrip,
 * the 24 h boundary, the buster discard, and the cleanup rules.
 *
 * The persister stores ONE entry per query (storage key =
 * `<account-prefix>-<queryHash>`); the entries carry the query's own
 * `state.dataUpdatedAt`, which the maxAge check reads.
 */

const ACTIVITY_KEY = ['activities', 'my-master', '2026-12-15', '2026-12-21'] as const;
const RECORDS_KEY = ['records', 'my-master', '2026-12-15', '2026-12-21'] as const;

function storageEntriesFor(userId: string): Array<{ key: string; body: {
  buster: string;
  queryKey: string[];
  state: { dataUpdatedAt: number; data: unknown };
} }> {
  const prefix = accountStorageKey(userId);
  const entries: Array<{ key: string; body: { buster: string; queryKey: string[]; state: { dataUpdatedAt: number; data: unknown } } }> = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key?.startsWith(prefix)) {
      entries.push({ key, body: JSON.parse(window.localStorage.getItem(key)!) });
    }
  }
  return entries;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('isMasterListQueryKey (the persistence predicate)', () => {
  it('accepts the tagged master schedule and records LIST keys', () => {
    expect(isMasterListQueryKey(ACTIVITY_KEY)).toBe(true);
    expect(isMasterListQueryKey(RECORDS_KEY)).toBe(true);
    expect(isMasterListQueryKey(['records', 'my-master', 'activity', 'a-1'])).toBe(true);
  });

  it('rejects the ADMIN keys of the same families (persister selects the master only)', () => {
    // The admin's schedule/records keys carry DATES/ids in slot 1 — never
    // the 'my-master' tag (spec: админы поведение не замечают).
    expect(isMasterListQueryKey(['activities', '2026-12-15', '2026-12-21'])).toBe(false);
    expect(isMasterListQueryKey(['records', 'client', 'c-1'])).toBe(false);
    expect(isMasterListQueryKey(['records', 'activity', 'a-1'])).toBe(false);
  });

  it('rejects the by-id detail key (visits/payments never persist)', () => {
    expect(isMasterListQueryKey(['master-record-detail', 'r-1'])).toBe(false);
  });
});

describe('the account-scoped storage prefix', () => {
  it('includes the account id — one master cannot read another cache', () => {
    expect(accountStorageKey('user-A')).toBe('memo-master-offline:user-A');
    expect(accountStorageKey('user-B')).toBe('memo-master-offline:user-B');
    expect(accountStorageKey('user-A')).not.toBe(accountStorageKey('user-B'));
  });
});

describe('cleanup rules (выход / 401 / смена роли)', () => {
  it('removeMasterOfflineStorage removes ONLY that account entries', () => {
    window.localStorage.setItem(`${accountStorageKey('user-A')}-h1`, '{}');
    window.localStorage.setItem(`${accountStorageKey('user-B')}-h1`, '{}');
    removeMasterOfflineStorage('user-A');
    expect(window.localStorage.getItem(`${accountStorageKey('user-A')}-h1`)).toBeNull();
    expect(window.localStorage.getItem(`${accountStorageKey('user-B')}-h1`)).toBe('{}');
  });

  it('clearMasterOfflineStorage removes EVERY master entry (logout / 401)', () => {
    window.localStorage.setItem(`${accountStorageKey('user-A')}-h1`, '{}');
    window.localStorage.setItem(`${accountStorageKey('user-B')}-h2`, '{}');
    window.localStorage.setItem('unrelated-key', 'keep-me');
    clearMasterOfflineStorage();
    expect(window.localStorage.getItem(`${accountStorageKey('user-A')}-h1`)).toBeNull();
    expect(window.localStorage.getItem(`${accountStorageKey('user-B')}-h2`)).toBeNull();
    expect(window.localStorage.getItem('unrelated-key')).toBe('keep-me');
  });
});

describe('persist → restore roundtrip (the lists only, the freshness rules)', () => {
  it('persists ONLY successful master list queries; restore refills a fresh cache', async () => {
    const source = new QueryClient();
    const unsubscribe = subscribeMasterOfflineCache(source, 'user-A');
    // Successful cache writes fire the 'success' actions the subscribe filters.
    source.setQueryData(ACTIVITY_KEY, [{ id: 'a-1' }]);
    source.setQueryData(RECORDS_KEY, { items: [{ id: 'r-1' }], total: 1, page: 1, per_page: 20 });
    // The admin's identical-family key and the by-id detail must NOT persist.
    source.setQueryData(['activities', '2026-12-15', '2026-12-21'], [{ id: 'admin-1' }]);
    source.setQueryData(['master-record-detail', 'r-1'], { id: 'r-1' });
    // persistQuery is async (the storage write lands in a microtask) — flush
    // before reading the storage, then stop observing.
    await new Promise((resolve) => setTimeout(resolve, 20));
    unsubscribe();

    const entries = storageEntriesFor('user-A');
    const persistedKeys = entries.map((e) => e.body.queryKey);
    expect(persistedKeys).toContainEqual([...ACTIVITY_KEY]);
    expect(persistedKeys).toContainEqual([...RECORDS_KEY]);
    expect(entries.every((e) => e.body.buster === OFFLINE_CACHE_BUSTER)).toBe(true);
    expect(persistedKeys).not.toContainEqual(['activities', '2026-12-15', '2026-12-21']);
    expect(persistedKeys).not.toContainEqual(['master-record-detail', 'r-1']);

    const target = new QueryClient();
    await restoreMasterOfflineCache(target, 'user-A');
    // The restored cache serves the lists offline.
    expect(target.getQueryData(ACTIVITY_KEY)).toEqual([{ id: 'a-1' }]);
    expect(
      (target.getQueryData(RECORDS_KEY) as { items: unknown[] }).items,
    ).toEqual([{ id: 'r-1' }]);
    // And nothing else crossed over.
    expect(target.getQueryData(['master-record-detail', 'r-1'])).toBeUndefined();
    expect(target.getQueryData(['activities', '2026-12-15', '2026-12-21'])).toBeUndefined();
  });

  it('discards a cache older than 24 h at restore (the freshness boundary)', async () => {
    const source = new QueryClient();
    const unsubscribe = subscribeMasterOfflineCache(source, 'user-A');
    source.setQueryData(ACTIVITY_KEY, [{ id: 'a-1' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    unsubscribe();

    // Rewind the entry's own dataUpdatedAt past the boundary (the persister
    // reads the query state's timestamp, not a save-time envelope).
    for (const entry of storageEntriesFor('user-A')) {
      entry.body.state.dataUpdatedAt = Date.now() - OFFLINE_CACHE_MAX_AGE_MS - 60_000;
      window.localStorage.setItem(entry.key, JSON.stringify(entry.body));
    }

    const target = new QueryClient();
    await restoreMasterOfflineCache(target, 'user-A');
    // Stale cache → nothing restored → the screens render their empty states.
    expect(target.getQueryData(ACTIVITY_KEY)).toBeUndefined();
  });

  it('discards a cache with a stale buster (the contract version)', async () => {
    const source = new QueryClient();
    const unsubscribe = subscribeMasterOfflineCache(source, 'user-A');
    source.setQueryData(ACTIVITY_KEY, [{ id: 'a-1' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    unsubscribe();

    // Downgrade the persisted buster — a contract change must invalidate
    // every persisted entry (never serve a stale wire shape).
    for (const entry of storageEntriesFor('user-A')) {
      entry.body.buster = `${OFFLINE_CACHE_BUSTER}-obsolete`;
      window.localStorage.setItem(entry.key, JSON.stringify(entry.body));
    }

    const target = new QueryClient();
    await restoreMasterOfflineCache(target, 'user-A');
    expect(target.getQueryData(ACTIVITY_KEY)).toBeUndefined();
  });

  it('restores nothing across accounts (the cache key includes the account)', async () => {
    const source = new QueryClient();
    const unsubscribe = subscribeMasterOfflineCache(source, 'user-A');
    source.setQueryData(ACTIVITY_KEY, [{ id: 'a-1' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    unsubscribe();

    const target = new QueryClient();
    await restoreMasterOfflineCache(target, 'user-B');
    expect(target.getQueryData(ACTIVITY_KEY)).toBeUndefined();
  });
});
