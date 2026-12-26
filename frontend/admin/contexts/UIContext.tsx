'use client';

import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { UNDO_WINDOW_MS } from '@/lib/constants';

export type ToastKind = 'info' | 'success' | 'error' | 'loading';

/** #285 D4 (rev8): custom action button on non-undo toasts (e.g. «Обновить»). */
export type ToastAction = { label: string; onAction: () => void };

interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
  undo?: () => void;
  countdownMs?: number;
  /** Additive action slot — rendered by ToastContainer with its own label. */
  action?: ToastAction;
  /** #330 §5.3: no auto-dismiss timer; hidden only via hideToast(id). */
  persistent?: boolean;
  /** Bumped by restartCountdown — remounts the countdown ring. */
  cycle?: number;
}

interface UIContextType {
  deleteMode: boolean;
  toggleDeleteMode: () => void;
  toasts: Toast[];
  // #94: `countdownMs` rides in the 3rd slot when the 2nd arg is an undo
  // function (kindless form — used by enqueuePendingAction), or as the 4th
  // parameter for the kind form; it is ignored for non-undo toasts.
  // #285 D4 (rev8): the 5th parameter carries the optional action slot
  // (rendered as a button with `action.label`); undo toasts are unaffected.
  // #330 §5.3: the 6th optional parameter marks the toast persistent —
  // no auto-dismiss timer and no × button (see ToastContainer).
  showToast: (
    message: string,
    kindOrUndo?: ToastKind | (() => void),
    undoOrCountdownMs?: (() => void) | number,
    countdownMs?: number,
    action?: ToastAction,
    persistent?: boolean,
  ) => string;
  hideToast: (id: string) => void;
  restartCountdown: (id: string) => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  rightPanelCollapsed: boolean;
  toggleRightPanel: () => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
}

const UIContext = createContext<UIContextType | null>(null);

const THEME_STORAGE_KEY = 'memo-theme';

function readStoredTheme(): 'light' | 'dark' | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'dark' || stored === 'light' ? stored : null;
  } catch {
    return null; // storage blocked (private mode / SSR) — fall back to light
  }
}

export function UIProvider({ children }: { children: React.ReactNode }) {
  const [deleteMode, setDeleteMode] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const toastTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // #262 §5.4: restore persisted theme on mount. The pre-hydration script in
  // app/layout.tsx already applied data-theme before React hydrated, so this
  // only syncs React state (and re-applies the attribute defensively).
  useEffect(() => {
    const stored = readStoredTheme();
    if (stored) {
      setTheme(stored);
      document.documentElement.setAttribute('data-theme', stored);
    }
  }, []);

  // Clean up all pending toast timers on unmount. #301: copy the ref to a
  // local so the cleanup closes over the Map that existed when the effect
  // ran — the lint rule's exact prescription for refs in cleanups (reading
  // `.current` there risks a swapped/changed ref by cleanup time).
  useEffect(() => {
    const pendingTimers = toastTimers.current;
    return () => {
      pendingTimers.forEach((timerId) => clearTimeout(timerId));
      pendingTimers.clear();
    };
  }, []);

  const toggleDeleteMode = useCallback(() => {
    setDeleteMode(prev => !prev);
  }, []);

  const showToast = useCallback((
    message: string,
    kindOrUndo?: ToastKind | (() => void),
    undoOrCountdownMs?: (() => void) | number,
    countdownMs?: number,
    action?: ToastAction,
    persistent?: boolean,
  ): string => {
    let kind: ToastKind = 'info';
    let undoFn: (() => void) | undefined;
    // #94: undo toast lifetime equals the deferred action's countdown window
    // (countdownMs, default 5000); other toasts keep the 4.5s default.
    let cd: number | undefined = countdownMs;
    if (typeof kindOrUndo === 'function') {
      // Kindless undo form: 3rd argument is the countdown window.
      undoFn = kindOrUndo;
      if (typeof undoOrCountdownMs === 'number') cd = undoOrCountdownMs;
    } else if (kindOrUndo) {
      kind = kindOrUndo;
      undoFn = typeof undoOrCountdownMs === 'function' ? undoOrCountdownMs : undefined;
    }
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts(prev => [...prev, { id, kind, message, undo: undoFn, countdownMs: cd, action, persistent }]);
    if (kind !== 'loading' && !persistent) {
      // #285 D4 (rev8): the lifetime rule is untouched — only `undo` selects
      // the countdown-window lifetime; action toasts (no undo) keep 4500ms.
      // #330 §5.3: persistent toasts get no timer — hidden via hideToast(id).
      const duration = cd ?? (undoFn ? UNDO_WINDOW_MS : 4500);
      const timerId = setTimeout(() => {
        toastTimers.current.delete(id);
        setToasts(prev => prev.filter(t => t.id !== id));
      }, duration);
      toastTimers.current.set(id, timerId);
    }
    return id;
  }, []);

  const hideToast = useCallback((id: string) => {
    const timerId = toastTimers.current.get(id);
    if (timerId) {
      clearTimeout(timerId);
      toastTimers.current.delete(id);
    }
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const restartCountdown = useCallback((id: string) => {
    setToasts(prev => prev.map(t => (t.id === id ? { ...t, cycle: (t.cycle ?? 0) + 1 } : t)));
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed(prev => !prev);
  }, []);

  const toggleRightPanel = useCallback(() => {
    setRightPanelCollapsed(prev => !prev);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(prev => {
      const next = prev === 'light' ? 'dark' : 'light';
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-theme', next);
      }
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // storage unavailable — theme still applies for this session
        }
      }
      return next;
    });
  }, []);

  return (
    <UIContext.Provider value={{
      deleteMode,
      toggleDeleteMode,
      toasts,
      showToast,
      hideToast,
      restartCountdown,
      sidebarCollapsed,
      toggleSidebar,
      rightPanelCollapsed,
      toggleRightPanel,
      theme,
      toggleTheme,
    }}>
      {children}
    </UIContext.Provider>
  );
}

export function useUI() {
  const context = useContext(UIContext);
  if (!context) throw new Error('useUI must be used within UIProvider');
  return context;
}
