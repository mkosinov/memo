'use client';

/**
 * Server push channel consumer (GH #239, spec §4.2/§4.3).
 *
 * Subscribes to the backend SSE stream (`eventsUrl`), invalidates React
 * Query families through the shared INVALIDATION_MAP on every
 * `event: invalidate` frame, and raises the standard «Данные обновлены»
 * info toast — but ONLY for events not caused by this tab (origin
 * suppression: `!(origin.type === 'tab' && origin.id === getTabId())`).
 *
 * A burst of events collapses into ONE toast: the toast fires only when a
 * new collapse window (1000 ms) opens. Reconnect convergence (connection
 * OPEN again after an error) blanket-invalidates every active query with
 * NO toast — it is convergence, not a change notification. Malformed
 * frames are skipped silently (spec §5). EventSource reconnects on its own
 * (`retry: 5000` from the server); once the loss toast is up, this provider
 * re-creates the channel itself every 5 s, including after a fatal closure
 * (e.g. a proxy 502). The `event: ready` frame needs no handler.
 *
 * No new UI: rendering, stacking and auto-dismiss belong to the existing
 * toast system (ToastContainer mounted in providers.tsx).
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { eventsUrl, getMyStaffProfile, getTabId } from '@memo/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { invalidateEntities } from '@/lib/invalidate';
import { useUI } from '@/contexts/UIContext';
import { setChannelDown } from '@/app/lib/connectionHealth';

/** Burst-collapse window: invalidation frames arriving inside one window
 *  share a single toast (spec §2.4 — a burst of events = one indicator). */
const TOAST_BURST_WINDOW_MS = 1000;

/** #330 §5.2: the connection-loss toast fires only after the channel has
 *  been continuously down for this long — flaps shorter than the window
 *  (onerror → onopen) show nothing. */
const LOST_DEBOUNCE_MS = 5000;
const STARTUP_RETRY_MS = 1000;

/** While the loss toast is up, a fresh connection is tried this often; the
 *  toast's countdown ring shows the same window. */
const RETRY_MS = 5000;

/** A reopened channel must survive this long to count as restored. */
const STABLE_MS = 2000;

/** Lifetime (and ring) of the «Связь восстановлена» toast. */
const RESTORED_MS = 5000;

export function ServerEventsProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const { showToast, hideToast, restartCountdown } = useUI();
  // Staff branch of the session; null for a guest (login page).
  const { branch, status } = useAuth();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // #330 §5.1: start from «channel is up». A StrictMode remount must not
    // inherit a stale down-flag; a real outage re-asserts it on first onerror.
    setChannelDown(false);

    if (status === 'loading') return;

    let es: EventSource;
    let suspended = false;
    let hadError = false;
    let hasOpened = false;
    let startupRetry: ReturnType<typeof setTimeout> | null = null;
    let lostTimer: ReturnType<typeof setTimeout> | null = null;
    let stableTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setInterval> | null = null;
    let lostId: string | null = null;
    let restoredId: string | null = null;
    let restoredTimer: ReturnType<typeof setTimeout> | null = null;

    const clearLostTimer = () => {
      if (lostTimer) clearTimeout(lostTimer);
      lostTimer = null;
    };
    const clearStableTimer = () => {
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = null;
    };
    const stopRetrying = () => {
      if (retryTimer) clearInterval(retryTimer);
      retryTimer = null;
    };
    const hideLost = () => {
      stopRetrying();
      if (lostId) hideToast(lostId);
      lostId = null;
    };
    const hideRestored = () => {
      if (restoredTimer) clearTimeout(restoredTimer);
      restoredTimer = null;
      if (restoredId) hideToast(restoredId);
      restoredId = null;
    };

    // EventSource hides the HTTP status, so after a fatal closure an
    // authorized request tells a dead session apart: its 401 triggers the
    // shared redirect to login. Other failures mean «still unreachable».
    const checkSession = () => {
      if (es.readyState === EventSource.CLOSED && branch) {
        void getMyStaffProfile(branch).catch(() => undefined);
      }
    };

    const retry = () => {
      if (suspended || document.hidden) return;
      checkSession();
      disconnect();
      connect();
      if (lostId) restartCountdown(lostId);
    };
    const startRetrying = () => {
      if (!retryTimer) retryTimer = setInterval(retry, RETRY_MS);
    };

    const showLost = () => {
      clearLostTimer();
      if (suspended || document.hidden) return;
      hideRestored();
      // showToast(message, kind, undo, countdownMs, action, persistent)
      lostId = showToast(
        'Нет соединения с сервером. Обновления приостановлены.',
        'error',
        undefined,
        RETRY_MS,
        undefined,
        true,
      );
      startRetrying();
    };

    const onOpen = () => {
      hasOpened = true;
      clearLostTimer();
      stopRetrying();
      setChannelDown(false);
      if (hadError) {
        hadError = false;
        // Reconnect convergence — blanket invalidate, NO toast (spec §4.2).
        void qc.invalidateQueries();
      }
      if (!lostId) return;
      clearStableTimer();
      stableTimer = setTimeout(() => {
        stableTimer = null;
        hideLost();
        restoredId = showToast('Связь восстановлена', 'success', undefined, RESTORED_MS);
        restoredTimer = setTimeout(() => {
          restoredTimer = null;
          restoredId = null;
        }, RESTORED_MS);
      }, STABLE_MS);
    };

    const onError = () => {
      if (suspended || document.hidden) return;
      clearStableTimer();
      // A guest's closed channel is the expected 401, not a network loss.
      if (es.readyState === EventSource.CLOSED && !branch) {
        clearLostTimer();
        hideLost();
        setChannelDown(false);
        return;
      }
      // A fatal first request will never reconnect itself. Retry once
      // during the grace period, so a short startup failure can recover silently.
      if (!hasOpened && !hadError && es.readyState === EventSource.CLOSED) {
        startupRetry = setTimeout(retry, STARTUP_RETRY_MS);
      }
      hadError = true;
      setChannelDown(true);
      if (lostId) {
        // Dropped again before it proved stable: the toast stays up.
        if (!retryTimer) {
          restartCountdown(lostId);
          startRetrying();
        }
      } else if (restoredId) {
        showLost(); // lost again right after recovery — no debounce
      } else if (!lostTimer) {
        lostTimer = setTimeout(showLost, LOST_DEBOUNCE_MS);
      }
    };

    function connect() {
      // GH #247 §4.7: the session cookie must ride along.
      es = new EventSource(eventsUrl, { withCredentials: true });
      es.onopen = onOpen;
      es.onerror = onError;
      subscribe(es);
    }

    function subscribe(source: EventSource) {
      source.addEventListener('invalidate', (e: MessageEvent) => {
        try {
          const { entities, origin } = JSON.parse(e.data) as {
            entities: string[];
            origin: { type: string; id: string } | null;
          };
          // Always invalidate — double invalidation with own mutations is
          // harmless (spec §4.2).
          invalidateEntities(qc, entities);
          const ownOrigin = origin?.type === 'tab' && origin?.id === getTabId();
          if (!ownOrigin) {
            // Burst collapses into ONE toast: only fire when opening a new
            // window; frames inside an open window are already covered.
            if (!toastTimer.current) {
              toastTimer.current = setTimeout(() => {
                toastTimer.current = null;
              }, TOAST_BURST_WINDOW_MS);
              showToast('Данные обновлены', 'info');
            }
          }
        } catch {
          /* malformed frame — skip silently (spec §5) */
        }
      });
    }

    function disconnect() {
      if (!es) return;
      es.onopen = null;
      es.onerror = null;
      es.close();
    }

    const suspend = () => {
      if (suspended) return;
      suspended = true;
      if (startupRetry) clearTimeout(startupRetry);
      clearLostTimer();
      clearStableTimer();
      hideLost();
      hideRestored();
      disconnect();
    };

    const resume = () => {
      if (!suspended || document.hidden) return;
      suspended = false;
      hadError = true;
      // Give a fresh stream the full foreground grace period. A stopped
      // mobile tab can resume with already-expired timers and a stale stream.
      connect();
      if (!branch) return;
      lostTimer = setTimeout(showLost, LOST_DEBOUNCE_MS);
      startupRetry = setTimeout(() => {
        if (es.readyState === EventSource.CLOSED) retry();
      }, STARTUP_RETRY_MS);
    };

    const handleVisibility = () => {
      if (document.hidden) suspend();
      else resume();
    };

    if (document.hidden) suspend();
    else connect();
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      if (toastTimer.current) {
        clearTimeout(toastTimer.current);
        toastTimer.current = null;
      }
      suspend();
    };
  }, [qc, branch, status, showToast, hideToast, restartCountdown]);

  return <>{children}</>;
}
