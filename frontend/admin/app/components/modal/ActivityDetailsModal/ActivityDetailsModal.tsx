'use client';

import React, { useState, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { User } from 'lucide-react';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useUI } from '@/contexts/UIContext';
import type { ScheduleAdminDTO } from '@memo/domain';
import { getClientVisitors } from '@memo/api-client';
import type { RecordResponse } from '@memo/api-client';
import { formatActivityContext } from '@/lib/utils';
import { formatDateRu, parseLocalISO } from '@/lib/datetime';
import { qk } from '@/lib/queryKeys';
import { TabNav, type Tab } from './TabNav';
import { SettingsTab } from './SettingsTab';
import { ClientTab } from './ClientTab';
import { OnlineBookingIcon } from '@/app/components/shared/icons/OnlineBookingIcon';
import { ClientLabelById } from './ClientLabelById';
import { NewRecordTab, type NewRecordSubmitData } from './NewRecordTab';
import { QuickRecordForm } from './QuickRecordForm';
import { CreateActivityTab, type CreateDefaults } from './CreateActivityTab';
import { RecordMobileView } from './RecordMobileView';
import { Modal } from '@/app/components/shared/modal/Modal';
import { useRecordMutations } from '@/hooks/useRecordMutations';
import { useActivityRecords } from '@/hooks/useActivities';
import { usePaymentTotals } from '@/hooks/usePayments';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { StatusBadge } from '@/app/components/shared/StatusBadge';
import { safeStatus } from '@/app/lib/status-utils';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAuth } from '@/contexts/AuthContext';
import { MasterRecordsFeed } from './MasterRecordsFeed';

interface ActivityDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Existing activity for edit/quickAdd; null in create mode (GH #258/#259). */
  activity?: ScheduleAdminDTO | null;
  mode: 'edit' | 'quickAdd' | 'create';
  /** Slot prefill for create mode (day index + start minutes). */
  createDefaults?: CreateDefaults;
}

/**
 * Mode dispatcher (GH #258/#259, spec §2.1.2). The parent owns only the
 * dialog shell — backdrop, saving lock, mode switch. Record hooks live in
 * {@link ExistingActivityContent}, so create mode never runs them (Rules of
 * Hooks — branches are components, not conditionals around hook calls).
 */
export function ActivityDetailsModal({ isOpen, onClose, activity, mode, createDefaults }: ActivityDetailsModalProps) {
  const [saving, setSaving] = useState(false);

  // ── Browser history (owner request 18.12): every modal screen is a
  // history entry, so the browser/phone Back walks the screens out instead
  // of leaving the page. Each entry carries {memo:'activity-modal',
  // activityId, tab}; depthRef counts OUR entries so the explicit close
  // (× / backdrop) unwinds all of them with one history.go(-depth). Browser
  // backs decrement depth in the popstate handler. Entry states are opaque
  // to Next (same URL throughout — traversals keep the page tree).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const depthRef = useRef(0);
  const openPushedRef = useRef(false);
  // GH #809: the master's modal opens on the READ feed («Настройка» and
  // «Записать» do not exist in his session) — the history label matches.
  const { user } = useAuth();
  const isMasterSession = user?.role === 'master';

  React.useEffect(() => {
    if (!isOpen) {
      openPushedRef.current = false;
      depthRef.current = 0;
      return;
    }
    if (openPushedRef.current) return; // StrictMode double-invoke guard
    openPushedRef.current = true;
    const initialTab =
      mode === 'quickAdd'
        ? 'new-record'
        : mode === 'create'
          ? 'create'
          : isMasterSession
            ? 'records'
            : 'settings';
    window.history.pushState({ memo: 'activity-modal', activityId: activity?.id ?? null, mode, tab: initialTab }, '');
    depthRef.current = 1;
  }, [isOpen, mode, activity?.id, isMasterSession]);

  React.useEffect(() => {
    if (!isOpen) return;
    const expectedId = activity?.id ?? null;
    const onPop = (e: PopStateEvent) => {
      if (depthRef.current > 0) depthRef.current -= 1;
      const st = e.state as { memo?: string; activityId?: string | null } | null;
      if (!st || st.memo !== 'activity-modal' || st.activityId !== expectedId) {
        onCloseRef.current();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isOpen, activity?.id]);

  // Explicit close (×, backdrop, delete-activity): unwind every modal entry
  // in one traversal — the popstate above then performs the real close.
  const requestClose = useCallback(() => {
    if (depthRef.current > 0) window.history.go(-depthRef.current);
    else onCloseRef.current();
  }, []);

  if (!isOpen) return null;

  // #808 acceptance: portal to body. The mobile create entry mounts inside the
  // dark MobileHeader — inline rendering inherits its white text (invisible on
  // the white panel) and keeps the dialog in the header's stacking context.
  // Same mechanics as Drawer (portal to body, modal tier).
  return createPortal(
    <div
      className="fixed inset-0 z-[var(--z-modal-details)] flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="activity-modal-title"
      data-testid="activity-details-modal"
    >
      {/* Backdrop — inert while a save is in flight (spec §2.1.7). */}
      <div
        data-testid="details-modal-backdrop"
        className="absolute inset-0 bg-black/30 backdrop-blur-sm max-md:backdrop-blur-none"
        onClick={() => {
          if (!saving) requestClose();
        }}
      />

      {mode === 'create' ? (
        <CreateActivityPanel
          defaults={createDefaults!}
          saving={saving}
          onSavingChange={setSaving}
          onClose={requestClose}
        />
      ) : (
        <ExistingActivityContent
          activity={activity!}
          mode={mode}
          isOpen={isOpen}
          onClose={requestClose}
          historyDepthRef={depthRef}
        />
      )}
    </div>,
    document.body,
  );
}

/**
 * Create mode — single tab with the slot-prefilled creation form. No record
 * hooks, no delete footer; close cross is hidden while saving (Modal hides
 * the button when onClose is undefined).
 *
 * GH #598: контейнер фикс-высоты h-[85dvh]; «Создать» рендерится в футере
 * Modal (вне скроллящегося тела, всегда видна). Мост — минимальный: вкладка
 * публикует canSave (onCanSaveChange, образец — onSavingChange) и регистрирует
 * submit (onSubmitRegister → ref, без подъёма состояния формы). <form> не
 * вводится — кнопка работает тем же кликом по submit, Enter-отправка не
 * заявлена.
 */
function CreateActivityPanel({
  defaults,
  saving,
  onSavingChange,
  onClose,
}: {
  defaults: CreateDefaults;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}) {
  const [canSave, setCanSave] = useState(false);
  const submitRef = useRef<(() => void) | null>(null);
  const handleSubmitRegister = useCallback((submit: () => void) => {
    submitRef.current = submit;
  }, []);

  return (
    <Modal
      title="Новое занятие"
      titleId="activity-modal-title"
      onClose={saving ? undefined : onClose}
      heightClass="h-[85dvh]"
      // #808: below md the modal is a fullscreen surface (spec «Модалка записи»).
      fullScreenOnMobile
      footer={
        <button
          type="button"
          data-testid="btn-create-activity"
          onClick={() => submitRef.current?.()}
          disabled={!canSave || saving}
          className="w-full rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed max-md:min-h-11 max-md:flex max-md:items-center max-md:justify-center"
          style={{ backgroundColor: 'var(--brand)' }}
        >
          Создать
        </button>
      }
      testId="activity-details-modal-container"
    >
      {/* #808: below md the tabs strip stacks on top of the panel (single
          column); at md+ the desktop side-by-side layout is unchanged. */}
      <div
        data-testid="activity-modal-layout"
        className="flex flex-col md:flex-row flex-1 min-h-0"
      >
        <TabNav
          tabs={[{ id: 'create', label: 'Создание занятия' }]}
          activeTab="create"
          onTabChange={() => {}}
          className="max-md:hidden"
        />
        <div
          data-testid="activity-details-modal-scroll-body"
          className="flex-1 flex flex-col overflow-y-auto min-h-0 overscroll-contain max-md:pb-11"
          style={{ backgroundColor: 'var(--white)' }}
        >
          <CreateActivityTab
            defaults={defaults}
            onSavingChange={onSavingChange}
            onSaved={onClose}
            onCanSaveChange={setCanSave}
            onSubmitRegister={handleSubmitRegister}
          />
        </div>
      </div>
    </Modal>
  );
}

/**
 * Edit/quickAdd mode — the previous modal body verbatim (hooks, tabs memo,
 * handlers, delete footer). Extracted so its hooks are conditional at the
 * COMPONENT level, which satisfies the Rules of Hooks.
 * GH #598: фикс-высота h-[85dvh] + владелец скролла — внутренний div ниже
 * (min-h-0 + overscroll-contain); футер удаления не меняется.
 */
function ExistingActivityContent({
  activity,
  mode,
  isOpen,
  onClose,
  historyDepthRef,
}: {
  activity: ScheduleAdminDTO;
  mode: 'edit' | 'quickAdd';
  isOpen: boolean;
  onClose: () => void;
  /** Shared modal-entry counter (the top component owns it) — tab pushes
   * increment it so the explicit close can unwind every entry. */
  historyDepthRef: React.MutableRefObject<number>;
}) {
  const { services, scheduleLocations, updateActivity, deleteActivityDeferred, setPendingActivityConfirm } = useScheduleData();
  const { showToast } = useUI();
  const location = scheduleLocations?.find((item) => item.id === activity.locationId);
  const [recordForm, setRecordForm] = useState<'quick' | 'standard' | null>(null);
  const currentRecordForm = recordForm ?? (location?.kind === 'art_point' ? 'quick' : 'standard');
  const [recordFormPickerOpen, setRecordFormPickerOpen] = useState(false);
  const recordFormTrigger = useRef<HTMLButtonElement>(null);
  // GH #809: the master's modal is READ-ONLY — «Настройка», «Записать» (new/
  // quick record), the delete footer and the profile jumps do not render;
  // the content is the master read feed (MasterRecordsFeed, both layouts).
  const { user: modalUser } = useAuth();
  const readOnly = modalUser?.role === 'master';
  // #808 (owner request 18.12): below md the strip is exactly three
  // always-fitting buttons — «Записи» / «Записать» / «Настройка»; the
  // per-record client tabs stay desktop-only (the mobile «Записи» list
  // opens a record instead).
  const { isMobile, isReady } = useIsMobile();
  const mobileStrip = isMobile && isReady;

  const [activeTab, setActiveTabState] = useState(
    mode === 'quickAdd' ? 'new-record' : readOnly ? 'records' : 'settings',
  );

  // Tab navigation writes history: a user tap PUSHES an entry (Back returns
  // to the previous screen); a programmatic jump (post-create/delete, the
  // mobile default) REPLACES — a consumed screen never sits in history.
  const navigateTab = useCallback(
    (tab: string, replace = false) => {
      setActiveTabState(tab);
      setRecordFormPickerOpen(false);
      const state = { memo: 'activity-modal', activityId: activity.id, mode, tab };
      if (replace) {
        window.history.replaceState(state, '');
      } else {
        historyDepthRef.current += 1;
        window.history.pushState(state, '');
      }
    },
    [activity.id, mode, historyDepthRef],
  );

  // Back inside the modal: an entry for the same activity restores its tab
  // (the top component's popstate handles the close on the entry before it).
  React.useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { memo?: string; activityId?: string; tab?: string } | null;
      if (st && st.memo === 'activity-modal' && st.activityId === activity.id && st.tab) {
        const tab = st.tab;
        setActiveTabState((prev) => (prev === tab ? prev : tab));
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [activity.id]);

  // Mobile open lands on «Записи» (the strip's first button — the record
  // list is the most frequent action on a card); desktop keeps «Настройка».
  // One-shot guard: applied once after the mobile matchMedia resolves; the
  // open entry is replaced (a settings screen was never shown).
  const mobileDefaultApplied = React.useRef(false);
  React.useEffect(() => {
    if (mode === 'edit' && mobileStrip && !mobileDefaultApplied.current && activeTab === 'settings') {
      mobileDefaultApplied.current = true;
      navigateTab('records', true);
    }
  }, [mobileStrip, mode, activeTab, navigateTab]);

  // Extract record ID from active tab (only for client tabs)
  const activeRecordId = activeTab.startsWith('client-')
    ? activeTab.replace('client-', '')
    : null;

  // Hook for record mutations (only when we have a record ID). Deletion is
  // NOT here — Addendum 13: ClientTab owns the record delete via the shared
  // useDeleteRecord hook + DeleteDialog and reports back via onDeleteRecord.
  const { createRecord } = useRecordMutations(activity.id, activeRecordId || '');

  // Tariffs of the activity's service — domain Service carries them (GH #142).
  const serviceTariffs = useMemo(
    () => services.find((s) => s.id === activity.serviceId)?.tariffs ?? [],
    [services, activity.serviceId],
  );

  // Own data — context records is now one server page; activity records need
  // the full set (#191). GH #140: point hook on ['records','activity',id].
  // GH #809: DISABLED for the master — his screens read ONLY the new master
  // contract (the feed fetches its own rows); the admin read address stays
  // out of his session entirely.
  const { data: activityRecords = [] } = useActivityRecords(activity.id, isOpen && !readOnly);

  // Paid totals for the whole list in ONE batched query («X из Y ₽» /
  // «Оплачено» chips on the record cards). Sorted ids — stable query key
  // regardless of the server's row order (ClientTab stats recipe).
  const activityRecordIds = useMemo(
    () => activityRecords.map((r) => r.id).sort(),
    [activityRecords],
  );
  const { data: paymentTotals } = usePaymentTotals(activityRecordIds);

  // GH #140 US-2: each record tab resolves its OWN client via useClient (inside
  // ClientLabelById) — no clients-list dependency. Every tab (not just the
  // active one) shows the resolved name+phone; shared ['client', id] dedupes
  // across tabs of the same client and with ClientQuickCard.
  const tabs: Tab[] = useMemo(() => {
    const settingsTab: Tab = { id: 'settings', label: 'Настройка' };
    const clientTabs: Tab[] = activityRecords.map((record) => {
      // #257: seats = len(visits) — anonymous seats are visits with
      // visitor_id = null; no separate counter field.
      const totalSeats = record.visits.length;
      return {
        id: `client-${record.id}`,
        label: (
          <div className="flex items-start justify-between w-full min-w-0">
            <ClientLabelById
              clientId={record.client_id ?? undefined}
              // GH #761: the «Записался онлайн» marker right after the name —
              // only records created through the site carry `source === "site"`.
              trailing={record.source === "site" ? <OnlineBookingIcon /> : undefined}
            />
            <div className="flex flex-col items-end shrink-0 ml-1">
              <span className="text-[10px] opacity-70">x{totalSeats}</span>
              {record.client_id && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose();
                    window.open(`/clients?clientId=${record.client_id}`, '_blank', 'noopener,noreferrer');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation();
                      onClose();
                      window.open(`/clients?clientId=${record.client_id}`, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  className="cursor-pointer hover:opacity-100 inline-flex"
                  title="Открыть профиль"
                  data-testid={`open-profile-${record.id}`}
                >
                  <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                </span>
              )}
            </div>
          </div>
        ),
      };
    });
    return [settingsTab, ...clientTabs];
  }, [activityRecords, onClose]);

  // The two fixed mobile strip buttons (owner decision 18.12, round 2):
  // «Записать» LEFT the strip — the new-record form opens from the pinned
  // «Новая запись» button at the bottom of the «Записи» screen.
  // GH #809: the master's strip is the single READ tab — «Настройка» does
  // not exist in his session.
  const mobileStripTabs: Tab[] = readOnly
    ? [{ id: 'records', label: 'Записи' }]
    : [
        { id: 'records', label: 'Записи' },
        { id: 'settings', label: 'Настройка' },
      ];

  // Delete activity handler (#286 D5/Task 5): routes into the SAME deferred
  // flow as the card (ensure-fresh → dry-run → enqueue / needs-confirm); the
  // modal closes immediately — the pending action survives unmount (app-level
  // provider). needs-confirm is handed to the context's pending-confirm state
  // (dialog renders at WeekView/DayView level). The flow's own undo/error
  // toasts surface the outcome; there is no «Активность удалена» toast.
  const handleDeleteActivity = useCallback(() => {
    deleteActivityDeferred(activity.id)
      .then((outcome) => {
        if (outcome.kind === 'needs-confirm') {
          setPendingActivityConfirm({
            activityId: activity.id,
            dependencies: outcome.dependencies,
            refetched: outcome.refetched,
          });
        }
      })
      .catch((err) => {
        showToast(parseApiError(err).message, 'error');
      });
    onClose();
  }, [activity.id, deleteActivityDeferred, setPendingActivityConfirm, showToast, onClose]);

  // Activity update callback for settings — payload is the context's
  // minutes-based update shape (GH #142).
  // GH #553: a resolved date-time patch (`start`) is the ONLY vocal
  // instant-patch — the activity may leave the open week (its card
  // "disappears" on the refetch), so the toast names the chosen date. Text
  // mirrors the create toast (service — formatDateRu date, time; info kind =
  // the showToast default). All other fields stay silent, and a rejection
  // stays silent too — the mutation's onError rolls the optimistic entry
  // back (no error toast exists for activity updates). The catch-guard
  // mirrors the context's own guard: a rejection never surfaces as
  // unhandled. The modal never closes on a patch outcome (gate B).
  const handleActivityUpdate = useCallback(
    (updates: Parameters<typeof updateActivity>[1]) => {
      updateActivity(activity.id, updates)
        .then(() => {
          if (updates.start == null) return;
          const { date, time } = parseLocalISO(updates.start);
          const serviceName = services.find((s) => s.id === activity.serviceId)?.name;
          showToast(`Сохранено: ${serviceName} — ${formatDateRu(date)}, ${time}`);
        })
        .catch(() => {});
    },
    [activity.id, activity.serviceId, services, updateActivity, showToast],
  );

  // Switch to new record tab
  const handleAddClick = useCallback(() => {
    navigateTab('new-record');
  }, [navigateTab]);  // New record submit handler — delegates to useRecordMutations hook.
  // GH #221/#414: the submit payload is a disjoint union — `picked` carries
  // the picked client_id (bind by id, resolve-or-create skipped); `unpicked`
  // carries the compact «+<код><нац.>» lifted by PhoneInput + name
  // (resolve-or-create path: reduction-equality сверка, create with the
  // compact).
  const handleNewRecordSubmit = useCallback(
    async (data: NewRecordSubmitData) => {
      try {
        await createRecord(data, serviceTariffs);
        showToast('Запись создана');
        navigateTab(mobileStrip ? 'records' : 'settings', true);
      } catch (err) {
        showToast(parseApiError(err).message, 'error');
      }
    },
    [createRecord, serviceTariffs, showToast, mobileStrip, navigateTab],
  );

  // Delete record handler — ClientTab owns the #285 deferred flow (shared
  // useDeleteRecord hook + DeleteDialog; DELETE commit + undo toast live in
  // the PendingActions pipeline) and calls back here at click time — right
  // after the dry-run/dialog step (spec D6). Keep today's post-delete
  // navigation only — no second delete.
  const handleDeleteRecord = useCallback((_recordId: string) => {
    navigateTab(mobileStrip ? 'records' : 'settings', true);
  }, [mobileStrip, navigateTab]);

  // Content renderer per active tab
  const renderContent = () => {
    // GH #809: the master's ONLY content — the read-only feed of his own
    // records (the admin tabs are unreachable: the navigation offers no
    // other tab, and a stale client-* history entry still lands here).
    if (readOnly) {
      return <MasterRecordsFeed activity={activity} />;
    }
    if (activeTab === 'records') {
      // Mobile «Записи» list — OWNER PICK: sketch variant 2 (18.12) + the
      // pinned «Новая запись» action at the bottom («Записать» left the
      // strip). Top: the activity's seat capacity; then record cards —
      // named visitors one per line with a person icon, else the client
      // line (the icon marks VISITOR lines); the record comment previews
      // without opening.
      const fillPct = activity.capacity > 0 ? Math.min(activity.occupied / activity.capacity, 1) : 0;
      return (
        <div className="flex flex-col" data-testid="records-list">
          <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}>
            <div className="text-xs mb-1.5" style={{ color: 'var(--ink-mid)' }}>
              {activity.capacity === 0 ? `Запись закрыта · ${activity.occupied}` : 'Места занятия'}
            </div>
            {activity.capacity > 0 && (
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--line)' }}>
                  <div className="h-full rounded-full" style={{ width: `${fillPct * 100}%`, backgroundColor: 'var(--brand)' }} />
                </div>
                <span className="text-xs font-semibold tabular-nums shrink-0" style={{ color: 'var(--ink-mid)' }}>
                  {activity.occupied}/{activity.capacity}
                </span>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2 p-3">
            {activityRecords.map((record) => (
              <RecordListRow
                key={record.id}
                record={record}
                paidTotal={paymentTotals?.[record.id]}
                onOpen={() => navigateTab(`client-${record.id}`)}
              />
            ))}
            {activityRecords.length === 0 && (
              <div className="px-4 py-6 text-sm text-center" style={{ color: 'var(--ink-light)' }}>
                Записей ещё нет
              </div>
            )}
          </div>
        </div>
      );
    }

    if (activeTab === 'new-record') {
      return (
        <>
          <div className="px-4 pt-3 text-sm text-ink-mid">
            Форма{' '}
            <div
              className="relative inline-block"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setRecordFormPickerOpen(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !recordFormPickerOpen) return;
                event.stopPropagation();
                setRecordFormPickerOpen(false);
                recordFormTrigger.current?.focus();
              }}
            >
              <button
                ref={recordFormTrigger}
                type="button"
                aria-expanded={recordFormPickerOpen}
                onClick={() => setRecordFormPickerOpen((open) => !open)}
                className="text-brand underline decoration-dashed underline-offset-4"
              >
                {currentRecordForm === 'quick' ? 'быстрой записи' : 'стандартной записи'}
              </button>
              {recordFormPickerOpen && (
                <div
                  role="group"
                  aria-label="Форма записи"
                  className="absolute left-0 top-full z-[var(--z-popover)] mt-1 min-w-max rounded-lg border border-line bg-white py-1 shadow-lg"
                >
                  {(['quick', 'standard'] as const).map((form) => (
                    <button
                      key={form}
                      type="button"
                      aria-pressed={currentRecordForm === form}
                      onClick={() => {
                        setRecordForm(form);
                        setRecordFormPickerOpen(false);
                        recordFormTrigger.current?.focus();
                      }}
                      className="block w-full px-3 py-2 text-left text-sm hover:bg-surface aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-brand max-md:min-h-11"
                    >
                      {form === 'quick' ? 'Быстрая запись' : 'Стандартная запись'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          {currentRecordForm === 'quick' ? (
            <QuickRecordForm
              activityId={activity.id}
              serviceTariffs={serviceTariffs}
              cashboxIds={location?.quick_record_cashbox_ids}
              onCreated={() => {
                showToast('Запись создана');
                navigateTab(mobileStrip ? 'records' : 'settings', true);
              }}
            />
          ) : (
            <NewRecordTab
              serviceTariffs={serviceTariffs}
              onSubmit={handleNewRecordSubmit}
              showToast={showToast}
            />
          )}
        </>
      );
    }

    if (activeTab === 'settings') {
      return <SettingsTab activity={activity} onUpdate={handleActivityUpdate} />;
    }

    // Client tab — mobile mounts the approved «рабочий экран» (sketch В3,
    // 18.12); desktop keeps the full ClientTab.
    const recordId = activeTab.replace('client-', '');
    const record = activityRecords.find((r) => r.id === recordId);
    if (!record) return null;

    if (mobileStrip) {
      return (
        <RecordMobileView
          recordId={recordId}
          activityId={activity.id}
          clientId={record.client_id ?? ''}
          onBackToRecords={() => window.history.back()}
          onOpenProfile={() => {
            // Desktop parity: close the modal, then open the profile in a new tab.
            onClose();
            window.open(`/clients?clientId=${record.client_id}`, '_blank', 'noopener,noreferrer');
          }}
          historyDepthRef={historyDepthRef}
          onDeleteRecord={handleDeleteRecord}
        />
      );
    }

    // GH #140 US-2: ClientTab owns its client resolution via useClient —
    // no client prop from a clients-list map.
    return (
      <ClientTab
        recordId={recordId}
        activityId={activity.id}
        clientId={record.client_id ?? ''}
        onDeleteRecord={handleDeleteRecord}
        onClose={onClose}
      />
    );
  };

  // Activity context header label — DTO carries date + time display caches.
  const contextLabel = activity.date
    ? formatActivityContext(new Date(activity.date + 'T' + activity.time + ':00'))
    : '';

  return (
    <Modal
      title={activity.serviceTitle || 'Мероприятие'}
      context={contextLabel}
      onClose={onClose}
      heightClass="h-[85dvh]"
      // #808: below md the modal is a fullscreen surface (spec «Модалка записи»).
      fullScreenOnMobile
      footer={
        /* Owner request 18.12: on the phone the activity delete lives ONLY
           on the «Настройка» tab — the «Записи»/new-record screens lose the
           red button (an easy mis-tap next to the list actions). Desktop
           keeps the footer on every tab, as before.
           GH #809: the master has NO delete footer at all (read-only). */
        (!readOnly && (!mobileStrip || activeTab === 'settings')) ? (
          <div data-testid="modal-footer">
            <button
              onClick={handleDeleteActivity}
              className="text-red-500 hover:text-red-600 transition-colors text-sm max-md:min-h-11 max-md:flex max-md:items-center"
              data-testid="btn-delete-activity"
            >
              Удалить активность
            </button>
          </div>
        ) : undefined
      }
      testId="activity-details-modal-container"
    >
      {/* #808: below md the tabs strip stacks on top of the panel (single
          column); at md+ the desktop side-by-side layout is unchanged. */}
      <div
        data-testid="activity-modal-layout"
        className="flex flex-col md:flex-row flex-1 min-h-0"
      >
        {/* Mobile: the fixed tab strip; a record opened from «Записи»
            keeps «Записи» highlighted (client-* tabs map onto it). Desktop:
            the per-record sidebar strip, unchanged. GH #809: the master's
            nav is the single READ tab on both layouts (no add button). */}
        <TabNav
          tabs={mobileStrip || readOnly ? mobileStripTabs : tabs}
          activeTab={mobileStrip && activeTab.startsWith('client-') ? 'records' : activeTab}
          onTabChange={navigateTab}
          onAddClick={readOnly || mobileStrip ? undefined : handleAddClick}
          fixedRow={mobileStrip}
        />
        <div
          data-testid="activity-details-modal-scroll-body"
          /* The 44px mobile bottom pad serves tabs without their own bottom
             bar (records/new-record). The record view carries its own footer
             («Удалить запись») — the pad would show as a dead strip under it
             (owner note 18.12). */
          className={`flex-1 flex flex-col overflow-y-auto min-h-0 overscroll-contain ${
            mobileStrip && activeTab.startsWith('client-') ? '' : 'max-md:pb-11'
          }`}
          style={{ backgroundColor: 'var(--white)' }}
        >
          {renderContent()}
        </div>
        {/* Pinned «Новая запись» — owner decision 18.12 (round 2): the
            creation entry lives at the bottom of the «Записи» screen (the
            strip keeps only «Записи» / «Настройка»). GH #809: NOT rendered
            for the master (read-only). */}
        {mobileStrip && activeTab === 'records' && !readOnly && (
          <div className="shrink-0 px-3 pt-2 pb-3 border-t" style={{ borderColor: 'var(--line)' }}>
            <button
              type="button"
              onClick={handleAddClick}
              data-testid="records-new-record-btn"
              className="w-full rounded-lg px-3 min-h-11 flex items-center justify-center text-sm font-medium text-white"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              Новая запись
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * One card of the mobile «Записи» list — owner pick: sketch variant 2
 * (18.12). Named visitors render one per line with a person icon (a
 * many-seats record grows tall — easy to spot on the phone); without
 * visitor names the card falls back to the client line (no icon — the
 * icon marks VISITOR lines, so client vs visitor is unmistakable). The
 * record comment previews without opening the card. Visitors resolve per
 * client via the shared visitors query — React Query dedupes rows of the
 * same client.
 *
 * Owner request 18.12 (round 9): the card carries the record's AGGREGATE
 * attendance status (`record.status` — the backend derives it from visits:
 * any visited → visited; all missed → missed; all cancelled → cancelled;
 * else waiting) and the payment state: cost = Σ effective visit prices,
 * paid — the batched payment-totals query. Fully paid → green «Оплачено»;
 * partial → amber «X из Y ₽»; nothing paid → muted «не оплачено»; a
 * zero-cost record shows no payment chip.
 */
function RecordListRow({
  record,
  paidTotal,
  onOpen,
}: {
  record: RecordResponse;
  paidTotal?: number;
  onOpen: () => void;
}) {
  const { data: visitors = [] } = useQuery({
    queryKey: qk.visitors(record.client_id ?? ''),
    queryFn: () => getClientVisitors(record.client_id!),
    enabled: !!record.client_id,
  });
  const visitorById = useMemo(() => new Map(visitors.map((v) => [v.id, v])), [visitors]);
  const namedVisitors = record.visits
    .map((visit) => (visit.visitor_id ? visitorById.get(visit.visitor_id) : null))
    .filter((v): v is NonNullable<typeof v> => Boolean(v));

  const cost = record.visits.reduce((sum, v) => sum + (v.custom_price ?? v.price), 0);
  let payChip: React.ReactNode = null;
  if (cost > 0) {
    if (!paidTotal) {
      // Real pill look (fill + outline) — plain text read as a label, not a
      // status (owner note 18.12).
      payChip = (
        <span className="rounded-full px-2 py-0.5 text-xs font-medium bg-gray-100 text-gray-600 border border-gray-300">
          не оплачено
        </span>
      );
    } else if (paidTotal >= cost) {
      payChip = (
        <span className="rounded-full px-2 py-0.5 text-xs font-medium bg-emerald-100 text-emerald-700">
          Оплачено
        </span>
      );
    } else {
      payChip = (
        <span className="rounded-full px-2 py-0.5 text-xs font-medium bg-amber-100 text-amber-700 tabular-nums">
          {paidTotal} из {cost} ₽
        </span>
      );
    }
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`records-list-item-${record.id}`}
      className="flex items-center gap-2 w-full px-3 py-2.5 text-left text-sm rounded-lg border transition-colors hover:bg-surface"
      style={{ borderColor: 'var(--line)' }}
    >
      <span className="flex flex-col min-w-0 flex-1">
        {namedVisitors.length > 0 ? (
          namedVisitors.map((visitor) => (
            <span key={visitor.id} className="flex items-center gap-1.5 py-0.5 min-w-0">
              <User size={12} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
              <span className="truncate">
                {visitor.name}
                {visitor.age != null ? `, ${visitor.age}` : ''}
              </span>
            </span>
          ))
        ) : (
          <span className="flex items-center gap-1.5 py-0.5 min-w-0">
            <ClientLabelById
              clientId={record.client_id ?? undefined}
              trailing={record.source === 'site' ? <OnlineBookingIcon /> : undefined}
            />
          </span>
        )}
        {record.comment && (
          <span className="text-xs mt-1 truncate" style={{ color: 'var(--ink-light)' }}>
            💬 {record.comment}
          </span>
        )}
      </span>
      {/* Status + payment pills — top-right (owner request 18.12), stacked
          so long «X из Y ₽» never squeezes the names. */}
      <span className="flex flex-col items-end gap-1 shrink-0">
        <StatusBadge status={safeStatus(record.status)} />
        {payChip}
        <span className="text-xs font-semibold" style={{ color: 'var(--ink-mid)' }}>
          x{record.visits.length}
        </span>
      </span>
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: 'var(--ink-light)' }}>
        <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
