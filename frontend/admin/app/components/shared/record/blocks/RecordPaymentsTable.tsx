'use client';

import { useState, useCallback, useMemo } from 'react';
import Link from 'next/link';
import type { PaymentResponse, CertificatePayment } from '@memo/api-client';
import { useUI } from '@/contexts/UIContext';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveCashboxes } from '@/hooks/useActiveCashboxes';
import { parseApiError, isNetworkError } from '@/app/lib/api/parseApiError';
import { RecordTable, type Column } from '@/app/components/shared/record/RecordTable';
import { CERTIFICATE_METHOD, CertificateDebitForm, CertificatePaymentDelete, CertificatePaymentLabel, certificatePaidAmount, useCertificatePayments } from './CertificatePayments';
import { InlineEditCell } from '../InlineEditCell';
import { InlineEditRow } from '../InlineEditRow';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface PaymentRow {
  id: string | null;
  /** Transient UUID for React key. Stripped before API send. */
  clientId: string;
  amount: number;
  /** #850: the assigned cashbox — both null on a legacy payment. */
  cashbox_id: string | null;
  cashbox_name: string | null;
  created_at: string;
}

interface PaymentFormState {
  amount: number;
  /** The active-cashbox id picked in the form; null = nothing picked yet. */
  cashbox_id: string | null;
  created_at: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

let _idCounter = 0;
function transientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tid-${++_idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Format a Date as a LOCAL datetime-local string: "YYYY-MM-DDTHH:mm".
 * Uses local date components (not UTC) so the value matches what the user
 * sees in their timezone when used with <input type="datetime-local">.
 */
function formatLocalDatetime(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${h}:${min}`;
}

/**
 * Convert a datetime-local value ("YYYY-MM-DDTHH:mm", local time) to an
 * ISO 8601 string with seconds ("YYYY-MM-DDTHH:mm:00") suitable for the
 * backend's Pydantic datetime parser. No timezone conversion — the local
 * time is preserved as-is (naive datetime).
 */
function localDatetimeToISO(localDT: string): string {
  return localDT.length === 16 ? `${localDT}:00` : localDT;
}

/** #850: a payment IS a cashbox income — the row reads cashbox_name; the
 * legacy method enum is gone (the read-side bridge stays in the contract,
 * the admin form never sends it). */
const LEGACY_CASHBOX_LABEL = 'Касса не указана';

function paymentResponseToRow(payment: PaymentResponse): PaymentRow {
  return {
    id: payment.id,
    clientId: transientId(),
    amount: payment.amount,
    cashbox_id: payment.cashbox_id,
    cashbox_name: payment.cashbox_name,
    created_at: payment.created_at,
  };
}

function makeEmptyPaymentRow(defaultAmount: number = 0, defaultCashboxId: string | null = null): PaymentRow {
  return {
    id: null,
    clientId: transientId(),
    amount: defaultAmount > 0 ? defaultAmount : 0,
    cashbox_id: defaultCashboxId,
    cashbox_name: null,
    created_at: formatLocalDatetime(new Date()),
  };
}

function pickFormData(row: PaymentRow): PaymentFormState {
  return {
    amount: row.amount,
    cashbox_id: row.cashbox_id,
    created_at: row.created_at,
  };
}

/**
 * Codes whose failure means the CHOSEN cashbox is stale/unavailable — the
 * select's previous value is the answer (422 CASHBOX_UNAVAILABLE /
 * CASHBOX_REQUIRED, 404 CASHBOX_NOT_FOUND). The active list is refetched so
 * the just-archived option disappears; on saved rows the props-driven select
 * shows the previous value again (nothing was written to the cache). The 409
 * PAYMENT_SERVICE_UNAVAILABLE is NOT in this set: the record's service link
 * is broken — the form keeps its state (spec «Сбои и восстановление»).
 */
const CASHBOX_STALE_CODES = new Set(['CASHBOX_UNAVAILABLE', 'CASHBOX_REQUIRED', 'CASHBOX_NOT_FOUND']);

// ── Column definitions ────────────────────────────────────────────────────────

const PAYMENT_COLUMNS: Column[] = [
  { key: 'date', label: 'Дата', width: 'w-[90px] md:w-[168px] shrink-0' },
  { key: 'cashbox', label: 'Способ оплаты', width: 'flex-1 min-w-[76px] md:min-w-[100px]', align: 'center' },
  { key: 'amount', label: 'Сумма', width: 'w-20 shrink-0', align: 'right' },
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface RecordPaymentsTableProps {
  payments: PaymentResponse[];
  recordId?: string;
  certificatePaid?: number;
  certificateDebitDisabled?: boolean;
  isReadOnly?: boolean;
  /** Pre-fill amount when opening the add form (e.g. "К оплате" from RecordSummary) */
  defaultAmount?: number;
  /** POST new payment (cashbox_id is REQUIRED — #850). Returns saved PaymentResponse. */
  onAddPayment: (amount: number, cashboxId: string, date: string) => Promise<PaymentResponse>;
  /** PATCH existing payment (amount / cashbox_id — never both sources). Returns updated PaymentResponse. */
  onPatchPayment: (paymentId: string, data: { amount?: number; cashbox_id?: string }) => Promise<PaymentResponse>;
  /** DELETE existing payment. */
  onDeletePayment: (paymentId: string) => Promise<void>;
  /**
   * #850 «Сбои и восстановление»: refresh the record's payment list
   * (invalidate + refetch). Two readers: the automatic refresh after an
   * unknown-outcome POST failure (timeout / connection loss — the payment
   * may have gone through), and the «Проверить ещё раз» affordance.
   */
  onRefreshPayments?: () => Promise<unknown> | void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function RecordPaymentsTable(props: RecordPaymentsTableProps) {
  return props.recordId ? <WithCertificatePayments {...props} recordId={props.recordId} /> : <PaymentsTable {...props} />;
}

function WithCertificatePayments(props: RecordPaymentsTableProps & { recordId: string }) {
  const query = useCertificatePayments(props.recordId);
  return <PaymentsTable {...props}
    certificateRows={query.data ?? []}
    certificatePaid={query.data ? certificatePaidAmount(query.data) : props.certificatePaid}
    certificateQueryError={query.isError}
    refetchCertificatePayments={query.refetch} />;
}

function PaymentsTable({
  payments,
  recordId,
  certificatePaid = 0,
  certificateDebitDisabled,
  isReadOnly,
  defaultAmount = 0,
  onAddPayment,
  onPatchPayment,
  onDeletePayment,
  onRefreshPayments,
  certificateRows = [], certificateQueryError, refetchCertificatePayments,
}: RecordPaymentsTableProps & { certificateRows?: CertificatePayment[]; certificateQueryError?: boolean; refetchCertificatePayments?: () => unknown }) {
  const { showToast } = useUI();
  const { user } = useAuth();
  // US-7 role branch: the empty-active-list message differs — an admin gets
  // the «Создать кассу» link, a master the «Обратитесь к администратору»
  // text (the same user?.role === 'master' read as the record views).
  const isMaster = user?.role === 'master';
  const {
    data: activeCashboxes,
    refetch: refetchCashboxes,
    isError: cashboxesLoadError,
  } = useActiveCashboxes();

  // ── Row state (#127 Task 6) ────────────────────────────────────────────
  // Single source of truth = the `payments` prop (cache-backed after Task 4).
  // Drafts (id === null) live in a separate useState so they're not clobbered
  // by an effect-driven re-sync (Bug #3 "row disappears").
  const savedRows = useMemo<PaymentRow[]>(
    () => payments.map(paymentResponseToRow),
    [payments],
  );

  // Drafts also include "pending saved" rows (id !== null) that were just
  // added — kept here with the user's submitted values until the cache catches
  // up and the useMemo produces the same id from props. This is the
  // "preserve submitted values behavior" window.
  const [drafts, setDrafts] = useState<PaymentRow[]>([]);
  const [certificateOpen, setCertificateOpen] = useState(false);
  const allowCertificate = Boolean(recordId && user?.role === 'admin' && !isReadOnly && !certificateDebitDisabled && !certificateQueryError && defaultAmount > 0);

  // ── Active-cashbox state (US-7) ────────────────────────────────────────
  const cashboxesLoaded = activeCashboxes !== undefined;
  const firstActiveCashboxId = activeCashboxes?.[0]?.id ?? null;
  // Spec US-7: no active cashboxes → the new-payment form is BLOCKED (already
  // saved payments stay visible); admin gets the «Создать кассу» link, master
  // the message. While the list is still loading the form stays available.
  // NOT gated on isReadOnly (#850 e2e US-7): the master's only live payments
  // surface is the read-only record card — the spec's «мастер — сообщение
  // "Обратитесь к администратору"» must reach it there. The banner is
  // informational; the mutational parts (totals row, add button) stay behind
  // their own !isReadOnly gates below.
  const creationBlocked = cashboxesLoaded && activeCashboxes.length === 0;
  // Spec «Сбои и восстановление»: a LOAD failure of the active list blocks
  // creation too (explainable error + «Повторить»), without hiding already
  // saved payments. Only a list with NO usable data blocks — a stale list
  // (error after a successful load) keeps working; its staleness is handled
  // by the POST-time CASHBOX_STALE_CODES branch.
  const cashboxLoadBlocked = !isReadOnly && cashboxesLoadError && !cashboxesLoaded;

  // ── Unknown-outcome state (spec «Сбои и восстановление») ───────────────
  // A payment POST that died at the transport level has an UNKNOWN outcome:
  // the payment may exist server-side. The form is reset (the draft row is
  // removed — no clickable submit left to blind-repeat the POST), the
  // payment list is refreshed, and an explanatory banner offers the
  // «Проверить ещё раз» verification. Cleared by the verification click or
  // by any subsequent successful save.
  const [unknownOutcome, setUnknownOutcome] = useState(false);

  // ── Row mutations ─────────────────────────────────────────────────────────

  /** Add a new empty draft row (id === null), prefilled with the first active cashbox. */
  const handleAddClick = useCallback(() => {
    if (allowCertificate && !firstActiveCashboxId) {
      setCertificateOpen(true);
    } else {
      setDrafts((prev) => [...prev, makeEmptyPaymentRow(defaultAmount, firstActiveCashboxId)]);
    }
  }, [defaultAmount, firstActiveCashboxId, allowCertificate]);

  /** Remove a new (unsaved) draft row from the array — no API call. */
  const handleRemove = useCallback((row: PaymentRow) => {
    setDrafts((prev) => prev.filter((r) => r !== row));
  }, []);

  /**
   * DELETE a saved payment. The cache is mutated optimistically by the parent
   * (Task 4) — `savedRows` will re-derive from the updated `payments` prop.
   * We do NOT locally filter saved rows: this component trusts the prop
   * as the single source of truth.
   */
  const handleDeleteRow = useCallback(async (id: string) => {
    await onDeletePayment(id);
  }, [onDeletePayment]);

  /**
   * Inline cashbox change on a SAVED row (a legacy payment's assign or an
   * ordinary re-point). PATCH {cashbox_id}; on failure the toast carries the
   * parseApiError message and the cache stays untouched — the props-driven
   * select shows the previous value again (the revert). The stale-cashbox
   * codes additionally refetch the active list so the just-archived option
   * disappears (the 409 keeps the form as-is — nothing to revert).
   */
  const patchCashbox = useCallback(
    (paymentId: string, cashboxId: string) => {
      onPatchPayment(paymentId, { cashbox_id: cashboxId }).catch((err) => {
        const parsed = parseApiError(err);
        showToast(parsed.message, 'error');
        if (CASHBOX_STALE_CODES.has(parsed.code ?? '')) {
          void refetchCashboxes();
        }
      });
    },
    [onPatchPayment, showToast, refetchCashboxes],
  );

  /**
   * POST a new payment. Returns saved row, or undefined if a guard/error
   * blocked. `row` is the draft the form belongs to — the unknown-outcome
   * branch removes exactly that draft (the form resets).
   */
  const handleAdd = useCallback(async (data: PaymentFormState, row: PaymentRow): Promise<PaymentRow | undefined> => {
    if (data.amount <= 0) {
      showToast('Сумма должна быть больше 0', 'error');
      // Return undefined — InlineEditRow.triggerSave checks `if (saved)` and
      // skips onSaved, so the row keeps its original clientId and stays editable.
      return undefined;
    }
    if (data.cashbox_id === CERTIFICATE_METHOD) return undefined;
    if (!data.cashbox_id) {
      // A payment without a cashbox is not a valid POST body (#850 — the
      // contract's «ровно одно из cashbox_id/method»; the form never sends
      // the legacy method). Mirrors the amount guard: the row stays editable.
      showToast('Выберите кассу', 'error');
      return undefined;
    }
    // Convert datetime-local value (local "YYYY-MM-DDTHH:mm") to ISO 8601 with seconds
    const isoDate = localDatetimeToISO(data.created_at);
    try {
      const saved = await onAddPayment(data.amount, data.cashbox_id, isoDate);
      const savedRow = paymentResponseToRow(saved);
      // Connectivity proven again — a stale unknown-outcome banner is obsolete.
      setUnknownOutcome(false);
      // Preserve submitted values — the server response may have a different created_at.
      return { ...savedRow, amount: data.amount, cashbox_id: data.cashbox_id };
    } catch (err) {
      // Transport-level failure (timeout / connection loss — GH #330's
      // isNetworkError classification; an ApiError never matches): the server
      // outcome is UNKNOWN — the payment may have gone through. Spec
      // «Сбои и восстановление»: never blind-repeat the POST. The draft row
      // is removed (the form resets — no clickable submit left behind), the
      // payment list is refreshed, and the banner offers verification.
      if (isNetworkError(err)) {
        setUnknownOutcome(true);
        setDrafts((prev) => prev.filter((r) => r !== row));
        void onRefreshPayments?.();
        return undefined;
      }
      // Definite server response: same channel as the guards above — the
      // toast carries the mapped message (CODE_DEFAULTS mirrors
      // backend/src/errors.py) and the row stays editable with its typed
      // state. 422/404 stale-cashbox codes additionally refresh the active
      // list; the 409 PAYMENT_SERVICE_UNAVAILABLE keeps everything as typed.
      const parsed = parseApiError(err);
      showToast(parsed.message, 'error');
      if (CASHBOX_STALE_CODES.has(parsed.code ?? '')) {
        void refetchCashboxes();
      }
      return undefined;
    }
  }, [onAddPayment, showToast, refetchCashboxes, onRefreshPayments]);

  /** PATCH an existing payment (row-level path). Returns updated row. */
  const handleUpdate = useCallback(async (id: string, data: PaymentFormState): Promise<PaymentRow> => {
    const updated = await onPatchPayment(id, {
      amount: data.amount,
      cashbox_id: data.cashbox_id ?? undefined,
    });
    return paymentResponseToRow(updated);
  }, [onPatchPayment]);

  /**
   * Called by InlineEditRow after a successful new-row save. Replaces the
   * unsaved draft with a saved row in the drafts array, preserving the
   * submitted values. Once the cache catches up and `savedRows` produces the
   * same id, the pending entry is dropped from the rendered list (deduped
   * by id below).
   */
  const handleSaved = useCallback((oldRow: PaymentRow, savedRow: PaymentRow) => {
    setDrafts((prev) => prev.map((r) => (r === oldRow ? savedRow : r)));
  }, []);

  /**
   * «Проверить ещё раз» — the unknown-outcome verification: refetch the
   * record's payment list (the refreshed list above is then the truth) and
   * dismiss the banner.
   */
  const handleVerifyPayments = useCallback(async () => {
    await onRefreshPayments?.();
    setUnknownOutcome(false);
  }, [onRefreshPayments]);

  // ── Render list ─────────────────────────────────────────────────────────
  // Saved rows are the canonical source. Drafts (id === null) are appended.
  // "Pending saved" drafts (id !== null) are appended only if not already
  // covered by savedRows (cache hasn't caught up yet).
  const displayedRows = useMemo(() => {
    const savedIds = new Set(savedRows.map((r) => r.id));
    const newDrafts: PaymentRow[] = [];
    const pendingSaved: PaymentRow[] = [];
    for (const d of drafts) {
      if (d.id === null) {
        newDrafts.push(d);
      } else if (!savedIds.has(d.id)) {
        pendingSaved.push(d);
      }
    }
    return [...savedRows, ...pendingSaved, ...newDrafts];
  }, [savedRows, drafts]);

  // ── Derived ──────────────────────────────────────────────────────────────

  const totalPaid = displayedRows
    .filter((r) => r.id !== null)
    .reduce((sum, r) => sum + r.amount, 0);

  /** Options of a saved row's cashbox select: the ACTIVE list; a saved
   *  archived cashbox stays readable as its own (disabled) option — spec:
   *  archived are not OFFERED, but old payments keep showing the name. */
  const cashboxOptionsFor = useCallback(
    (row: PaymentRow): Array<{ value: string; label: string; disabled?: boolean }> => {
      const options: Array<{ value: string; label: string; disabled?: boolean }> = (activeCashboxes ?? []).map(
        (c) => ({ value: c.id, label: c.name }),
      );
      const currentId = row.cashbox_id;
      if (currentId && !options.some((o) => o.value === currentId)) {
        options.unshift({ value: currentId, label: row.cashbox_name ?? LEGACY_CASHBOX_LABEL, disabled: true });
      }
      return options;
    },
    [activeCashboxes],
  );

  const renderCashboxSelect = (
    row: PaymentRow,
    formState: PaymentFormState,
    isNew: boolean,
    handleChange: (field: 'cashbox_id', value: string | null) => void,
  ) => {
    if (isNew) {
      return (
        <select
          value={formState.cashbox_id ?? ''}
          onChange={(e) => {
            if (e.target.value === CERTIFICATE_METHOD) {
              handleChange('cashbox_id', CERTIFICATE_METHOD);
              handleRemove(row);
              setCertificateOpen(true);
            } else {
              handleChange('cashbox_id', e.target.value || null);
            }
          }}
          className="w-full rounded border px-2 py-0.5 text-sm bg-white text-center"
          style={{ borderColor: 'var(--line)' }}
          data-testid="add-payment-cashbox"
        >
          <option value="" disabled={formState.cashbox_id !== null}>{LEGACY_CASHBOX_LABEL}</option>
          {(activeCashboxes ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
          {allowCertificate && <option value={CERTIFICATE_METHOD}>Сертификат</option>}
        </select>
      );
    }
    // Saved row — «Касса не указана» IS the assign affordance: the empty
    // value renders the legacy label and picking an active cashbox PATCHes
    // it onto the payment.
    const legacy = row.cashbox_id === null;
    return (
      <select
        value={row.cashbox_id ?? ''}
        onChange={(e) => {
          if (e.target.value && e.target.value !== row.cashbox_id) {
            patchCashbox(row.id!, e.target.value);
          }
        }}
        className={`w-full rounded border px-2 py-0.5 text-sm bg-white text-center ${legacy ? 'text-ink-mid' : ''}`}
        style={{ borderColor: 'var(--line)' }}
        data-testid="payment-cashbox-select"
      >
        <option value="" disabled={!legacy}>{LEGACY_CASHBOX_LABEL}</option>
        {cashboxOptionsFor(row).map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
        ))}
      </select>
    );
  };

  // Merge virtual and cash payments into the same chronological table.
  // Draft cash rows remain last and keep the existing row-level save contract.
  const combined = [
    ...displayedRows.map((row) => ({ kind: 'cash' as const, row })),
    ...certificateRows.map((row) => ({ kind: 'certificate' as const, row })),
  ];
  if (certificateRows.length) combined.sort((a, b) => {
    const date = (item: typeof a) => item.kind === 'certificate' ? item.row.operation_at : item.row.id ? item.row.created_at : '9999';
    return date(a).localeCompare(date(b));
  });
  return (
    <div data-testid="record-payments-table">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-xs font-medium text-ink-mid">Оплаты</h4>
      </div>

      {certificateQueryError && <button type="button" className="text-xs text-brand" onClick={() => void refetchCertificatePayments?.()}>Не удалось загрузить оплаты сертификатом. Повторить</button>}

      {/* Table */}
      <RecordTable testId="record-payments-table-table">
        {combined.length > 0 && <RecordTable.Header columns={PAYMENT_COLUMNS} isReadOnly={isReadOnly} />}

        {combined.map((item) => item.kind === 'certificate' ? (
          <RecordTable.Row key={`certificate-${item.row.debit_id}`} testId={`certificate-payment-${item.row.debit_id}`}
            columns={PAYMENT_COLUMNS} cells={{
              date: <span className="text-ink-mid">{new Date(item.row.operation_at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</span>,
              cashbox: <CertificatePaymentLabel row={item.row} />,
              amount: <span className={item.row.reversed ? 'line-through text-ink-light' : 'font-medium'}>{item.row.amount_rub.toLocaleString('ru-RU')} ₽</span>,
              ...(!isReadOnly ? { __actions: <CertificatePaymentDelete row={item.row} recordId={recordId!} readOnly={isReadOnly} /> } : {}),
            }} />
        ) : (
          <InlineEditRow<PaymentRow, PaymentFormState>
            key={item.row.id ?? item.row.clientId}
            row={item.row}
            testIdPrefix="payment"
            columns={PAYMENT_COLUMNS}
            onAdd={(data) => handleAdd(data, item.row)}
            onUpdate={handleUpdate}
            onDelete={handleDeleteRow}
            onRemove={handleRemove}
            onSaved={handleSaved}
            emptyData={() => pickFormData(makeEmptyPaymentRow(defaultAmount, firstActiveCashboxId))}
            pickFormData={pickFormData}
            isReadOnly={isReadOnly}
            renderCell={({ row: r, formState, isNew, handleChange }) => {
              return {
                date: isNew ? (
                  <input
                    type="datetime-local"
                    value={formState.created_at}
                    onChange={(e) => handleChange('created_at', e.target.value)}
                    className="w-full rounded border px-2 py-0.5 text-sm bg-white whitespace-nowrap"
                    style={{ borderColor: 'var(--line)' }}
                    data-testid="add-payment-date"
                  />
                ) : (
                  <span className="md:whitespace-nowrap text-ink-mid">
                    {r.created_at
                      ? new Date(r.created_at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
                      : ''}
                  </span>
                ),

                cashbox: isReadOnly ? (
                  <span className="text-ink-mid">{r.cashbox_name ?? LEGACY_CASHBOX_LABEL}</span>
                ) : (
                  renderCashboxSelect(r, formState, isNew, handleChange)
                ),

                amount: isReadOnly ? (
                  <span className="font-medium text-ink">
                    {formState.amount.toLocaleString('ru-RU')} ₽
                  </span>
                ) : (
                  <InlineEditCell
                    type="number"
                    value={String(formState.amount)}
                    onCommit={(v) => {
                      const amount = Number(v) || 0;
                      if (isNew) {
                        handleChange('amount', amount);
                        // Save is triggered by row-level handleSave (Enter/blur)
                      } else {
                        if (amount <= 0) {
                          showToast('Сумма должна быть больше 0', 'error');
                          return false; // Reject — InlineEditCell reverts to previous value
                        }
                        onPatchPayment(r.id!, { amount }).catch((err) => {
                          // Same channel as the cashbox PATCH: the mapped
                          // message (PAYMENT_SERVICE_UNAVAILABLE included,
                          // via CODE_DEFAULTS) and, for the stale-cashbox
                          // codes, an active-list refresh.
                          const parsed = parseApiError(err);
                          showToast(parsed.message, 'error');
                          if (CASHBOX_STALE_CODES.has(parsed.code ?? '')) {
                            void refetchCashboxes();
                          }
                        });
                        // PATCH: trust the prop as the source of truth.
                        // No local state mutation — useMemo re-derives from props.
                      }
                    }}
                    className="text-right"
                    placeholder="0"
                    autoFocus={isNew}
                    min={1}
                    data-testid={isNew ? 'add-payment-amount' : undefined}
                  />
                ),
              };
            }}
          />
        ))}

        {combined.length === 0 && (
          <RecordTable.EmptyState testId="payment-list-empty">
            {certificatePaid ? 'Нет денежных платежей' : 'Нет платежей'}
          </RecordTable.EmptyState>
        )}

        {certificateOpen && recordId && !isReadOnly && (
          <CertificateDebitForm recordId={recordId} due={certificateDebitDisabled ? 0 : defaultAmount} onClose={() => setCertificateOpen(false)} />
        )}

        {!isReadOnly && (
          <RecordTable.TotalsRow
            testId="payments-total"
            columns={PAYMENT_COLUMNS}
            cells={{
              date: creationBlocked && !allowCertificate ? (
                <span className="text-xs text-ink-light">Новая оплата недоступна</span>
              ) : (
                <button
                  onClick={handleAddClick}
                  // Spec «Сбои и восстановление»: a failed active-list load
                  // blocks creation (the banner below explains + retries);
                  // already saved payments stay fully visible.
                  disabled={certificateOpen || (cashboxLoadBlocked && !allowCertificate)}
                  className="text-xs text-brand hover:underline transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:no-underline"
                  data-testid="btn-add-payment"
                >
                  + Добавить
                </button>
              ),
              cashbox: <span className="text-sm text-ink-mid text-right block">Итого</span>,
              amount: <span className="text-sm font-semibold text-ink">{(totalPaid + certificatePaid).toLocaleString('ru-RU')} ₽</span>,
            }}
          />
        )}
      </RecordTable>

      {/* US-7 empty-active-list branch: the form is blocked, already saved
          payments stay visible; admin gets the directory link, master the
          escalate message. */}
      {creationBlocked && (
        <div
          className="mt-2 px-3 py-2 rounded-lg border text-xs flex items-center gap-2"
          style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)' }}
          data-testid="payments-no-active-cashboxes"
        >
          <span>{allowCertificate ? "Нет активных касс — новая денежная оплата недоступна." : "Нет активных касс — новая оплата недоступна."}</span>
          {isMaster ? (
            <span data-testid="payments-no-cashboxes-master">Обратитесь к администратору</span>
          ) : (
            <Link
              href="/cashboxes"
              className="text-brand hover:underline transition-colors"
              data-testid="payments-create-cashbox-link"
            >
              Создать кассу
            </Link>
          )}
        </div>
      )}

      {/* Spec «Сбои и восстановление»: the active-cashbox LOAD failed — the
          form is blocked with an explainable message + «Повторить» refetch;
          already saved payments stay visible above. */}
      {cashboxLoadBlocked && (
        <div
          className="mt-2 px-3 py-2 rounded-lg border text-xs flex items-center gap-2"
          style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)' }}
          data-testid="payments-cashbox-load-error"
        >
          <span>{allowCertificate ? "Не удалось загрузить кассы — новая денежная оплата недоступна." : "Не удалось загрузить кассы — новая оплата недоступна."}</span>
          <button
            onClick={() => void refetchCashboxes()}
            className="text-brand hover:underline transition-colors"
            data-testid="payments-cashbox-retry"
          >
            Повторить
          </button>
        </div>
      )}

      {/* Spec «Сбои и восстановление»: the payment POST died at the transport
          level — the outcome is unknown, the payment may have gone through.
          The form was reset (no blind-repeat POST); the banner offers list
          verification instead. */}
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
  );
}
