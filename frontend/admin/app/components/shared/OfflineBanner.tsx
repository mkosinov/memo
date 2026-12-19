'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';
import { onlineManager } from '@tanstack/react-query';
import { OFFLINE_CACHE_MAX_AGE_MS } from '@/lib/offlineCache';

/**
 * GH #809 — the offline banner of the master screens (spec «Офлайн-слой 1»).
 *
 * Shown ONLY in a live session whose refetches are failing for the lack of
 * network (TanStack's `useIsOnline`): the data on the screen IS the cache
 * (restored / last successful), the banner explains where it came from —
 * «Данные от <дата, время>» — and carries the separate offline-state marker
 * («Нет сети»). ONLINE the banner never renders: the cache must not pretend
 * to be live data (spec: кэш отдаётся только при сетевой ошибке).
 *
 * A cache older than 24 h is NOT shown: the persister already dropped it at
 * restore time (the same OFFLINE_CACHE_MAX_AGE_MS — one source for the
 * storage and the display rule); the belt check below keeps the banner off
 * even if a stale entry somehow survives, and the screen shows its empty
 * state instead (spec: несвежий кэш не показывается).
 */
export function OfflineBanner({ lastUpdatedAt }: { lastUpdatedAt: number | undefined }) {
  // TanStack's onlineManager — the SAME network source the query cache
  // uses (no separate online listener to drift out of sync).
  const isOnline = useSyncExternalStore(
    onlineManager.subscribe.bind(onlineManager),
    () => onlineManager.isOnline(),
    () => true,
  );
  // The age check reads a coarse clock — a minute tick is enough (the
  // banner's freshness display changes at minute granularity anyway).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(iv);
  }, []);

  if (isOnline) return null;
  if (!lastUpdatedAt) return null;
  if (now - lastUpdatedAt > OFFLINE_CACHE_MAX_AGE_MS) return null;

  return (
    <div
      data-testid="offline-banner"
      className="flex items-center gap-2 px-4 py-2 text-xs border-b"
      style={{
        backgroundColor: 'var(--warning-bg, #FFF7E0)',
        borderColor: 'var(--line)',
        color: 'var(--ink)',
      }}
      role="status"
      aria-live="polite"
    >
      <WifiOff size={14} className="shrink-0" aria-hidden />
      <span data-testid="offline-banner-state" className="font-semibold shrink-0">
        Нет сети
      </span>
      <span data-testid="offline-banner-updated">
        Данные от{' '}
        {new Date(lastUpdatedAt).toLocaleString('ru-RU', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </span>
    </div>
  );
}
