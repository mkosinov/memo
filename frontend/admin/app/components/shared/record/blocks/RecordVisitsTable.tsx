'use client';

import { VisitorSuggestions } from '../VisitorSuggestions';
import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import type { VisitResponse, TariffResponse, VisitPatch } from '@memo/api-client';
import type { VisitStatus } from '@memo/domain';
import { useUI } from '@/contexts/UIContext';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { StatusPicker } from '@/app/components/shared/StatusPicker';
import { StatusBadge } from '@/app/components/shared/StatusBadge';
import { safeStatus } from '@/app/lib/status-utils';
import { ADULT_AGE_SENTINEL, KIDS_AGES, TEEN_AGES } from '@/lib/age-groups';
import { resolveDefaultTariff } from '@/lib/tariff-resolver';
import { RecordTable, type Column } from '@/app/components/shared/record/RecordTable';
import { InlineEditCell } from '../InlineEditCell';
import { InlineEditRow } from '../InlineEditRow';
import { TariffCombobox } from '../TariffCombobox';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface VisitRow {
  id: string | null;
  /** Transient UUID for React key. Stripped before API send. */
  clientId: string;
  visitor_id: string | null;
  name: string;
  age: number | null;
  tariff_id: string | null;
  price: number;
  custom_price?: number | null;
  status: VisitStatus;
}

interface VisitFormState {
  visitor_id?: string;
  name: string;
  age: number | null;
  tariff_id: string | null;
  price: number;
  custom_price?: number | null;
  status: VisitStatus;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

let _idCounter = 0;
function transientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tid-${++_idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function visitResponseToRow(
  visit: VisitResponse,
  visitorsMap: Map<string, { name: string; age: number | null }>,
): VisitRow {
  if (!visit) {
    // Defensive: should never happen, but guards against undefined API responses
    return {
      id: null,
      clientId: transientId(),
      visitor_id: null,
      name: '',
      age: null,
      tariff_id: null,
      price: 0,
      status: 'waiting' as VisitStatus,
    };
  }
  const visitor = visitorsMap.get(visit.visitor_id ?? '');
  return {
    id: visit.id,
    clientId: transientId(),
    visitor_id: visit.visitor_id ?? null,
    name: visitor?.name ?? '',
    age: visitor?.age ?? null,
    tariff_id: visit.tariff_id ?? null,
    price: visit.price,
    custom_price: visit.custom_price,
    status: safeStatus(visit.status) as VisitStatus,
  };
}

function makeEmptyVisitRow(tariffs: TariffResponse[]): VisitRow {
  // GH #284: the single resolver owns the default — empty age → adult side
  // (first adult tariff; none → first in list); no tariffs → no tariff.
  const defaultTariff = resolveDefaultTariff(tariffs, null);
  return {
    id: null,
    clientId: transientId(),
    visitor_id: null,
    name: '',
    age: null,
    tariff_id: defaultTariff?.id ?? null,
    price: defaultTariff?.price ?? 0,
    status: 'waiting' as VisitStatus,
  };
}

function pickFormData(row: VisitRow): VisitFormState {
  return {
    name: row.name,
    age: row.age,
    tariff_id: row.tariff_id,
    price: row.price,
    custom_price: row.custom_price ?? null,
    status: row.status,
  };
}

// ── Column definitions ────────────────────────────────────────────────────────

const VISIT_COLUMNS: Column[] = [
  { key: 'name', label: 'Имя', width: 'flex-1 min-w-[80px]' },
  { key: 'age', label: 'Возраст', width: 'w-16 shrink-0', align: 'center' },
  { key: 'tariff', label: 'Тариф', width: 'w-36 shrink-0' },
  { key: 'price', label: 'Стоимость', width: 'w-24 shrink-0', align: 'right' },
  { key: 'status', label: '', width: 'w-6 shrink-0' },
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface RecordVisitsTableProps {
  visits: VisitResponse[];
  visitorsMap: Map<string, { name: string; age: number | null }>;
  tariffs: TariffResponse[];
  totalCost: number;
  /** The record's client — needed for addVisit (createVisitor requires client_id). */
  clientId: string;
  isReadOnly?: boolean;
  /** POST new visit (2-step: createVisitor → createVisit). Returns saved VisitResponse. */
  onAddVisit: (data: { client_id: string; visitor_id?: string; name: string; age?: number; tariff_id?: string | null; price: number; custom_price?: number | null }) => Promise<VisitResponse>;
  /** PATCH existing visit (tariff/price/status). Returns updated VisitResponse. */
  onPatchVisit: (visitId: string, data: VisitPatch) => Promise<VisitResponse>;
  /** DELETE existing visit. */
  onDeleteVisit: (visitId: string) => Promise<void>;
  /** Update visitor name/age (calls patchVisitor API — PATCH /visitors/{id}). */
  onChangeVisitor: (visitorId: string, data: { name?: string; age?: number | null }) => void;
  /**
   * GH #809 (read-only master composition): tariff title overrides by id —
   * the master's record detail resolves tariff titles SERVER-side (the
   * master contract never requires admin dictionary reads), so the
   * read-only tariff cell prefers this map over the `tariffs` prop.
   * Optional — every existing consumer keeps the dictionary lookup.
   */
  tariffTitleById?: Record<string, string>;
  /**
   * #257 D7: convert a saved anonymous visit (visitor_id = null) into a named
   * one — createVisitor + a single point PATCH /visits/{id} {visitor_id}.
   * The caller owns error handling (toast); on failure the row stays anonymous.
   */
  onConvertAnonymousVisit: (visitId: string, name: string, age: number | null) => Promise<void>;
}

// ── Age select options (shared between new & existing rows) ───────────────────

function AgeSelect({
  value,
  onChange,
  testId,
  disabled,
}: {
  value: number | null;
  onChange: (age: number | null) => void;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <select
      disabled={disabled}
      value={value != null ? String(value) : 'adult'}
      onChange={(e) => {
        const v = e.target.value;
        onChange(v === 'adult' ? null : Number(v));
      }}
      title={value != null ? String(value) : 'Взрослый'}
      className="w-full rounded border px-1 py-0.5 text-sm bg-white truncate"
      style={{ borderColor: 'var(--line)' }}
      data-testid={testId}
    >
      <optgroup label="Дети">
        {KIDS_AGES.map((n) => (
          <option key={n} value={String(n)}>{n}</option>
        ))}
      </optgroup>
      <optgroup label="Подростки">
        {TEEN_AGES.map((n) => (
          <option key={n} value={String(n)}>{n}</option>
        ))}
      </optgroup>
      <option value={ADULT_AGE_SENTINEL}>Взр.</option>
    </select>
  );
}

/**
 * GH #284: late-tariffs catch-up for a NEW row. A draft added while the
 * service's tariffs query was still EMPTY is tariff-less (empty-age adult
 * default over [] → null). Once the tariffs arrive, the row must pick up
 * the resolver default — resolved against the row's CURRENT formState age
 * (the admin may have picked one already). Renders nothing.
 *
 * The formState (InlineEditRow-owned) is the only writable surface, so the
 * heal runs as a child of the tariff cell with handleChange access — a
 * table-level effect cannot reach it. Fires ONCE per null→resolved
 * transition: after the first heal formState.tariff_id is set, and an
 * explicit «— тариф —» pick stores '' (never re-healed).
 */
function LateTariffsHealer({
  tariffs,
  formState,
  handleChange,
}: {
  tariffs: TariffResponse[];
  formState: VisitFormState;
  handleChange: (field: keyof VisitFormState, value: VisitFormState[keyof VisitFormState]) => void;
}) {
  const healedRef = useRef(false);
  useEffect(() => {
    if (healedRef.current || formState.tariff_id != null || tariffs.length === 0) return;
    const resolved = resolveDefaultTariff(tariffs, formState.age);
    if (!resolved) return;
    healedRef.current = true;
    handleChange('tariff_id', resolved.id);
    handleChange('price', resolved.price);
  }, [tariffs, formState.tariff_id, formState.age, handleChange]);
  return null;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function RecordVisitsTable({
  visits,
  visitorsMap,
  tariffs,
  totalCost,
  clientId,
  isReadOnly,
  onAddVisit,
  onPatchVisit,
  onDeleteVisit,
  onChangeVisitor,
  onConvertAnonymousVisit,
  tariffTitleById,
}: RecordVisitsTableProps) {
  const { showToast } = useUI();

  // ── Row state (#127 Task 5) ────────────────────────────────────────────
  // Single source of truth = the `visits` prop (cache-backed after Task 4).
  // Drafts (id === null) live in a separate useState so they're not clobbered
  // by an effect-driven re-sync (Bug #3 "row disappears").
  const savedRows = useMemo<VisitRow[]>(
    () => visits.map((v) => visitResponseToRow(v, visitorsMap)),
    [visits, visitorsMap],
  );

  // Drafts also include "pending saved" rows (id !== null) that were just
  // added — kept here with the user's submitted values until the cache catches
  // up and the useMemo produces the same id from props. This is the
  // "preserve submitted values behavior" window.
  const [drafts, setDrafts] = useState<VisitRow[]>([]);

  // Review-fix 2 (#257): per-visit in-flight guard — while a conversion for a
  // visit is pending, further anonymous-branch commits on that row are ignored
  // (no duplicate createVisitor/PATCH, no extra toast).
  const convertingRef = useRef<Set<string>>(new Set());

  // ── Row mutations ─────────────────────────────────────────────────────────

  /** Add a new empty draft row (id === null). */
  const handleAddClick = useCallback(() => {
    setDrafts((prev) => [...prev, makeEmptyVisitRow(tariffs)]);
  }, [tariffs]);

  /** Remove a new (unsaved) draft row from the array — no API call. */
  const handleRemove = useCallback((row: VisitRow) => {
    setDrafts((prev) => prev.filter((r) => r !== row));
  }, []);

  /**
   * DELETE a saved visit. The cache is mutated optimistically by the parent
   * (Task 4) — `savedRows` will re-derive from the updated `visits` prop.
   * We do NOT locally filter saved rows: this component trusts the prop
   * as the single source of truth.
   */
  const handleDeleteRow = useCallback(async (id: string) => {
    await onDeleteVisit(id);
  }, [onDeleteVisit]);

  /** POST a new visit (2-step: createVisitor → createVisit). Returns saved row, or undefined on error. */
  const handleAdd = useCallback(async (data: VisitFormState): Promise<VisitRow | undefined> => {
    try {
      const saved = await onAddVisit({
        client_id: clientId,
        name: data.name,
        ...(data.visitor_id ? { visitor_id: data.visitor_id } : {}),
        age: data.age ?? undefined,
        tariff_id: data.tariff_id || null,
        price: data.price,
        ...(data.custom_price != null ? { custom_price: data.custom_price } : {}),
      });
      const row = visitResponseToRow(saved, visitorsMap);
      // Preserve submitted values — visitorsMap may be stale (new visitor not yet loaded).
      return { ...row, name: data.name, age: data.age };
    } catch (err) {
      showToast(parseApiError(err).message, 'error');
      return undefined;
    }
  }, [onAddVisit, clientId, visitorsMap, showToast]);

  /** PATCH an existing visit. Returns updated row. */
  const handleUpdate = useCallback(async (id: string, data: VisitFormState): Promise<VisitRow> => {
    const updated = await onPatchVisit(id, {
      tariff_id: data.tariff_id || null,
      price: data.price,
      custom_price: data.custom_price,
      status: data.status,
    });
    return visitResponseToRow(updated, visitorsMap);
  }, [onPatchVisit, visitorsMap]);

  /**
   * Called by InlineEditRow after a successful new-row save. Replaces the
   * unsaved draft with a saved row in the drafts array, preserving the
   * submitted values. Once the cache catches up and `savedRows` produces the
   * same id, the pending entry is dropped from the rendered list (deduped
   * by id below).
   */
  const handleSaved = useCallback((oldRow: VisitRow, savedRow: VisitRow) => {
    setDrafts((prev) => prev.map((r) => (r === oldRow ? savedRow : r)));
  }, []);

  // ── Render list ─────────────────────────────────────────────────────────
  // Saved rows are the canonical source. Drafts (id === null) are appended.
  // "Pending saved" drafts (id !== null) are appended only if not already
  // covered by savedRows (cache hasn't caught up yet).
  const displayedRows = useMemo(() => {
    const savedIds = new Set(savedRows.map((r) => r.id));
    const newDrafts: VisitRow[] = [];
    const pendingSaved: VisitRow[] = [];
    for (const d of drafts) {
      if (d.id === null) {
        newDrafts.push(d);
      } else if (!savedIds.has(d.id)) {
        pendingSaved.push(d);
      }
    }
    return [...savedRows, ...pendingSaved, ...newDrafts];
  }, [savedRows, drafts]);

  return (
    <div data-testid="record-visits-table">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-xs font-medium text-ink-mid">Посетители</h4>
      </div>

      {/* Table */}
      <RecordTable testId="record-visits-table-table">
        {displayedRows.length > 0 && <RecordTable.Header columns={VISIT_COLUMNS} isReadOnly={isReadOnly} />}

        {displayedRows.map((row) => (
          <InlineEditRow<VisitRow, VisitFormState>
            key={row.id ?? row.clientId}
            row={row}
            testIdPrefix="visit-row"
            columns={VISIT_COLUMNS}
            onAdd={handleAdd}
            onUpdate={handleUpdate}
            onDelete={handleDeleteRow}
            onRemove={handleRemove}
            onSaved={handleSaved}
            emptyData={() => pickFormData(makeEmptyVisitRow(tariffs))}
            pickFormData={pickFormData}
            isReadOnly={isReadOnly}
            renderCell={({ row: r, formState, isNew, handleChange }) => {
              const visitor = visitorsMap.get(r.visitor_id ?? '');
              const tariff = tariffs.find((t) => t.id === r.tariff_id);

              /**
               * #257 D7 conversion of a saved anonymous row (review-fixes):
               * fire-and-forget with a settle-reset — independent of the
               * promise outcome, because the production wrappers (ClientTab/
               * ClientRecordTab) swallow API errors and resolve normally.
               * On success the row re-renders named from the cache (the reset
               * is harmless); on error the row returns to «Аноним» (D7).
               * Callers guard with convertingRef — never re-enters in flight.
               */
              const convertAnonymousRow = (name: string, age: number | null) => {
                const visitId = r.id as string;
                convertingRef.current.add(visitId);
                onConvertAnonymousVisit(visitId, name, age)
                  .catch(() => {
                    // Rejection swallowed — the consumer's wrapper owns the error toast.
                  })
                  .finally(() => {
                    convertingRef.current.delete(visitId);
                    handleChange('name', '');
                    handleChange('age', null);
                  });
              };

              return {
                name: isReadOnly ? (
                  <span className={`truncate ${formState.name ? 'text-ink' : 'text-ink-light italic'}`}>
                    {formState.name || 'Аноним'}
                  </span>
                ) : isNew ? (
                  <div>
                    <input
                      autoFocus
                      value={formState.name}
                      placeholder="Имя нового посетителя"
                      data-testid="add-visitor-name"
                      className="w-full rounded border px-2 py-0.5 text-sm"
                      onChange={(event) => {
                        handleChange('name', event.target.value);
                        handleChange('visitor_id', undefined);
                      }}
                    />
                    <VisitorSuggestions
                      visitors={visitorsMap}
                      name={formState.name}
                      selectedId={formState.visitor_id}
                      usedIds={new Set(visits.map((visit) => visit.visitor_id))}
                      onSelect={(id, selected) => {
                        handleChange('visitor_id', id);
                        handleChange('name', selected.name);
                        handleChange('age', selected.age);
                        const tariff = resolveDefaultTariff(tariffs, selected.age);
                        if (tariff) {
                          handleChange('tariff_id', tariff.id);
                          handleChange('price', tariff.price);
                        }
                      }}
                    />
                  </div>
                ) : (
                  <InlineEditCell
                    value={visitor?.name ?? formState.name}
                    onCommit={(v) => {
                      if (r.id && r.visitor_id == null) {
                        // #257 D7: convert the saved anonymous row — one point
                        // PATCH /visits/{id} {visitor_id}. Track the typed name
                        // in formState so the settle-reset below produces a real
                        // value-prop change (InlineEditCell re-syncs only on a
                        // changed value). In-flight guard: a pending conversion
                        // for this visit ignores re-entry.
                        if (!convertingRef.current.has(r.id)) {
                          handleChange('name', v);
                          convertAnonymousRow(v, formState.age ?? null);
                        }
                      } else if (r.visitor_id) {
                        onChangeVisitor(r.visitor_id, { name: v });
                      }
                    }}
                    title={formState.name || ''}
                    placeholder="Аноним"
                  />
                ),

                age: isReadOnly ? (
                  <span className="text-ink-mid text-sm">
                    {formState.age != null ? formState.age : 'Взрослый'}
                  </span>
                ) : (
                  <AgeSelect
                    disabled={isNew && !!formState.visitor_id}
                    value={isNew ? formState.age : (visitor?.age ?? formState.age)}
                    onChange={(age) => {
                      // GH #284 (spec §2.5): ANY age change re-substitutes the
                      // tariff via the resolver — even overwriting a manual
                      // pick (owner decision, no undo) — and rewrites the row
                      // price, reusing the same mechanism as a manual tariff
                      // change in that branch (handleChange / onPatchVisit).
                      const reTariff = resolveDefaultTariff(tariffs, age);
                      if (isNew) {
                        handleChange('age', age);
                        if (reTariff) {
                          handleChange('tariff_id', reTariff.id);
                          handleChange('price', reTariff.price);
                        }
                      } else if (r.id && r.visitor_id == null) {
                        // In-flight guard first: a pending conversion for this
                        // visit ignores the re-entry entirely (no second call,
                        // no toast).
                        if (convertingRef.current.has(r.id)) return;
                        // Keep the picked age in formState — the subsequent
                        // name commit converts the visitor with it.
                        handleChange('age', age);
                        if (!formState.name) {
                          // A visitor without a name is impossible — the row
                          // stays anonymous.
                          showToast('Введите имя посетителя', 'error');
                        } else {
                          // #257 D7: conversion with the tracked name + age.
                          convertAnonymousRow(formState.name, age);
                        }
                        // Re-substitution persists like a manual tariff change.
                        if (reTariff) {
                          // GH #284: display sync — the row must SHOW the
                          // substituted tariff/price (the patch alone would
                          // leave the mount-time formState visible until the
                          // cache catch-up rerender re-derives it).
                          handleChange('tariff_id', reTariff.id);
                          handleChange('price', reTariff.price);
                          onPatchVisit(r.id, { tariff_id: reTariff.id, price: reTariff.price });
                        }
                      } else if (r.visitor_id) {
                        handleChange('age', age);
                        onChangeVisitor(r.visitor_id, { age });
                        if (reTariff) {
                          // GH #284: display sync — same contract as the
                          // anonymous branch above.
                          handleChange('tariff_id', reTariff.id);
                          handleChange('price', reTariff.price);
                          onPatchVisit(r.id!, { tariff_id: reTariff.id, price: reTariff.price });
                        }
                      }
                    }}
                    testId={isNew ? 'add-visitor-age' : `visit-${r.id}-age`}
                  />
                ),

                tariff: isReadOnly ? (
                  <span className="text-ink-mid">
                    {(tariffTitleById?.[r.tariff_id ?? ''] ?? tariff?.title) || `${r.price.toLocaleString('ru-RU')} ₽`}
                  </span>
                ) : (
                  <>
                    {/* GH #284: heal the null default once tariffs arrive (see LateTariffsHealer). */}
                    {isNew && (
                      <LateTariffsHealer
                        tariffs={tariffs}
                        formState={formState}
                        handleChange={handleChange}
                      />
                    )}
                    <TariffCombobox
                      tariffId={formState.tariff_id}
                      price={formState.price}
                      tariffs={tariffs}
                      onChange={(tariffId, price) => {
                        // Explicit manual input is tariff-less. For a draft,
                        // '' distinguishes the deliberate choice from the late
                        // tariff healer's unresolved null.
                        handleChange('tariff_id', tariffId ?? '');
                        handleChange('price', price);
                        if (!isNew && r.id) {
                          void onPatchVisit(r.id, { tariff_id: tariffId, price }).catch((err) => {
                            handleChange('tariff_id', r.tariff_id);
                            handleChange('price', r.price);
                            showToast(parseApiError(err).message, 'error');
                          });
                        }
                      }}
                      testId={isNew ? 'add-visitor-tariff' : `visit-${r.id}-tariff`}
                    />
                  </>
                ),

                price: isReadOnly ? (
                  <span className="text-ink-mid" data-testid={`visit-${r.id}-price`}>
                    {(r.custom_price ?? r.price).toLocaleString('ru-RU')} ₽
                  </span>
                ) : (
                  <InlineEditCell
                    type="number" min={0} title="Стоимость клиента"
                    value={String(formState.custom_price ?? formState.price)}
                    onCommit={(value) => {
                      if (value.trim() === '' && formState.custom_price == null) return false;
                      const amount = value.trim() === '' ? formState.price : Number(value);
                      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 2147483647) return false;
                      const custom = amount === formState.price ? null : amount;
                      handleChange('custom_price', custom);
                      if (!isNew && r.id) {
                        void onPatchVisit(r.id, { custom_price: custom }).catch((err) => {
                          handleChange('custom_price', r.custom_price ?? null);
                          showToast(parseApiError(err).message, 'error');
                        });
                      }
                    }}
                    className="text-right"
                  />
                ),

                status: isReadOnly ? (
                  <StatusBadge status={safeStatus(formState.status)} />
                ) : (
                  <StatusPicker
                    value={safeStatus(formState.status)}
                    onChange={(s) => {
                      if (isNew) {
                        handleChange('status', s);
                      } else {
                        onPatchVisit(r.id!, { status: s });
                      }
                    }}
                    variant="icon"
                    size="sm"
                    testIdPrefix={isNew ? 'add-visitor-status' : `visit-${r.id}-status`}
                  />
                ),
              };
            }}
          />
        ))}

        {!isReadOnly && (
          <RecordTable.TotalsRow
            testId="visits-total"
            columns={VISIT_COLUMNS}
            cells={{
              name: (
                <button
                  onClick={handleAddClick}
                  className="text-xs text-brand hover:underline transition-colors"
                  data-testid="btn-add-visitor"
                >
                  + Добавить
                </button>
              ),
              tariff: <span className="text-sm text-ink-mid text-right block">Итого</span>,
              price: <span className="text-sm font-semibold text-ink">{totalCost.toLocaleString('ru-RU')} ₽</span>,
            }}
          />
        )}
      </RecordTable>

      {/* Empty state (shown when no visits and no new rows) */}
      {displayedRows.length === 0 && (
        <div className="px-3 py-4 text-xs text-ink-light text-center rounded-lg border" style={{ borderColor: 'var(--line)' }}>
          Нет посетителей
        </div>
      )}
    </div>
  );
}
