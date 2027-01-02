'use client';

import { CERTIFICATE_METHOD, CertificateDebitForm, CertificatePaymentDelete, CertificatePaymentLabel, certificatePaidAmount, useCertificatePayments } from '@/app/components/shared/record/blocks/CertificatePayments';
import { TariffCombobox } from '@/app/components/shared/record/TariffCombobox';
import { VisitorSuggestions } from '@/app/components/shared/record/VisitorSuggestions';
import React, { useState, useCallback, useMemo, useEffect } from 'react';
import type { DependencyNode, RecordResponse, RecordView } from '@memo/api-client';
import { patchVisitor, ApiError } from '@memo/api-client';
import type { VisitStatus } from '@memo/domain';
import { ExternalLink, Trash2, User } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateEntities } from '@/lib/invalidate';
import { DeleteDialog } from '@/app/components/DeleteDialog';
import { StatusPicker } from '@/app/components/shared/StatusPicker';
import { safeStatus } from '@/app/lib/status-utils';
import { ClientLabelById } from './ClientLabelById';
import { useRecordData } from '@/hooks/useRecordData';
import { useRecordMutations } from '@/hooks/useRecordMutations';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';
import { useDeleteRecord } from '@/hooks/useDeleteRecord';
import { useActivity } from '@/hooks/useActivities';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { parseApiError, isNetworkError } from '@/app/lib/api/parseApiError';
import { formatRecordLabel } from '@/lib/utils';
import { formatDateRu } from '@/lib/datetime';

interface RecordMobileViewProps {
  recordId: string;
  activityId: string;
  /** The record's client — visitors resolve against it ('' for anonymous records). */
  clientId: string;
  /** Back to the «Записи» list (the strip «Записи» button does the same). */
  onBackToRecords: () => void;
  /** Jump to the client's page (new tab) — closes the modal, desktop parity. */
  onOpenProfile: () => void;
  /** Shared modal-entry counter — the visitor-editor entry counts too. */
  historyDepthRef: React.MutableRefObject<number>;
  onDeleteRecord: (id: string) => void;
}

// #850: a payment IS a cashbox income — saved rows read cashbox_name; the
// legacy method enum is gone from the display (the same contract constant
// as RecordPaymentsTable / RecordDetailsBody).
const LEGACY_CASHBOX_LABEL = 'Касса не указана';

/**
 * #808 (owner-approved sketch «Вариант 3 — рабочий экран», 18.12): the
 * MOBILE record view, built around the frequent actions — per-visitor
 * attendance toggles (no dive-in), one-tap payment marking, inline comment
 * edit — with the online-booking provenance as a prominent banner.
 *
 * Each visitor is their OWN card: name/age and tariff·price are read-only
 * there; the desktop StatusPicker (all four statuses) sits right on the
 * card (stopPropagation — never opens the editor); a tap on the rest of
 * the card opens the visitor edit sub-screen (name, age, tariff, price).
 * «+ посетитель» and record deletion are deliberately secondary. Desktop
 * keeps the full ClientTab; this view mounts only below md.
 */
export function RecordMobileView({ recordId, activityId, clientId, onBackToRecords, onOpenProfile, historyDepthRef, onDeleteRecord }: RecordMobileViewProps) {
  const { record, visitorsMap, tariffs, payments } = useRecordData(recordId, clientId);
  const certificateQuery = useCertificatePayments(recordId);
  const { data: certificatePayments } = certificateQuery;
  const { user } = useAuth();
  const certificatePaid = certificatePaidAmount(certificatePayments);
  const { updateRecord, addVisit, patchVisit, addPayment, refreshPayments, deleteVisitDeferred, deletePaymentDeferred, convertAnonymousVisit } =
    useRecordMutations(activityId, recordId);
  const { removeRecord, removeRecordResolved } = useDeleteRecord();
  const queryClient = useQueryClient();
  const { showToast } = useUI();
  const { data: activity } = useActivity(record?.activity_id ?? '');
  // #850: the payment form's cashbox options (active only). «Сбои и
  // восстановление»: the LOAD result itself is read — a failed load blocks
  // creation (the banner + retry below), a stale list does not.
  const { data: activeCashboxes, refetch: refetchCashboxes, isError: cashboxesLoadError } = useActiveCashboxes();

  // ── Local state ──────────────────────────────────────────────────────
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  // #850: the mobile form picks an ACTIVE cashbox (the same useActiveCashboxes
  // source as the desktop table) — the legacy method enum is gone from the
  // send path AND from the saved-row labels (cashbox_name + the legacy
  // fallback, the same read-side idiom as the desktop surfaces).
  const [payCashboxId, setPayCashboxId] = useState('');
  // Spec «Сбои и восстановление»: a LOAD failure of the active list blocks
  // creation (explainable error + «Повторить»), without hiding already saved
  // payments. Only a list with NO usable data blocks — a stale list (error
  // after a successful load) keeps working (the desktop branch contract).
  const cashboxesLoaded = activeCashboxes !== undefined;
  const cashboxLoadBlocked = cashboxesLoadError && !cashboxesLoaded;
  // Spec «Сбои и восстановление»: a payment POST that died at the transport
  // level has an UNKNOWN outcome — the payment may exist server-side. The
  // form resets (no blind-repeat POST), the payment list is refreshed, and
  // an explanatory banner offers the «Проверить ещё раз» verification.
  // Cleared by the verification click or any subsequent successful save.
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [addVisitorOpen, setAddVisitorOpen] = useState(false);
  const [selectedVisitorId, setSelectedVisitorId] = useState<string>();
  const [newVisitorName, setNewVisitorName] = useState('');
  const [newVisitorAge, setNewVisitorAge] = useState('');
  const [commentEditing, setCommentEditing] = useState(false);
  const [comment, setComment] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; deps: DependencyNode[] } | null>(null);

  useEffect(() => {
    if (record?.comment !== undefined) setComment(record.comment || '');
  }, [record?.comment]);

  // ── Visitor editor in browser history (owner request 18.12): opening the
  // editor pushes an entry; every close rides history.back() — the popstate
  // below flips the local state, so Back (button, gesture) leaves the editor
  // instead of leaving the page.
  const openEditor = useCallback(
    (visitId: string) => {
      setEditingVisitId(visitId);
      historyDepthRef.current += 1;
      window.history.pushState(
        { memo: 'activity-modal', activityId, tab: `client-${recordId}`, screen: 'visitor-edit', visitId },
        '',
      );
    },
    [activityId, recordId, historyDepthRef],
  );

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { screen?: string } | null;
      if (st?.screen !== 'visitor-edit') setEditingVisitId(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const visits = useMemo(() => record?.visits ?? [], [record]);
  const totalCost = useMemo(() => visits.reduce((sum, v) => sum + (v.custom_price ?? v.price), 0), [visits]);
  const totalPaid = useMemo(() => payments.reduce((sum, p) => sum + p.amount, 0), [payments]) + certificatePaid;
  const toPay = Math.max(0, totalCost - totalPaid);
  const allowCertificate = user?.role === 'admin' && record?.status !== 'cancelled' && !certificateQuery.isError && toPay > 0;
  const combinedPayments = [
    ...payments.map((row) => ({ kind: 'cash' as const, row })),
    ...(certificatePayments ?? []).map((row) => ({ kind: 'certificate' as const, row })),
  ].sort((a, b) => (a.kind === 'cash' ? a.row.created_at : a.row.operation_at)
    .localeCompare(b.kind === 'cash' ? b.row.created_at : b.row.operation_at));

  // ── Handlers ─────────────────────────────────────────────────────────

  // Attendance — the desktop StatusPicker (all four statuses), right on the
  // card, no dive-in (owner request 18.12: the binary toggle is out).
  const handleVisitStatus = useCallback(
    (visitId: string, status: VisitStatus) => {
      patchVisit(visitId, { status }).catch((err) => {
        showToast(parseApiError(err).message, 'error');
      });
    },
    [patchVisit, showToast],
  );

  const handleRemoveVisitor = useCallback(
    async (visitId: string) => {
      try {
        // The shared deferred flow: a clean visit cascades silently; a 409
        // (dependency tree) toasts the reason — the card stays. The editor
        // closes via history.back() so its entry unwinds with it.
        await deleteVisitDeferred(visitId);
        window.history.back();
      } catch (err) {
        showToast(parseApiError(err).message, 'error');
      }
    },
    [deleteVisitDeferred, showToast],
  );

  const handleDelete = useCallback(async () => {
    try {
      await removeRecord({ id: recordId } as RecordView);
      onDeleteRecord(recordId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.dependencies) {
        setDeleteTarget({ id: recordId, deps: err.dependencies });
        return;
      }
      showToast(parseApiError(err).message, 'error');
    }
  }, [removeRecord, recordId, onDeleteRecord, showToast]);

  const handleAddVisitor = useCallback(() => {
    const name = newVisitorName.trim();
    if (!name || !clientId) return;
    const firstTariff = tariffs[0];
    addVisit({
      client_id: clientId,
      name,
      visitor_id: selectedVisitorId,
      age: newVisitorAge.trim() === '' ? undefined : Number(newVisitorAge),
      tariff_id: firstTariff?.id ?? null,
      price: firstTariff?.price ?? 0,
    })
      .then(() => {
        setAddVisitorOpen(false);
        setNewVisitorName('');
        setSelectedVisitorId(undefined);
        setNewVisitorAge('');
      })
      .catch((err) => showToast(parseApiError(err).message, 'error'));
  }, [newVisitorName, newVisitorAge, selectedVisitorId, clientId, tariffs, addVisit, showToast]);

  const handleSubmitPayment = useCallback(() => {
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (!payCashboxId || payCashboxId === CERTIFICATE_METHOD) return; // no active cashbox — the select is the gate
    addPayment(amount, payCashboxId)
      .then(() => {
        setPayOpen(false);
        setPayAmount('');
        // Connectivity proven again — a stale unknown-outcome banner is obsolete.
        setUnknownOutcome(false);
        showToast('Оплата внесена');
      })
      .catch((err) => {
        // Transport-level failure (timeout / connection loss — the
        // isNetworkError classification; an ApiError never matches): the
        // server outcome is UNKNOWN — the payment may have gone through.
        // Spec «Сбои и восстановление»: never blind-repeat the POST — the
        // form resets, the payment list refreshes, the banner explains.
        if (isNetworkError(err)) {
          setUnknownOutcome(true);
          setPayOpen(false);
          setPayAmount('');
          void refreshPayments();
          return;
        }
        // Definite server response: the mapped message toasts and the form
        // keeps its typed state (the desktop branch contract).
        showToast(parseApiError(err).message, 'error');
      });
  }, [payAmount, payCashboxId, addPayment, showToast, refreshPayments]);

  // «Проверить ещё раз» — the unknown-outcome verification: refetch the
  // record's payment list (the refreshed list is then the truth) and
  // dismiss the banner.
  const handleVerifyPayments = useCallback(async () => {
    await refreshPayments();
    setUnknownOutcome(false);
  }, [refreshPayments]);

  // Wrong-method fix: payments are deletable right from the list. The shared
  // deferred flow IS the accidental-delete guard — the row vanishes at once,
  // but the toast keeps «Отменить» for the undo window before the API call.
  const handleDeletePayment = useCallback(
    (paymentId: string) => {
      deletePaymentDeferred(paymentId).catch((err) => {
        showToast(parseApiError(err).message, 'error');
      });
    },
    [deletePaymentDeferred, showToast],
  );

  const handleSaveComment = useCallback(() => {
    setCommentEditing(false);
    updateRecord(recordId, { comment }).catch(() => {
      showToast('Ошибка сохранения комментария', 'error');
    });
  }, [recordId, comment, updateRecord, showToast]);

  // ── Derived ──────────────────────────────────────────────────────────

  const visitRows = useMemo(
    () =>
      visits.map((visit) => {
        const visitor = visit.visitor_id ? visitorsMap.get(visit.visitor_id) : null;
        const tariff = tariffs.find((t) => t.id === visit.tariff_id);
        return {
          visit,
          name: visitor?.name ?? 'Аноним',
          anonymous: !visitor?.name,
          age: visitor?.age ?? null,
          tariffTitle: tariff?.title ?? 'Без тарифа',
          effectivePrice: visit.custom_price ?? visit.price,
        };
      }),
    [visits, visitorsMap, tariffs],
  );

  const online = record?.source === 'site';
  const editingVisit = visits.find((v) => v.id === editingVisitId) ?? null;
  const editingVisitor = editingVisit?.visitor_id ? visitorsMap.get(editingVisit.visitor_id) : null;

  // ── Sub-screen: visitor edit ─────────────────────────────────────────

  if (editingVisit) {
    return (
      <VisitorEditScreen
        key={editingVisit.id}
        visit={editingVisit}
        visitorName={editingVisitor?.name ?? ''}
        visitorAge={editingVisitor?.age ?? null}
        tariffs={tariffs}
        onClose={() => window.history.back()}
        onPatchVisitor={async (name, age) => {
          if (editingVisit.visitor_id) {
            await patchVisitor(editingVisit.visitor_id, { name, age: age === '' ? undefined : age });
          } else if (name) {
            await convertAnonymousVisit(editingVisit.id, name, age === '' ? null : age);
          }
          invalidateEntities(queryClient, ['visitors']);
        }}
        onPatchVisitMoney={async (tariffId, basePrice, customPrice) => {
          const baseChanged = tariffId !== editingVisit.tariff_id || basePrice !== editingVisit.price;
          await patchVisit(editingVisit.id, {
            ...(baseChanged ? { tariff_id: tariffId, price: basePrice } : {}),
            ...((customPrice ?? null) !== (editingVisit.custom_price ?? null) ? { custom_price: customPrice } : {}),
          });
        }}
        onRemove={handleRemoveVisitor}
      />
    );
  }

  // ── Main screen ──────────────────────────────────────────────────────

  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="record-mobile-view">
      {/* Header — whose record this is (owner request 18.12): the back link
          mirrors the visitor editor's «← Назад», the client line reuses the
          shared progressive label (name · phone, «…» while pending) plus the
          profile jump icon — desktop record-tab parity. */}
      <div className="shrink-0 px-3 pt-2 pb-2 space-y-3">
        <button
          type="button"
          onClick={onBackToRecords}
          className="text-sm inline-flex items-center py-0.5"
          style={{ color: 'var(--brand)' }}
          data-testid="record-back-to-records"
        >
          ← К записям
        </button>
        <div className="text-sm min-w-0">
        <ClientLabelById
          clientId={clientId || undefined}
          singleLine
          trailing={
            clientId ? (
              <button
                type="button"
                onClick={onOpenProfile}
                className="shrink-0 inline-flex items-center p-1 -m-1"
                style={{ color: 'var(--brand)' }}
                aria-label="Открыть страницу клиента"
                title="Открыть страницу клиента"
                data-testid="record-open-profile"
              >
                <ExternalLink size={14} />
              </button>
            ) : undefined
          }
        />
        </div>
      </div>

      {online && (
        <div className="px-4 py-2 flex items-center gap-2 shrink-0" style={{ backgroundColor: '#e2f0ea' }}>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold shrink-0" style={{ backgroundColor: 'var(--brand)', color: '#fff' }}>
            ОНЛАЙН
          </span>
          <span className="text-xs truncate" style={{ color: 'var(--brand)' }}>
            человек записался сам через сайт{record?.created_at ? ` · ${formatDateRu(record.created_at.slice(0, 10))}` : ''}
          </span>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-3 overscroll-contain">
        {/* Посетители — a card per visitor (owner-approved sketch В3) */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: 'var(--ink-light)' }}>
              Посетители ({visits.length})
            </span>
            {clientId && (
              <button
                type="button"
                onClick={() => setAddVisitorOpen((prev) => !prev)}
                className="text-xs"
                style={{ color: 'var(--brand)' }}
                data-testid="record-add-visitor-btn"
              >
                + посетитель
              </button>
            )}
          </div>

          {addVisitorOpen && clientId && (
            <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--line)' }}>
              <input
                type="text"
                placeholder="Имя"
                className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
                style={{ borderColor: 'var(--line)' }}
                value={newVisitorName}
                onChange={(e) => {
                  setNewVisitorName(e.target.value);
                  setSelectedVisitorId(undefined);
                }}
                data-testid="record-new-visitor-name"
              />
              <VisitorSuggestions
                visitors={visitorsMap}
                name={newVisitorName}
                selectedId={selectedVisitorId}
                usedIds={new Set(visits.map((visit) => visit.visitor_id))}
                onSelect={(id, visitor) => {
                  setSelectedVisitorId(id);
                  setNewVisitorName(visitor.name);
                  setNewVisitorAge(visitor.age?.toString() ?? '');
                }}
              />
              <input
                type="text"
                inputMode="numeric"
                placeholder="Возраст"
                className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
                style={{ borderColor: 'var(--line)' }}
                value={newVisitorAge}
                disabled={!!selectedVisitorId}
                onChange={(e) => setNewVisitorAge(e.target.value.replace(/[^\d]/g, ''))}
                data-testid="record-new-visitor-age"
              />
              <button
                type="button"
                onClick={handleAddVisitor}
                disabled={!newVisitorName.trim()}
                className="w-full rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-40 max-md:min-h-11"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                {selectedVisitorId ? 'Добавить выбранного' : 'Создать нового'}
              </button>
            </div>
          )}

          {visitRows.map(({ visit, name, anonymous, age, tariffTitle, effectivePrice }) => (
            <div
              key={visit.id}
              role="button"
              tabIndex={0}
              onClick={() => openEditor(visit.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') openEditor(visit.id);
              }}
              data-testid={`record-visitor-card-${visit.id}`}
              className="rounded-lg border p-3 cursor-pointer"
              style={{ borderColor: 'var(--line)' }}
            >
              <div className="flex items-start gap-2">
                <span className="flex flex-col min-w-0 flex-1">
                  {/* Same person-icon line as the «Записи» list — the icon
                      marks a VISITOR line there and here alike. */}
                  <span className="flex items-center gap-1.5 min-w-0">
                    <User size={12} className="shrink-0" style={{ color: 'var(--ink-light)' }} />
                    <span className={`text-sm truncate ${anonymous ? "text-ink-light" : ""}`}>
                      {name}
                      {age != null ? `, ${age}` : ''}
                    </span>
                  </span>
                  <span className="text-xs mt-0.5" style={{ color: 'var(--ink-light)' }}>
                    {tariffTitle} · {effectivePrice} ₽
                  </span>
                </span>
                {/* Desktop StatusPicker, sm/icon — the exact control the
                    desktop visits table uses per row. stopPropagation keeps a
                    tap on it from opening the editor. */}
                <span onClick={(e) => e.stopPropagation()} className="shrink-0">
                  <StatusPicker
                    value={safeStatus(visit.status)}
                    onChange={(s) => handleVisitStatus(visit.id, s)}
                    variant="icon"
                    size="sm"
                    testIdPrefix={`record-visit-status-${visit.id}`}
                  />
                </span>
              </div>
            </div>
          ))}
          {visits.length === 0 && (
            <div className="text-sm text-center py-3" style={{ color: 'var(--ink-light)' }}>
              Посетителей ещё нет
            </div>
          )}
        </div>

        {/* Оплата — payments with method + amount, one-tap marking */}
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)' }} data-testid="record-payments-section">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: 'var(--ink-light)' }}>
              Оплата
            </span>
            <span className="text-xs" style={{ color: 'var(--ink-mid)' }}>
              {totalPaid} ₽ из {totalCost} ₽
            </span>
          </div>
          {certificateQuery.isError && <button type="button" className="text-xs text-brand" onClick={() => void certificateQuery.refetch()}>Не удалось загрузить оплаты сертификатом. Повторить</button>}
          {combinedPayments.length > 0 && (
            <div className="flex flex-col gap-1 mb-2">
              {combinedPayments.map((item) => item.kind === 'certificate' ? (
                <div key={`certificate-${item.row.debit_id}`} className="flex items-center justify-between gap-2 text-sm" data-testid={`certificate-payment-${item.row.debit_id}`}>
                  <div className="min-w-0 flex-1">
                    <CertificatePaymentLabel row={item.row} />
                    <span className="text-xs text-ink-light">{formatDateRu(item.row.operation_at.slice(0, 10))}</span>
                  </div>
                  <span className={`shrink-0 font-semibold ${item.row.reversed ? 'line-through text-ink-light' : ''}`}>{item.row.amount_rub} ₽</span>
                  <CertificatePaymentDelete row={item.row} recordId={recordId} mobile />
                </div>
              ) : (
                <div key={item.row.id} className="flex items-center justify-between text-sm">
                  <span className="truncate">
                    {item.row.cashbox_name ?? LEGACY_CASHBOX_LABEL}
                    {item.row.created_at ? ` · ${formatDateRu(item.row.created_at.slice(0, 10))}` : ''}
                  </span>
                  <span className="flex items-center gap-1 shrink-0 ml-2">
                    <span className="font-semibold">{item.row.amount} ₽</span>
                    <button
                      type="button"
                      aria-label="Удалить платёж"
                      data-testid={`record-payment-delete-${item.row.id}`}
                      onClick={() => handleDeletePayment(item.row.id)}
                      className="p-2 -m-1 flex items-center transition-colors"
                      style={{ color: 'var(--ink-light)' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
          {payOpen ? (
            <div className="space-y-2">
              {payCashboxId !== CERTIFICATE_METHOD && <input
                type="text"
                inputMode="numeric"
                placeholder="Сумма"
                className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
                style={{ borderColor: 'var(--line)' }}
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value.replace(/[^\d]/g, ''))}
                data-testid="record-payment-amount"
              />}
              <select
                className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
                style={{ borderColor: 'var(--line)' }}
                value={payCashboxId}
                onChange={(e) => setPayCashboxId(e.target.value)}
                data-testid="record-payment-cashbox"
              >
                <option value="" disabled={payCashboxId !== ''}>Касса не указана</option>
                {(activeCashboxes ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
                {allowCertificate && <option value={CERTIFICATE_METHOD}>Сертификат</option>}
              </select>
              {payCashboxId === CERTIFICATE_METHOD ? (
                <CertificateDebitForm recordId={recordId} due={record?.status === 'cancelled' ? 0 : toPay} onClose={() => setPayOpen(false)} />
              ) : <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleSubmitPayment}
                  className="flex-1 rounded-lg px-3 py-2 text-sm font-medium text-white max-md:min-h-11"
                  style={{ backgroundColor: 'var(--brand)' }}
                  data-testid="record-payment-submit"
                >
                  Внести оплату
                </button>
                <button
                  type="button"
                  onClick={() => setPayOpen(false)}
                  className="text-sm shrink-0"
                  style={{ color: 'var(--ink-light)' }}
                >
                  отмена
                </button>
              </div>}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPayAmount(toPay > 0 ? String(toPay) : '');
                setPayCashboxId(activeCashboxes?.[0]?.id ?? (allowCertificate ? CERTIFICATE_METHOD : ''));
                setPayOpen(true);
              }}
              // Spec «Сбои и восстановление»: a failed active-list load
              // blocks creation (the banner below explains + retries);
              // already saved payments stay fully visible.
              disabled={cashboxLoadBlocked && !allowCertificate}
              className="w-full py-2.5 rounded-lg text-sm font-medium text-white max-md:min-h-11 disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'var(--brand)' }}
              data-testid="record-mark-paid-btn"
            >
              Отметить оплату
            </button>
          )}

          {/* Spec «Сбои и восстановление»: the active-cashbox LOAD failed —
              the form is blocked with an explainable message + «Повторить»
              refetch; already saved payments stay visible above. */}
          {cashboxLoadBlocked && (
            <div
              className="mt-2 px-3 py-2 rounded-lg border text-xs flex items-center gap-2"
              style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)' }}
              data-testid="payments-cashbox-load-error"
            >
              <span>Не удалось загрузить кассы — новая оплата недоступна.</span>
              <button
                onClick={() => void refetchCashboxes()}
                className="text-brand hover:underline transition-colors"
                data-testid="payments-cashbox-retry"
              >
                Повторить
              </button>
            </div>
          )}

          {/* Spec «Сбои и восстановление»: the payment POST died at the
              transport level — the outcome is unknown, the payment may have
              gone through. The form was reset (no blind-repeat POST); the
              banner offers list verification instead. */}
          {unknownOutcome && (
            <div
              className="mt-2 px-3 py-2 rounded-lg border text-xs flex items-center gap-2"
              style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)' }}
              data-testid="payments-unknown-outcome"
            >
              <span>Не удалось подтвердить создание оплаты — проверьте список платежей: платёж мог пройти.</span>
              <button
                onClick={() => void handleVerifyPayments()}
                className="text-brand hover:underline transition-colors"
                data-testid="payments-verify-again"
              >
                Проверить ещё раз
              </button>
            </div>
          )}
        </div>

        {/* Комментарий — inline edit */}
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--line)' }} data-testid="record-comment-section">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: 'var(--ink-light)' }}>
              Комментарий
            </span>
            {!commentEditing && (
              <button
                type="button"
                onClick={() => setCommentEditing(true)}
                className="text-xs"
                style={{ color: 'var(--brand)' }}
              >
                правка
              </button>
            )}
          </div>
          {commentEditing ? (
            <div className="space-y-2">
              <textarea
                className="w-full rounded-lg border px-3 py-2 text-sm min-h-16"
                style={{ borderColor: 'var(--line)' }}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                data-testid="record-comment-input"
              />
              <button
                type="button"
                onClick={handleSaveComment}
                className="text-sm font-medium"
                style={{ color: 'var(--brand)' }}
              >
                Готово
              </button>
            </div>
          ) : (
            <div className="text-sm" style={{ color: comment ? undefined : 'var(--ink-light)' }}>
              {comment || 'Комментария нет'}
            </div>
          )}
        </div>
      </div>

      {/* Footer — the record delete styled like the activity delete: a red
          footer button (owner request 18.12). Accidental taps stay covered
          by the deferred flow (undo toast / dependency dialog). */}
      <div className="shrink-0 border-t px-4 py-3" style={{ borderColor: 'var(--line)' }}>
        <button
          onClick={() => void handleDelete()}
          className="text-red-500 hover:text-red-600 transition-colors text-sm max-md:min-h-11 max-md:flex max-md:items-center"
          data-testid="record-delete-btn"
        >
          Удалить запись
        </button>
      </div>

      {deleteTarget && (
        <DeleteDialog
          entityName={formatRecordLabel(activity?.start)}
          entityType="record"
          entityId={deleteTarget.id}
          dependencies={deleteTarget.deps}
          onResolve={async (_id, resolutions) => {
            void removeRecordResolved({ id: deleteTarget.id } as RecordView, resolutions, deleteTarget.deps);
          }}
          onArchive={async () => { /* records have no archive flow — never Mode B */ }}
          onDone={() => {
            setDeleteTarget(null);
            onDeleteRecord(recordId);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

// ─── Visitor edit sub-screen (opens on a card tap) ───────────────────────

interface VisitorEditScreenProps {
  visit: RecordResponse['visits'][number];
  visitorName: string;
  visitorAge: number | null;
  tariffs: Array<{ id: string; title: string; price: number }>;
  onClose: () => void;
  /** Persists name + age (patches the visitor, or names an anonymous seat). */
  onPatchVisitor: (name: string, age: number | '') => Promise<void>;
  /** Persists the tariff switch / a corrected custom price. */
  onPatchVisitMoney: (tariffId: string | null, basePrice: number, customPrice: number | null) => Promise<void>;
  onRemove: (visitId: string) => Promise<void>;
}

function VisitorEditScreen({ visit, visitorName, visitorAge, tariffs, onClose, onPatchVisitor, onPatchVisitMoney, onRemove }: VisitorEditScreenProps) {
  const { showToast } = useUI();
  const [name, setName] = useState(visitorName);
  const [age, setAge] = useState(visitorAge != null ? String(visitorAge) : '');
  const [tariffId, setTariffId] = useState<string | null>(visit.tariff_id ?? null);
  const [customPrice, setCustomPrice] = useState<string | null>(visit.custom_price == null ? null : String(visit.custom_price));
  const [basePrice, setBasePrice] = useState(visit.price);
  const [customEdited, setCustomEdited] = useState(false);

  const handleSave = useCallback(async () => {
    const value = customPrice == null || customPrice === '' ? null : Number(customPrice);
    if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)) {
      showToast('Проверьте стоимость клиента', 'error');
      return;
    }
    try {
      await onPatchVisitor(name.trim(), age === '' ? '' : Number(age));
      await onPatchVisitMoney(tariffId, basePrice, customEdited && value === basePrice ? null : value);
      showToast('Сохранено');
      onClose();
    } catch (err) {
      showToast(parseApiError(err).message, 'error');
    }
  }, [onPatchVisitor, onPatchVisitMoney, name, age, tariffId, customPrice, basePrice, customEdited, showToast, onClose]);

  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="visitor-edit-screen">
      <div className="shrink-0 px-3 pt-2">
        <button
          type="button"
          onClick={onClose}
          className="text-sm"
          style={{ color: 'var(--brand)' }}
          data-testid="visitor-edit-back"
        >
          ← К клиенту
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-3 overscroll-contain">
        <div>
          <label className="text-xs font-medium text-ink-mid block mb-1">Имя</label>
          <input
            type="text"
            className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
            style={{ borderColor: 'var(--line)' }}
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="visitor-edit-name"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-ink-mid block mb-1">Возраст</label>
          <input
            type="text"
            inputMode="numeric"
            className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
            style={{ borderColor: 'var(--line)' }}
            value={age}
            placeholder="Взр."
            onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, ''))}
            data-testid="visitor-edit-age"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-ink-mid block mb-1">Тариф</label>
          <TariffCombobox
            tariffId={tariffId}
            price={basePrice}
            tariffs={tariffs}
            onChange={(id, amount) => { setTariffId(id); setBasePrice(amount); }}
            testId="visitor-edit-tariff"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-ink-mid block mb-1">Стоимость</label>
          <input
            type="text"
            inputMode="numeric"
            className="w-full rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
            style={{ borderColor: 'var(--line)' }}
            value={customPrice ?? String(basePrice)}
            onChange={(e) => { setCustomEdited(true); setCustomPrice(e.target.value.replace(/[^\d]/g, '')); }}
            onBlur={() => { if (customEdited && (customPrice === '' || (customPrice !== null && Number(customPrice) === basePrice))) setCustomPrice(null); }}
            data-testid="visitor-edit-price"
          />
        </div>
        <div className="flex items-center gap-1.5 text-xs pt-1" style={{ color: 'var(--ink-light)' }}>
          <User size={12} className="shrink-0" />
          <span>статус посещения меняется на карточке, не здесь</span>
        </div>
      </div>
      <div className="p-3 space-y-2 shrink-0 border-t" style={{ borderColor: 'var(--line)' }}>
        <button
          type="button"
          onClick={() => void handleSave()}
          className="w-full rounded-lg px-3 py-2 text-sm font-medium text-white max-md:min-h-11"
          style={{ backgroundColor: 'var(--brand)' }}
          data-testid="visitor-edit-save"
        >
          Сохранить
        </button>
        <button
          type="button"
          onClick={() => void onRemove(visit.id)}
          className="text-xs mx-auto block py-1"
          style={{ color: 'var(--ink-light)' }}
          data-testid="visitor-edit-remove"
        >
          Убрать посетителя из записи
        </button>
      </div>
    </div>
  );
}
