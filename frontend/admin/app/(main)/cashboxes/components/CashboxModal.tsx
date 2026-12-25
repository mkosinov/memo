'use client';

import React, { useState, useEffect, useCallback, useId } from 'react';
import { Modal } from '@/app/components/shared/modal/Modal';
import { useErrorReveal } from '@/app/components/shared/errorReveal';
import { parseRubToKopecks } from '@/app/lib/format/money';
import { parseApiError } from '@/app/lib/api/parseApiError';
import type { Cashbox, CashboxCommissionKind, CashboxCreate, CashboxPatch } from '@memo/api-client';

export interface CashboxModalProps {
  /** Edit source row; null = create. Drives create- vs PATCH-payload shape. */
  cashbox: Cashbox | null;
  /**
   * Typed payload builder: CashboxCreate for a create modal, CashboxPatch
   * (diff-only) for an edit modal. Rejections are shown INLINE by the modal
   * (parseApiError; the 409 CASHBOX_NAME_CONFLICT copy passes through) —
   * the caller does not catch, or the message would never surface here.
   */
  onSubmit: (data: CashboxCreate | CashboxPatch) => Promise<void>;
  onClose: () => void;
  title: string;
  subtitle?: string;
}

/* ── Rate input conversions ─────────────────────────────────────── */

/**
 * Percent input → basis points: the same digit-concatenation math as
 * parseRubToKopecks but with PERCENT semantics — «2,50» → 250 hundredths of
 * a percent (= basis points; the ×100 of 2.50% the spec requires). Strict:
 * digits with at most 1–2 decimals, comma or dot; anything else (letters,
 * «2,505», «-5», «1 000») → null = client-validation error.
 */
const PERCENT_INPUT_RE = /^(\d+)(?:[.,](\d{1,2}))?$/;

export function parsePercentToBasisPoints(input: string): number | null {
  const match = PERCENT_INPUT_RE.exec(input.trim());
  if (!match) return null;
  const basisPoints = Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
  return Number.isSafeInteger(basisPoints) ? basisPoints : null;
}

/** Basis points → percent input text with a comma and two decimals (250 → «2,50»). */
export function basisPointsToPercentInput(basisPoints: number): string {
  return (basisPoints / 100).toFixed(2).replace('.', ',');
}

/** Kopecks → rubles input text with a comma and two decimals (3000 → «30,00»). */
export function kopecksToRubInput(kopecks: number): string {
  return (kopecks / 100).toFixed(2).replace('.', ',');
}

/* ── Form state ─────────────────────────────────────────────────── */

interface CashboxFormState {
  name: string;
  kind: CashboxCommissionKind;
  /** Rate text for the percent kind — «2,50» (empty input = 0 = «Без комиссии»). */
  percentInput: string;
  /** Amount text for the fixed kind — «30,00» (empty = client error, not 0). */
  fixedInput: string;
}

function initialFormState(cashbox: Cashbox | null): CashboxFormState {
  if (!cashbox) {
    return { name: '', kind: 'percent', percentInput: '', fixedInput: '' };
  }
  return {
    name: cashbox.name,
    kind: cashbox.commission_kind,
    percentInput: basisPointsToPercentInput(cashbox.commission_basis_points),
    fixedInput:
      cashbox.commission_fixed_kopecks !== null
        ? kopecksToRubInput(cashbox.commission_fixed_kopecks)
        : '',
  };
}

/**
 * Cashbox create/edit modal (GH #850 Task 7.3; the ServiceModal skeleton at
 * TagModal's compact size — three bespoke fields, no field-config system).
 *
 * Payload contracts (spec «API и безопасность», формы POST/PATCH):
 * - CREATE sends `commission_kind` + EXACTLY the one matching rate field:
 *   percent → `commission_basis_points` (empty input = 0 = «Без комиссии» —
 *   the backend's own default), fixed → `commission_fixed_kopecks`
 *   (REQUIRED — a fixed rule without an amount is incomplete, not zero).
 *   The inactive field never travels; an explicit null is a 422.
 * - EDIT is diff-only PATCH («не менять» = absent): unchanged name/kind/rate
 *   stay out of the payload; a fully-unchanged form closes without a request.
 *   A kind switch always carries the new kind + the new kind's rate field
 *   (the backend may hold a stale inactive rate from the previous rule).
 *
 * RATE LOCK — conservative agreement (spec: the backend locks on ANY
 * `payment`-type ledger row, even a later-reversed one; manual
 * withdrawal/adjustment do NOT lock server-side). The directory row exposes
 * only the aggregate `operations_count`, which cannot separate payment rows
 * from manual ones — so the UI disables the kind radios + rate input when
 * EDITING a row with `operations_count > 0`. Manual-only cashboxes are
 * therefore locked in the UI too (the backend would allow them): the safe,
 * explainable direction — a locked-but-editable rate would 409
 * CASHBOX_RATE_LOCKED mid-form. The NAME stays editable (renames never pay
 * the lock).
 *
 * Server errors (409 CASHBOX_NAME_CONFLICT / 422 / …) render as one inline
 * line without touching form state — the typed input survives (spec: «форма
 * сохраняет ввод»); client validation runs first through useErrorReveal.
 */
export function CashboxModal({ cashbox, onSubmit, onClose, title, subtitle }: CashboxModalProps) {
  const [formData, setFormData] = useState<CashboxFormState>(() => initialFormState(cashbox));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isDirty, setIsDirty] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // GH #839: failed client validation → scroll to the first errored field + shake.
  const { ref: dialogRef, revealAfterSubmit } = useErrorReveal();

  const baseId = useId();
  const nameId = `${baseId}-name`;
  const nameErrorId = `${baseId}-name-error`;
  const rateId = `${baseId}-rate`;
  const rateErrorId = `${baseId}-rate-error`;

  /** Conservative rate lock — see the docstring for the operations_count trade-off. */
  const rateLocked = cashbox !== null && cashbox.operations_count > 0;

  const handleChange = useCallback((patch: Partial<CashboxFormState>) => {
    setFormData((prev) => ({ ...prev, ...patch }));
    setIsDirty(true);
    setServerError(null);
    setErrors((prev) => {
      // Clear only the keys the touched fields own (name ↔ rate are separate).
      const touched = Object.keys(patch);
      const next = { ...prev };
      let changed = false;
      touched.forEach((key) => {
        const errorKey = key === 'name' ? 'name' : 'rate';
        if (errorKey in next) {
          delete next[errorKey];
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, []);

  const validate = useCallback((): boolean => {
    const newErrors: Record<string, string> = {};
    // The server normalizes (trim + collapse) BEFORE the length check — the
    // client rejects the observable equivalents: empty or whitespace-only.
    if (formData.name.trim() === '') {
      newErrors.name = 'Обязательное поле';
    }
    if (!rateLocked) {
      if (formData.kind === 'percent') {
        if (formData.percentInput.trim() !== '') {
          const basisPoints = parsePercentToBasisPoints(formData.percentInput);
          if (basisPoints === null) {
            newErrors.rate = 'Ставка — число с максимум двумя знаками после запятой';
          } else if (basisPoints > 10000) {
            newErrors.rate = 'Ставка не может быть больше 100%';
          }
        }
        // Empty percent = 0 = «Без комиссии» — valid by spec.
      } else if (formData.fixedInput.trim() === '') {
        newErrors.rate = 'Укажите сумму комиссии';
      } else if (parseRubToKopecks(formData.fixedInput) === null) {
        // Covers дробные копейки («30,005»), буквы и знак минус —
        // отрицательная ставка отвергается до запроса.
        newErrors.rate = 'Сумма — в рублях, максимум два знака после запятой';
      }
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [formData, rateLocked]);

  /** Wire payload — CREATE full, EDIT diff-only; see the docstring. */
  const buildPayload = useCallback((): CashboxCreate | CashboxPatch => {
    if (!cashbox) {
      const create: CashboxCreate = {
        name: formData.name,
        commission_kind: formData.kind,
      };
      if (formData.kind === 'percent') {
        create.commission_basis_points = parsePercentToBasisPoints(formData.percentInput) ?? 0;
      } else {
        // Validation guarantees a parseable amount (empty fixed is an error).
        create.commission_fixed_kopecks = parseRubToKopecks(formData.fixedInput) as number;
      }
      return create;
    }
    const patch: CashboxPatch = {};
    if (formData.name !== cashbox.name) {
      patch.name = formData.name;
    }
    if (!rateLocked) {
      const kindChanged = formData.kind !== cashbox.commission_kind;
      if (kindChanged) {
        patch.commission_kind = formData.kind;
      }
      if (formData.kind === 'percent') {
        const basisPoints = parsePercentToBasisPoints(formData.percentInput) ?? 0;
        if (kindChanged || basisPoints !== cashbox.commission_basis_points) {
          patch.commission_basis_points = basisPoints;
        }
      } else {
        const kopecks = parseRubToKopecks(formData.fixedInput) as number;
        if (
          kindChanged ||
          kopecks !== cashbox.commission_fixed_kopecks
        ) {
          patch.commission_fixed_kopecks = kopecks;
        }
      }
    }
    return patch;
  }, [cashbox, formData, rateLocked]);

  const handleSubmit = async () => {
    setServerError(null);
    if (!validate()) {
      revealAfterSubmit();
      return;
    }
    // A fully-unchanged edit form builds an empty diff — nothing to send,
    // the modal just closes (the backend would 200-no-op a {} PATCH).
    const payload = buildPayload();
    if (cashbox !== null && Object.keys(payload).length === 0) {
      onClose();
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      // 409 CASHBOX_NAME_CONFLICT / 422 / … — inline message, form state
      // intact (the input the user typed stays in every field).
      setServerError(parseApiError(err).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = useCallback(() => {
    if (isDirty) {
      if (!window.confirm('Есть несохранённые изменения. Закрыть?')) return;
    }
    onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleClose]);

  const inputBaseClasses = 'w-full rounded-lg border px-3 py-2 text-sm transition-colors disabled:opacity-50';
  const nameError = errors.name;
  const rateError = errors.rate;

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center"
      role="dialog"
      aria-modal="true"
    >
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={handleClose} />
      <Modal
        title={title}
        context={subtitle}
        onClose={handleClose}
        size="small"
        footer={
          <div className="flex justify-end gap-2">
            <button
              onClick={handleClose}
              className="px-4 py-2 text-sm rounded-lg border transition-colors"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
            >
              Отмена
            </button>
            <button
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="px-4 py-2 text-sm rounded-lg text-white transition-colors disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              {isSubmitting ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        }
      >
        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-6 pb-4 space-y-4">
          {/* Server error line — 409/422 surface here without touching the form */}
          {serverError && (
            <div
              role="alert"
              data-testid="cashbox-modal-error"
              className="rounded-lg border px-3 py-2 text-xs"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              {serverError}
            </div>
          )}

          {/* Название */}
          <div className="flex flex-col gap-1">
            <label htmlFor={nameId} className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
              Название
              <span className="text-red-500 ml-0.5">*</span>
            </label>
            <input
              id={nameId}
              type="text"
              value={formData.name}
              onChange={(e) => handleChange({ name: e.target.value })}
              placeholder="Касса у окна"
              className={inputBaseClasses}
              style={{
                borderColor: nameError ? 'var(--danger)' : 'var(--line)',
                backgroundColor: 'var(--white)',
                color: 'var(--ink)',
              }}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
            />
            {nameError && (
              <span className="text-xs" style={{ color: 'var(--danger)' }} id={nameErrorId}>
                {nameError}
              </span>
            )}
          </div>

          {/* Тип комиссии */}
          <fieldset className="flex flex-col gap-1 border-0 p-0 m-0">
            <legend className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
              Тип комиссии
            </legend>
            <div className="flex items-center gap-4 mt-1">
              <label className="inline-flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                <input
                  type="radio"
                  name={`${baseId}-commission-kind`}
                  value="percent"
                  checked={formData.kind === 'percent'}
                  onChange={() => handleChange({ kind: 'percent' })}
                  disabled={rateLocked}
                  data-testid="cashbox-kind-percent"
                />
                Процент
              </label>
              <label className="inline-flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                <input
                  type="radio"
                  name={`${baseId}-commission-kind`}
                  value="fixed"
                  checked={formData.kind === 'fixed'}
                  onChange={() => handleChange({ kind: 'fixed' })}
                  disabled={rateLocked}
                  data-testid="cashbox-kind-fixed"
                />
                Фиксированная
              </label>
            </div>
            {rateLocked && (
              <span
                data-testid="cashbox-rate-locked-hint"
                className="text-xs"
                style={{ color: 'var(--ink-light)' }}
              >
                Ставка заблокирована: по кассе уже были поступления
              </span>
            )}
          </fieldset>

          {/* Rate input — only the ACTIVE kind renders; the inactive field
              never exists in state, so it can never travel in the payload. */}
          {formData.kind === 'percent' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={rateId} className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
                Ставка, %
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={rateId}
                  type="text"
                  inputMode="decimal"
                  value={formData.percentInput}
                  onChange={(e) => handleChange({ percentInput: e.target.value })}
                  placeholder="2,50"
                  disabled={rateLocked}
                  className={inputBaseClasses}
                  style={{
                    width: '120px',
                    borderColor: rateError ? 'var(--danger)' : 'var(--line)',
                    backgroundColor: 'var(--white)',
                    color: 'var(--ink)',
                  }}
                  aria-invalid={rateError ? true : undefined}
                  aria-describedby={rateError ? rateErrorId : undefined}
                />
                <span className="text-xs" style={{ color: 'var(--ink-light)' }}>
                  от суммы платежа; пусто = без комиссии
                </span>
              </div>
              {rateError && (
                <span className="text-xs" style={{ color: 'var(--danger)' }} id={rateErrorId}>
                  {rateError}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <label htmlFor={rateId} className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
                Сумма, ₽
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={rateId}
                  type="text"
                  inputMode="decimal"
                  value={formData.fixedInput}
                  onChange={(e) => handleChange({ fixedInput: e.target.value })}
                  placeholder="30,00"
                  disabled={rateLocked}
                  className={inputBaseClasses}
                  style={{
                    width: '120px',
                    borderColor: rateError ? 'var(--danger)' : 'var(--line)',
                    backgroundColor: 'var(--white)',
                    color: 'var(--ink)',
                  }}
                  aria-invalid={rateError ? true : undefined}
                  aria-describedby={rateError ? rateErrorId : undefined}
                />
                <span className="text-xs" style={{ color: 'var(--ink-light)' }}>
                  с каждого платежа
                </span>
              </div>
              {rateError && (
                <span className="text-xs" style={{ color: 'var(--danger)' }} id={rateErrorId}>
                  {rateError}
                </span>
              )}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
