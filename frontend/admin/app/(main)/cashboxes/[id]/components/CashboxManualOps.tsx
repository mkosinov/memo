'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Modal } from '@/app/components/shared/modal/Modal';
import { useAuth } from '@/contexts/AuthContext';
import { useUI } from '@/contexts/UIContext';
import { useCreateCashboxOperation } from '@/hooks/useCashboxesMutations';
import { useCashboxCurrent } from '@/hooks/useCashboxOperations';
import { parseRubToKopecks, formatKopecks } from '@/app/lib/format/money';
import { parseApiError } from '@/app/lib/api/parseApiError';
import type { CashboxOperationCreate } from '@memo/api-client';

/**
 * Manual cashbox operations (GH #850 Task 8 dispatch 2, spec «API и
 * безопасность» + US-5): the «Начальный остаток» / «Сверить остаток» / «Снять»
 * actions of the history page header.
 *
 * One form modal per kind, and EVERY submission passes through a separate
 * confirmation dialog (ArchiveStaffDialog shape) showing the cashbox name,
 * the balance BEFORE → AFTER (formatted) and the reason — spec: «Перед ручным
 * снятием/сверкой UI требует отдельное подтверждение с названием кассы,
 * суммой до/после и причиной».
 *
 * Kind contracts (the CashboxOperationCreate union):
 *  - «Начальный остаток» — visible ONLY while the ledger is empty
 *    (`operationsCount === 0` from the header's ?id= query; null = not known
 *    yet → hidden). adjustment with a TARGET input; the reason comes
 *    PREFILLED «Начальный остаток» (editable — the ledger badge matches it by
 *    prefix, so «Начальный остаток: 500,00 ₽» still reads as the initial one).
 *  - «Сверить остаток» — shows the CURRENT balance (the snapshot taken at
 *    form open), an input for the ACTUAL amount, and the COMPUTED difference
 *    before posting. `expected_balance_kopecks` is prefilled with that
 *    snapshot. A ZERO difference disables submission — the client-side gate
 *    ahead of the backend's 422 CASHBOX_NO_CHANGE.
 *  - «Снять» — a POSITIVE amount + reason.
 *
 * `operation_id` (the idempotency key) is generated per submission — each
 * built payload carries a fresh crypto.randomUUID, so a cancelled and re-built
 * submission is a NEW operation, never an accidental replay.
 *
 * Failure contract (Task 8 dispatch 3, spec «Сбои и восстановление»): a failed
 * POST closes the confirmation dialog and surfaces the mapped message INSIDE
 * the form (the CashboxModal error-strip idiom) with the typed state untouched
 * — the amount/reason inputs stay exactly as the user entered them and
 * `expected_balance_kopecks` is NOT silently refreshed (the STALE affordance
 * is the explicit refresh path). Per code:
 *  - 409 CASHBOX_STALE — message + «Обновить данные», which refetches the
 *    narrowed header query (qk.cashboxCurrent — the fresh balance), updates
 *    the form's expected snapshot and clears only the warning (the form stays
 *    open);
 *  - 409 CASHBOX_OPERATION_CONFLICT — message only (the id already exists with
 *    different content);
 *  - 422 CASHBOX_BALANCE_NEGATIVE / CASHBOX_NO_CHANGE — the canonical Russian
 *    messages (parseApiError CODE_DEFAULTS mirror backend/src/errors.py);
 *  - anything else (404 CASHBOX_NOT_FOUND, network, 5xx, DB_BUSY) — the
 *    parseApiError message + «Повторить», which re-opens the confirmation with
 *    a freshly built payload (a NEW operation_id — never a replay).
 *
 * All three actions are ADMIN-ONLY: without `cashboxes:write` the component
 * renders nothing (the backend is the enforcement point; this keeps a
 * read-only role's UI honest — the CashboxesTable gating precedent).
 */

export type CashboxManualOpKind = 'initial' | 'reconcile' | 'withdraw';

export interface CashboxManualOpsProps {
  cashboxId: string;
  /** CURRENT name (the header's ?id= query) — the confirmation dialog shows it. */
  cashboxName: string;
  /** Live balance_kopecks — snapshot at form open becomes `expected_balance_kopecks` and the «before». */
  balanceKopecks: number;
  /** Ledger rows so far: 0 enables «Начальный остаток»; null (header not loaded) hides it. */
  operationsCount: number | null;
}

const INITIAL_BALANCE_REASON = 'Начальный остаток';

interface OpFormState {
  /** Rubles text for the amount/target field («975,97» — parseRubToKopecks). */
  amountInput: string;
  reason: string;
}

/** The payload built by a valid form, awaiting the confirmation dialog. */
interface PendingOperation {
  payload: CashboxOperationCreate;
  beforeKopecks: number;
  afterKopecks: number;
  reason: string;
}

const FORM_TITLES: Record<CashboxManualOpKind, string> = {
  initial: 'Начальный остаток',
  reconcile: 'Сверить остаток',
  withdraw: 'Снять',
};

/** A server failure surfaced inside the form (the parseApiError output). */
interface OpError {
  message: string;
  code?: string;
}

/** Codes whose strip needs NO action button — the message is the whole story
 *  (the user must resolve the conflict themselves or abandon the attempt).
 *  CASHBOX_STALE gets the «Обновить данные» refresh affordance, everything
 *  outside this set gets «Повторить». */
const MESSAGE_ONLY_CODES = new Set([
  'CASHBOX_OPERATION_CONFLICT',
  'CASHBOX_BALANCE_NEGATIVE',
  'CASHBOX_NO_CHANGE',
]);

const inputBaseClasses =
  'w-full rounded-lg border px-3 py-2 text-sm transition-colors disabled:opacity-50';

export function CashboxManualOps({
  cashboxId,
  cashboxName,
  balanceKopecks,
  operationsCount,
}: CashboxManualOpsProps) {
  const { can } = useAuth();
  const { showToast } = useUI();
  // Second observer of the header's narrowed query (qk.cashboxCurrent — the
  // page observes the same key; react-query dedupes). Only its `refetch` is
  // consumed — the explicit CASHBOX_STALE refresh path below.
  const current = useCashboxCurrent(cashboxId);
  const operation = useCreateCashboxOperation();

  // ─── Layered dialogs: form modal → confirmation on top ─────────────────

  const [activeKind, setActiveKind] = useState<CashboxManualOpKind | null>(null);
  const [form, setForm] = useState<OpFormState>({ amountInput: '', reason: '' });
  /** Balance snapshot taken when the form opened — `expected_balance_kopecks` and the «before». */
  const [expectedKopecks, setExpectedKopecks] = useState(0);
  const [pending, setPending] = useState<PendingOperation | null>(null);
  /** The failed POST's message, rendered INSIDE the form (never touches `form`). */
  const [opError, setOpError] = useState<OpError | null>(null);
  /** «Обновить данные» in flight — the header query refetch, not the mutation. */
  const [refreshingHeader, setRefreshingHeader] = useState(false);

  const showInitial =
    can('cashboxes:write') && operationsCount !== null && operationsCount === 0;

  const openForm = useCallback(
    (kind: CashboxManualOpKind) => {
      setActiveKind(kind);
      setForm({
        amountInput: '',
        reason: kind === 'initial' ? INITIAL_BALANCE_REASON : '',
      });
      setExpectedKopecks(balanceKopecks);
      setPending(null);
      setOpError(null);
    },
    [balanceKopecks],
  );

  const closeForm = useCallback(() => {
    if (pending || operation.isPending) return;
    setActiveKind(null);
    setOpError(null);
  }, [pending, operation.isPending]);

  const cancelConfirm = useCallback(() => {
    if (operation.isPending) return;
    setPending(null);
  }, [operation.isPending]);

  // Escape closes the TOPMOST layer only — each listener is registered for
  // exactly the interval its layer is on top (form: no pending confirmation).
  useEffect(() => {
    if (!activeKind || pending) return;
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeForm();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [activeKind, pending, closeForm]);

  useEffect(() => {
    if (!pending) return;
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancelConfirm();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [pending, cancelConfirm]);

  // ─── Derived form values (the continuous validation) ────────────────────

  const isAdjustment = activeKind === 'initial' || activeKind === 'reconcile';
  const parsedAmount = parseRubToKopecks(form.amountInput);
  const difference = parsedAmount === null ? null : parsedAmount - expectedKopecks;

  // adjustment: target must differ from the expected balance (a zero
  // difference is 422 CASHBOX_NO_CHANGE — gated client-side first);
  // withdrawal: a zero amount is not a movement.
  const zeroMovement = isAdjustment ? difference === 0 : parsedAmount === 0;
  const amountInvalid = form.amountInput.trim() !== '' && parsedAmount === null;
  const reasonInvalid = form.reason.trim() === '';
  const canProceed = parsedAmount !== null && !zeroMovement && !reasonInvalid;

  const amountError = amountInvalid
    ? 'Сумма — в рублях, максимум два знака после запятой'
    : activeKind === 'withdraw' && parsedAmount === 0
      ? 'Сумма должна быть больше нуля'
      : null;

  // Strip affordances: STALE gets «Обновить данные» (the explicit refresh
  // path), the message-only codes get none, everything else (404 NOT_FOUND,
  // network, 5xx/DB_BUSY) gets «Повторить» through the normal confirmation.
  const showRetry =
    opError !== null &&
    opError.code !== 'CASHBOX_STALE' &&
    !MESSAGE_ONLY_CODES.has(opError.code ?? '');

  /** Form submit — build the payload (a fresh operation_id per submission)
   *  and raise the confirmation dialog. Disabled state already gates every
   *  invalid combination; the check is a belt-and-suspenders no-op. */
  const handleProceed = () => {
    if (activeKind === null || parsedAmount === null || !canProceed) return;
    const reason = form.reason.trim();
    if (isAdjustment) {
      setPending({
        payload: {
          kind: 'adjustment',
          operation_id: crypto.randomUUID(),
          expected_balance_kopecks: expectedKopecks,
          target_balance_kopecks: parsedAmount,
          reason,
        },
        beforeKopecks: expectedKopecks,
        afterKopecks: parsedAmount,
        reason,
      });
    } else {
      setPending({
        payload: {
          kind: 'withdrawal',
          operation_id: crypto.randomUUID(),
          amount_kopecks: parsedAmount,
          reason,
        },
        beforeKopecks: expectedKopecks,
        afterKopecks: expectedKopecks - parsedAmount,
        reason,
      });
    }
    setOpError(null);
  };

  /** Confirmation submit — the only place a POST is fired. A failure closes
   *  the dialog and surfaces the mapped message INSIDE the form (Task 8
   *  dispatch 3): the typed state stays untouched, the retry re-enters
   *  through the confirmation with a fresh operation_id. Success closes both
   *  layers (invalidation rides inside the mutation hook — header, ledger and
   *  directory refresh together). */
  const handleConfirm = async () => {
    if (!pending) return;
    try {
      await operation.mutateAsync({ id: cashboxId, data: pending.payload });
      showToast('Операция проведена');
      setPending(null);
      setActiveKind(null);
    } catch (err) {
      const parsed = parseApiError(err);
      setPending(null);
      setOpError({ message: parsed.message, code: parsed.code });
    }
  };

  /** «Обновить данные» — the explicit CASHBOX_STALE refresh path: refetch the
   *  narrowed header query (qk.cashboxCurrent — the fresh balance), move the
   *  form's expected snapshot onto it and clear ONLY the warning. The form
   *  stays open with the typed values; a failed refetch keeps the warning
   *  (no fresh data arrived — the situation it describes still stands). */
  const handleStaleRefresh = async () => {
    setRefreshingHeader(true);
    try {
      const res = await current.refetch();
      const freshBalance = res.data?.items[0]?.balance_kopecks;
      if (typeof freshBalance === 'number') {
        setExpectedKopecks(freshBalance);
        setOpError(null);
      }
    } finally {
      setRefreshingHeader(false);
    }
  };

  /** «Повторить» — the generic-error affordance: re-enter the normal flow
   *  (handleProceed rebuilds the payload with a NEW operation_id and raises
   *  the confirmation; the POST fires only after «Подтвердить»). */
  const handleRetry = () => {
    setOpError(null);
    handleProceed();
  };

  // ─── Render ─────────────────────────────────────────────────────────────

  // Without cashboxes:write there are no affordances at all — the reserved
  // header slot stays empty (the CashboxesTable read-only precedent).
  if (!can('cashboxes:write')) return null;

  return (
    <>
      {/* Header actions */}
      {showInitial && (
        <button
          data-testid="cashbox-op-initial-btn"
          onClick={() => openForm('initial')}
          className="px-3 py-1.5 text-sm rounded-lg border transition-colors hover:opacity-80"
          style={{ borderColor: 'var(--line)', color: 'var(--ink)', backgroundColor: 'var(--white)' }}
        >
          Начальный остаток
        </button>
      )}
      <button
        data-testid="cashbox-op-reconcile-btn"
        onClick={() => openForm('reconcile')}
        className="px-3 py-1.5 text-sm rounded-lg border transition-colors hover:opacity-80"
        style={{ borderColor: 'var(--line)', color: 'var(--ink)', backgroundColor: 'var(--white)' }}
      >
        Сверить остаток
      </button>
      <button
        data-testid="cashbox-op-withdraw-btn"
        onClick={() => openForm('withdraw')}
        className="px-3 py-1.5 text-sm rounded-lg text-white transition-colors hover:opacity-90"
        style={{ backgroundColor: 'var(--brand)' }}
      >
        Снять
      </button>

      {/* Form modal */}
      {activeKind !== null && (
        <div
          className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center"
          role="dialog"
          aria-modal="true"
          data-testid="cashbox-op-form-dialog"
        >
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={closeForm} />
          <Modal title={FORM_TITLES[activeKind]} context={cashboxName} onClose={closeForm} size="small"
            footer={
              <div className="flex justify-end gap-2">
                <button
                  data-testid="cashbox-op-form-cancel"
                  onClick={closeForm}
                  className="px-4 py-2 text-sm rounded-lg border transition-colors"
                  style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
                >
                  Отмена
                </button>
                <button
                  data-testid="cashbox-op-form-submit"
                  onClick={handleProceed}
                  disabled={!canProceed}
                  className="px-4 py-2 text-sm rounded-lg text-white transition-colors disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  Продолжить
                </button>
              </div>
            }
          >
            <div className="flex-1 overflow-y-auto px-6 pb-4 space-y-4">
              {/* Server error strip — the CashboxModal idiom: a failed POST
                  lands here WITHOUT touching the form state. STALE carries
                  the «Обновить данные» refresh, other codes «Повторить». */}
              {opError && (
                <div
                  role="alert"
                  data-testid="cashbox-op-form-error"
                  className="rounded-lg border px-3 py-2 text-xs space-y-2"
                  style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                >
                  <div>{opError.message}</div>
                  {opError.code === 'CASHBOX_STALE' && (
                    <button
                      data-testid="cashbox-op-stale-refresh"
                      onClick={() => void handleStaleRefresh()}
                      disabled={refreshingHeader}
                      className="px-3 py-1 rounded-lg border transition-colors disabled:opacity-50"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      {refreshingHeader ? 'Обновление…' : 'Обновить данные'}
                    </button>
                  )}
                  {showRetry && (
                    <button
                      data-testid="cashbox-op-retry"
                      onClick={handleRetry}
                      className="px-3 py-1 rounded-lg border transition-colors"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      Повторить
                    </button>
                  )}
                </div>
              )}

              {/* «Сверить остаток»: the CURRENT balance the reconciliation
                  works against — the form-open snapshot, not a live number. */}
              {isAdjustment && (
                <div className="flex justify-between text-sm" data-testid="cashbox-op-current-balance">
                  <span style={{ color: 'var(--ink-light)' }}>
                    {activeKind === 'reconcile' ? 'Текущий баланс' : 'Баланс'}
                  </span>
                  <span className="font-medium" style={{ color: 'var(--ink)' }}>
                    {formatKopecks(expectedKopecks)}
                  </span>
                </div>
              )}

              {/* Amount / target */}
              <div className="flex flex-col gap-1">
                <label htmlFor="cashbox-op-amount" className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
                  {activeKind === 'reconcile' ? 'Фактическая сумма, ₽' : 'Сумма, ₽'}
                </label>
                <input
                  id="cashbox-op-amount"
                  type="text"
                  inputMode="decimal"
                  data-testid="cashbox-op-amount-input"
                  value={form.amountInput}
                  onChange={(e) => setForm((prev) => ({ ...prev, amountInput: e.target.value }))}
                  placeholder="0,00"
                  className={inputBaseClasses}
                  style={{
                    borderColor: amountError ? 'var(--danger)' : 'var(--line)',
                    backgroundColor: 'var(--white)',
                    color: 'var(--ink)',
                  }}
                  aria-invalid={amountError ? true : undefined}
                />
                {amountError && (
                  <span className="text-xs" style={{ color: 'var(--danger)' }} data-testid="cashbox-op-amount-error">
                    {amountError}
                  </span>
                )}
              </div>

              {/* «Сверить остаток»: the COMPUTED difference before posting —
                  the server posts the adjustment exactly on it. Colored by
                  sign (the SignedAmount ledger convention). */}
              {activeKind === 'reconcile' && (
                <div className="flex justify-between text-sm" data-testid="cashbox-op-difference">
                  <span style={{ color: 'var(--ink-light)' }}>Разница</span>
                  <span
                    className="font-medium whitespace-nowrap"
                    style={{
                      color:
                        difference === null || difference === 0
                          ? 'var(--ink-mid)'
                          : difference > 0
                            ? 'var(--success, #16a34a)'
                            : 'var(--danger)',
                    }}
                  >
                    {difference === null ? '—' : formatKopecks(difference)}
                  </span>
                </div>
              )}
              {activeKind === 'reconcile' && difference === 0 && (
                <span className="text-xs" style={{ color: 'var(--ink-light)' }} data-testid="cashbox-op-zero-diff-hint">
                  Разница нулевая — проводить нечего
                </span>
              )}

              {/* Reason */}
              <div className="flex flex-col gap-1">
                <label htmlFor="cashbox-op-reason" className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
                  Причина
                  <span className="text-red-500 ml-0.5">*</span>
                </label>
                <input
                  id="cashbox-op-reason"
                  type="text"
                  data-testid="cashbox-op-reason-input"
                  value={form.reason}
                  onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
                  className={inputBaseClasses}
                  style={{
                    borderColor: reasonInvalid ? 'var(--danger)' : 'var(--line)',
                    backgroundColor: 'var(--white)',
                    color: 'var(--ink)',
                  }}
                  aria-invalid={reasonInvalid ? true : undefined}
                />
              </div>
            </div>
          </Modal>
        </div>
      )}

      {/* Confirmation dialog (ArchiveStaffDialog shape) — the topmost layer */}
      {pending && (
        <div
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          data-testid="cashbox-confirm-dialog"
        >
          <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={cancelConfirm} />
          <div
            className="relative w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-xl shadow-2xl px-5 py-4"
            style={{ backgroundColor: 'var(--white)' }}
          >
            <h2 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Подтвердите операцию
            </h2>
            <div className="flex flex-col gap-1 my-3 text-sm">
              <div className="flex justify-between gap-4">
                <span style={{ color: 'var(--ink-light)' }}>Касса</span>
                <span data-testid="cashbox-confirm-name" className="font-medium" style={{ color: 'var(--ink)' }}>
                  {cashboxName}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span style={{ color: 'var(--ink-light)' }}>Остаток</span>
                <span className="whitespace-nowrap" style={{ color: 'var(--ink)' }}>
                  <span data-testid="cashbox-confirm-before">{formatKopecks(pending.beforeKopecks)}</span>
                  <span className="mx-1" style={{ color: 'var(--ink-light)' }}>→</span>
                  <span
                    data-testid="cashbox-confirm-after"
                    className="font-medium"
                    style={{ color: pending.afterKopecks < 0 ? 'var(--danger)' : 'var(--ink)' }}
                  >
                    {formatKopecks(pending.afterKopecks)}
                  </span>
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span style={{ color: 'var(--ink-light)' }}>Причина</span>
                <span
                  data-testid="cashbox-confirm-reason"
                  className="text-right break-words min-w-0"
                  style={{ color: 'var(--ink)' }}
                >
                  {pending.reason}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-4">
              <button
                data-testid="cashbox-confirm-cancel"
                onClick={cancelConfirm}
                disabled={operation.isPending}
                className="px-4 py-2 text-sm rounded-lg border transition-colors"
                style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
              >
                Отмена
              </button>
              <button
                data-testid="cashbox-confirm-submit"
                onClick={() => void handleConfirm()}
                disabled={operation.isPending}
                className="px-4 py-2 text-sm rounded-lg text-white transition-colors disabled:opacity-50"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                {operation.isPending ? 'Проведение…' : 'Подтвердить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
