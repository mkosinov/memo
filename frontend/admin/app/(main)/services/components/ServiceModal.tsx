'use client';

import React, { memo, useState, useEffect, useCallback, useId, useMemo } from 'react';
import {
  SERVICE_FIELDS,
  type ServiceFieldConfig,
} from './serviceFields';
import { Tabs } from '@/app/components/shared/Tabs';
import { Modal } from '@/app/components/shared/modal/Modal';
import RemoteSearchSelect from '@/app/components/shared/RemoteSearchSelect';
import { useErrorReveal } from '@/app/components/shared/errorReveal';
import { useMaterialsRaw } from '@/hooks/useMaterials';
import { useSpecialtiesRaw } from '@/hooks/useSpecialties';
import { getTags } from '@memo/api-client';
import type { ServiceMaterialLink } from '@memo/api-client';

const SERVICE_TABS = [
  { id: 'main', label: 'Основное' },
  { id: 'tariffs', label: 'Тарифы' },
] as const;

type ServiceTab = (typeof SERVICE_TABS)[number]['id'];

export interface ServiceModalProps {
  service: Record<string, unknown> | null;
  onSubmit: (data: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
  title: string;
  subtitle?: string;
}

/** UI-state material link: note is always a controlled string ('' = no note). */
interface MaterialLinkState {
  material_id: string;
  note: string;
}

/* ── Local inline field renderer ─────────────────────────────────── */

function useBaseInputClasses() {
  const baseId = useId();
  return { baseId };
}

interface FieldRendererProps {
  field: ServiceFieldConfig;
  value: unknown;
  onChange: (key: string, value: unknown) => void;
  error?: string;
  /** GH #284: programmatic a11y label for select controls (dynamic row label). */
  selectAriaLabel?: string;
}

// GH #840: memoized — the modal's per-keystroke re-render must not walk every
// field. Props are memo-friendly: the field config is a module constant,
// value/error are primitives (or stable arrays), onChange is the stable
// handleChange of ServiceModal.
const FieldRenderer = memo(function FieldRenderer({ field, value, onChange, error, selectAriaLabel }: FieldRendererProps) {
  const { baseId } = useBaseInputClasses();
  const inputId = `${baseId}-${field.key}`;
  const errorId = `${baseId}-${field.key}-error`;

  const baseInputClasses = 'w-full rounded-lg border px-3 py-2 text-sm transition-colors';
  const baseStyle = {
    borderColor: error ? 'var(--danger)' : 'var(--line)',
    backgroundColor: 'var(--white)',
    color: 'var(--ink)',
  };

  const labelEl = (
    <label
      htmlFor={inputId}
      className="text-xs font-medium"
      style={{ color: 'var(--ink-light)' }}
    >
      {field.label}
      {'required' in field && field.required && (
        <span className="text-red-500 ml-0.5">*</span>
      )}
    </label>
  );

  const errorEl = error ? (
    <span className="text-xs" style={{ color: 'var(--danger)' }} id={errorId}>
      {error}
    </span>
  ) : null;

  const ariaDescribedBy = error ? errorId : undefined;

  switch (field.type) {
    case 'text':
      return (
        <div className="flex flex-col gap-1">
          {labelEl}
          <input
            id={inputId}
            type="text"
            value={(value as string) ?? ''}
            onChange={(e) => onChange(field.key, e.target.value)}
            placeholder={field.placeholder}
            maxLength={field.maxLength}
            disabled={field.disabled}
            className={baseInputClasses}
            style={baseStyle}
            aria-invalid={error ? true : undefined}
            aria-describedby={ariaDescribedBy}
          />
          {errorEl}
        </div>
      );

    case 'number':
      return (
        <div className="flex flex-col gap-1">
          {labelEl}
          <div className="flex items-center gap-2">
            <input
              id={inputId}
              type="number"
              value={(value as number) ?? ''}
              onChange={(e) =>
                onChange(field.key, e.target.value === '' ? '' : Number(e.target.value))
              }
              min={field.min}
              max={field.max}
              placeholder={field.placeholder}
              className={baseInputClasses}
              style={{ ...baseStyle, width: '120px' }}
              aria-invalid={error ? true : undefined}
              aria-describedby={ariaDescribedBy}
            />
            {field.suffix && (
              <span className="text-xs" style={{ color: 'var(--ink-light)' }}>
                {field.suffix}
              </span>
            )}
          </div>
          {errorEl}
        </div>
      );

    case 'textarea':
      return (
        <div className="flex flex-col gap-1">
          {labelEl}
          <textarea
            id={inputId}
            value={(value as string) ?? ''}
            onChange={(e) => onChange(field.key, e.target.value)}
            placeholder={field.placeholder}
            rows={field.rows ?? 3}
            className={baseInputClasses}
            style={{ ...baseStyle, resize: 'vertical' }}
            aria-invalid={error ? true : undefined}
            aria-describedby={ariaDescribedBy}
          />
          {errorEl}
        </div>
      );

    case 'select':
      // GH #284: tariff audience select. Unlike text/number controls, the
      // label is PROGRAMMATIC («Возрастная группа: {tariff title}»): tariff
      // rows repeat the static label per row, so the row's own title is the
      // only discriminator (spec §5 a11y — column headers are not wired to
      // cell controls).
      return (
        <div className="flex flex-col gap-1">
          {labelEl}
          <select
            id={inputId}
            value={(value as string) ?? field.defaultValue ?? field.options[0]?.value ?? ''}
            onChange={(e) => onChange(field.key, e.target.value)}
            aria-label={selectAriaLabel ?? field.label}
            className={baseInputClasses}
            style={baseStyle}
            aria-invalid={error ? true : undefined}
            aria-describedby={ariaDescribedBy}
          >
            {field.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          {errorEl}
        </div>
      );

    case 'tags': {
      // GH #328: chips multi-picker (PhotoModal tags precedent). Unlike the
      // photo form, the visible label binds to the search input via
      // htmlFor/id (spec §6.2), and chip removal buttons carry aria-labels.
      const selectedTags = (value as { id: string; title: string }[]) ?? [];
      const searchId = `${baseId}-${field.key}-search`;
      return (
        // GH #839: composite widget — the wrapper carries the aria-invalid
        // anchor (revealFirstInvalid scrolls to the first match).
        <div className="flex flex-col gap-1" aria-invalid={error ? true : undefined}>
          <label
            htmlFor={searchId}
            className="text-xs font-medium"
            style={{ color: 'var(--ink-light)' }}
          >
            {field.label}
          </label>
          <div className="flex flex-wrap gap-2 mb-2">
            {selectedTags.map((tag) => (
              <span
                key={tag.id}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-full bg-blue-100 text-blue-800"
              >
                {tag.title}
                <button
                  type="button"
                  onClick={() => onChange(field.key, selectedTags.filter((t) => t.id !== tag.id))}
                  className="hover:text-blue-600"
                  aria-label={`Удалить тег ${tag.title}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <RemoteSearchSelect
            onSelectItem={(item) => {
              if (!selectedTags.some((t) => t.id === item.id)) {
                onChange(field.key, [...selectedTags, { id: item.id, title: item.title }]);
              }
            }}
            onSearch={async (q) => (await getTags({ q, per_page: 10 })).items}
            label=""
            displayField="title"
            placeholder={field.placeholder || 'Добавить тег...'}
            minChars={2}
            inputId={searchId}
          />
          {errorEl}
        </div>
      );
    }

    // GH #606 (mirror of #601): switch button verbatim from ActivityForm
    // `toggle-private` — role="switch" + aria-checked, direct binding
    // (checked = value).
    case 'boolean': {
      const checked = Boolean(value);
      return (
        <div className="flex flex-col gap-1">
          {labelEl}
          <button
            id={inputId}
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(field.key, !checked)}
            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
              checked ? 'bg-brand' : 'bg-ink-faint'
            }`}
            aria-invalid={error ? true : undefined}
            data-testid={field.testId ?? `toggle-${field.key}`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                checked ? 'translate-x-4' : 'translate-x-0.5'
              }`}
            />
          </button>
          {errorEl}
        </div>
      );
    }

    default:
      return null;
  }
});

/* ── Local specialty dictionary select (GH #599) ──────────────────── */

interface SpecialtyFieldProps {
  field: Extract<ServiceFieldConfig, { type: 'specialty' }>;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

/**
 * Single-choice dictionary select for the service direction: options come
 * from useSpecialtiesRaw (/specialties/all, fixed server order title ASC,
 * id ASC) in the order received — manual input is impossible (a native
 * select, no free text). The '' option is the empty state
 * («Выберите направление...»); required validation lives in the modal's
 * shared validate() (the field config carries required: true).
 */
// GH #840: memoized — skipped while unrelated fields are typed into.
const SpecialtyField = memo(function SpecialtyField({ field, value, onChange, error }: SpecialtyFieldProps) {
  const { baseId } = useBaseInputClasses();
  const { data: specialties = [] } = useSpecialtiesRaw();
  const selectId = `${baseId}-${field.key}`;
  const errorId = `${selectId}-error`;

  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={selectId}
        className="text-xs font-medium"
        style={{ color: 'var(--ink-light)' }}
      >
        {field.label}
        <span className="text-red-500 ml-0.5">*</span>
      </label>
      <select
        id={selectId}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        data-testid="service-specialty-select"
        className="w-full rounded-lg border px-3 py-2 text-sm transition-colors"
        style={{
          borderColor: error ? 'var(--danger)' : 'var(--line)',
          backgroundColor: 'var(--white)',
          color: 'var(--ink)',
        }}
      >
        <option value="">{field.emptyOptionLabel}</option>
        {specialties.map((s) => (
          <option key={s.id} value={s.id} data-testid={`specialty-option-${s.id}`}>
            {s.title}
          </option>
        ))}
      </select>
      {error ? (
        <span className="text-xs" style={{ color: 'var(--danger)' }} id={errorId}>
          {error}
        </span>
      ) : null}
    </div>
  );
});

/* ── Local nested list for tariffs ───────────────────────────────── */

interface NestedListProps {
  field: Extract<ServiceFieldConfig, { type: 'nested-list' }>;
  items: Record<string, unknown>[];
  onChange: (update: (items: Record<string, unknown>[]) => Record<string, unknown>[]) => void;
  /** Composite-key errors (tariffs.<index>.<key>) from validate(). */
  itemErrors?: Record<string, string>;
}

// GH #840: memoized — with stable onChange + memoized itemErrors the tariff
// cards are skipped while the modal's other fields are typed into.
const NestedList = memo(function NestedList({ field, items, onChange, itemErrors }: NestedListProps) {
  const addItem = () => {
    const newItem: Record<string, unknown> = {};
    field.itemFields.forEach((f) => {
      switch (f.type) {
        case 'boolean':
          newItem[f.key] = true;
          break;
        case 'number':
          newItem[f.key] = 0;
          break;
        case 'select':
          newItem[f.key] = f.defaultValue ?? f.options[0]?.value ?? '';
          break;
        default:
          newItem[f.key] = '';
      }
    });
    onChange(previous => [...previous, newItem]);
  };

  const removeItem = useCallback((index: number) => {
    onChange(previous => previous.filter((_, i) => i !== index));
  }, [onChange]);

  const updateItem = useCallback((index: number, key: string, value: unknown) => {
    onChange(previous => previous.map((item, i) =>
      i === index ? { ...item, [key]: value } : item,
    ));
  }, [onChange]);

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
        {field.label}
      </label>
      {items.length === 0 && (
        <div className="text-xs py-2" style={{ color: 'var(--ink-light)' }}>
          {field.emptyText}
        </div>
      )}
      {items.map((item, index) => (
        <TariffRow
          key={index}
          field={field}
          item={item}
          index={index}
          errors={itemErrors ?? EMPTY_FIELD_ERRORS}
          onRemove={removeItem}
          onUpdate={updateItem}
        />
      ))}
      <button
        onClick={addItem}
        className="text-xs font-medium self-start px-3 py-1 rounded-lg border border-dashed transition-colors hover:bg-brand/5"
        style={{ borderColor: 'var(--brand)', color: 'var(--brand)' }}
      >
        {field.addButtonText}
      </button>
    </div>
  );
});

const EMPTY_FIELD_ERRORS: Record<string, string> = {};

interface TariffRowProps {
  field: NestedListProps['field'];
  item: Record<string, unknown>;
  index: number;
  errors: Record<string, string>;
  onRemove: (index: number) => void;
  onUpdate: (index: number, key: string, value: unknown) => void;
}

const TariffRow = memo(function TariffRow({
  field, item, index, errors, onRemove, onUpdate,
}: TariffRowProps) {
  const changeField = useCallback((key: string, value: unknown) => {
    onUpdate(index, key, value);
  }, [index, onUpdate]);

  return (
    <div
      className="rounded-lg border p-3 relative"
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}
    >
      <div className="flex justify-between items-center mb-2">
        <span className="text-xs font-medium" style={{ color: 'var(--ink-mid)' }}>
          {field.itemLabel} {index + 1}
        </span>
        <button
          type="button"
          onClick={() => onRemove(index)}
          className="text-xs hover:text-red-500"
          style={{ color: 'var(--ink-light)' }}
          aria-label={`Удалить ${field.itemLabel}`}
        >
          🗑
        </button>
      </div>
      <div className="space-y-2">
        {field.itemFields.map((itemField) => (
          <FieldRenderer
            key={itemField.key}
            field={itemField}
            value={item[itemField.key] ?? (itemField.type === 'boolean' ? true : undefined)}
            onChange={changeField}
            error={errors[`${index}.${itemField.key}`]}
            // GH #284: programmatic label keyed by the ROW's tariff title
            // (live — renames retarget it), NOT the shared column label.
            selectAriaLabel={
              itemField.type === 'select'
                ? `${itemField.label}: ${String(item.title ?? '')}`
                : undefined
            }
          />
        ))}
      </div>
    </div>
  );
});

/* ── Local materials multi-list (GH #223 spec §8) ───────────────── */

interface MaterialsFieldProps {
  field: Extract<ServiceFieldConfig, { type: 'materials' }>;
  value: MaterialLinkState[];
  onChange: (links: MaterialLinkState[]) => void;
}

/**
 * Checkbox multi-list of ACTIVE materials with a one-line note input under
 * each checked item. Options come from `useMaterialsRaw` (picker =
 * `/all?status=active`, domain-rules/materials.md). Selection order follows
 * the picker order (server: title ASC, id ASC) — the backend re-orders on
 * read anyway (spec §3.3), so no client-side sorting is needed.
 */
// GH #840: memoized — skipped while unrelated fields are typed into.
const MaterialsField = memo(function MaterialsField({ field, value, onChange }: MaterialsFieldProps) {
  const baseId = useId();
  const { data: materials = [] } = useMaterialsRaw();
  const linksById = new Map(value.map(link => [link.material_id, link]));

  const toggle = (materialId: string) => {
    if (linksById.has(materialId)) {
      onChange(value.filter((l) => l.material_id !== materialId));
    } else {
      onChange([...value, { material_id: materialId, note: '' }]);
    }
  };

  const setNote = (materialId: string, note: string) => {
    onChange(value.map((l) => (l.material_id === materialId ? { ...l, note } : l)));
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
        {field.label}
      </label>
      {materials.length === 0 && (
        <div className="text-xs py-1" style={{ color: 'var(--ink-light)' }}>
          {field.emptyText}
        </div>
      )}
      <div className="flex flex-col gap-1">
        {materials.map((m) => {
          const link = linksById.get(m.id);
          const checked = link !== undefined;
          const checkboxId = `${baseId}-mat-${m.id}`;
          const noteId = `${baseId}-mat-${m.id}-note`;
          return (
            <div
              key={m.id}
              className="rounded-lg border px-3 py-2"
              style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}
              data-testid={`material-option-${m.id}`}
            >
              <div className="flex items-center gap-2">
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(m.id)}
                  className="w-4 h-4 rounded border-gray-300 accent-[var(--brand)] cursor-pointer shrink-0"
                  data-testid={`material-checkbox-${m.id}`}
                />
                <label
                  htmlFor={checkboxId}
                  className="text-sm cursor-pointer select-none"
                  style={{ color: 'var(--ink)' }}
                >
                  {m.title}
                </label>
              </div>
              {checked && (
                <div className="mt-2 pl-6">
                  <input
                    id={noteId}
                    type="text"
                    value={link.note}
                    onChange={(e) => setNote(m.id, e.target.value)}
                    placeholder={field.notePlaceholder}
                    className="w-full rounded-lg border px-3 py-1.5 text-sm transition-colors"
                    style={{
                      borderColor: 'var(--line)',
                      backgroundColor: 'var(--white)',
                      color: 'var(--ink)',
                    }}
                    aria-label={`Заметка: ${m.title}`}
                    data-testid={`material-note-${m.id}`}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});

/* ── ServiceModal ────────────────────────────────────────────────── */

/** Read shape of a linked material on ServiceResponse (spec §5). */
interface ServiceMaterialRead {
  id: string;
  title: string;
  description: string;
  note: string | null;
}

/** Map `service.materials` (read) → checkbox multi-list state (GH #223 T5). */
function toMaterialLinkState(materials: unknown): MaterialLinkState[] {
  if (!Array.isArray(materials)) return [];
  return (materials as ServiceMaterialRead[]).map((m) => ({
    material_id: m.id,
    note: m.note ?? '',
  }));
}

/**
 * Map checkbox state → wire links (ServiceMaterialLink[]): empty notes are
 * omitted (note is optional; the server normalizes whitespace-only → NULL,
 * so the UI keeps raw input and does NOT trim client-side).
 */
function toMaterialLinks(state: MaterialLinkState[]): ServiceMaterialLink[] {
  return state.map((l) =>
    l.note === '' ? { material_id: l.material_id } : { material_id: l.material_id, note: l.note },
  );
}

/**
 * Split composite error keys for a nested list: errors stored as
 * `<listKey>.<index>.<itemKey>` → `{ '<index>.<itemKey>': text }` for the
 * list's item renderers.
 */
function errorsFrom(
  errors: Record<string, string>,
  listKey: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  Object.entries(errors).forEach(([key, text]) => {
    if (key.startsWith(`${listKey}.`)) {
      result[key.slice(listKey.length + 1)] = text;
    }
  });
  return result;
}

/** The single 'specialty' / 'nested-list' / 'materials' config keys —
 *  resolved at module scope so the stable change handlers below (GH #840
 *  memoization) can reference them without per-render closures. */
const SPECIALTY_FIELD = SERVICE_FIELDS.find(
  (f): f is Extract<ServiceFieldConfig, { type: 'specialty' }> => f.type === 'specialty',
);
const NESTED_LIST_FIELD = SERVICE_FIELDS.find(
  (f): f is Extract<ServiceFieldConfig, { type: 'nested-list' }> => f.type === 'nested-list',
);
const MATERIALS_FIELD = SERVICE_FIELDS.find(
  (f): f is Extract<ServiceFieldConfig, { type: 'materials' }> => f.type === 'materials',
);

export function ServiceModal({
  service,
  onSubmit,
  onClose,
  title,
  subtitle,
}: ServiceModalProps) {
  const [activeTab, setActiveTab] = useState<ServiceTab>('main');
  const tabPrefix = useId();
  const [formData, setFormData] = useState<Record<string, unknown>>(() => {
    // GH #203: max_age is the one optional number — null means «без
    // ограничения», so it inits EMPTY, not 0. The empty-init list is fixed
    // explicitly (NOT by the `required` flag: min_age has no flag but keeps
    // its 0-init «с N лет» semantics).
    const DEFAULT_EMPTY_NUMBER_KEYS = ['max_age'];
    const initial: Record<string, unknown> = {};
    SERVICE_FIELDS.forEach((f) => {
      if (f.type === 'materials') {
        // Edit prefill: checked + note restored from service.materials
        // (create: no service → empty picker).
        initial[f.key] = toMaterialLinkState(service?.[f.key]);
        return;
      }
      if (f.type === 'nested-list') {
        // GH #284: select item-fields are normalized at prefill — a tariff
        // without audience (legacy read shape) enters state as "all" so the
        // submit payload always carries the explicit canonical value. Extra
        // keys (id, service_id, …) pass through untouched (spread, not
        // reconstruct).
        const selects = f.itemFields.filter((sf): sf is Extract<typeof sf, { type: 'select' }> => sf.type === 'select');
        const rawItems = Array.isArray(service?.[f.key]) ? (service?.[f.key] as Record<string, unknown>[]) : [];
        initial[f.key] = rawItems.map((item) => {
          if (selects.length === 0) return item;
          const normalized = { ...item };
          selects.forEach((sf) => {
            if (normalized[sf.key] == null) normalized[sf.key] = sf.defaultValue ?? sf.options[0]?.value ?? '';
          });
          return normalized;
        });
        return;
      }
      if (f.type === 'tags') {
        // GH #328: edit prefill keeps service→tag links alive across a full
        // PUT. NOTE the key mismatch: the form key is `tag_ids`, but the
        // read shape carries linked tags under `tags` (PhotoModal:233
        // precedent — objects in form state, ids only on submit).
        initial[f.key] = (service?.tags as { id: string; title: string }[]) ?? [];
        return;
      }
      initial[f.key] =
        service?.[f.key] ??
        (f.type === 'boolean'
          ? // GH #606 (mirror of #601): nullish fallback — a boolean field
            // defaults to `true`, NOT the non-number empty string ('' would
            // leave the switch as a string and 422 the strict payload).
            f.key === 'use_online_title' ? false : true
          : f.type === 'number'
            ? DEFAULT_EMPTY_NUMBER_KEYS.includes(f.key)
              ? ''
              : 0
            : '');
    });
    return initial;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isDirty, setIsDirty] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // GH #839: failed save → scroll to the first errored field + shake it.
  const { ref: activePanelRef, revealAfterSubmit } = useErrorReveal();

  const updateField = useCallback((key: string, update: (previous: unknown) => unknown) => {
    setFormData(prev => ({ ...prev, [key]: update(prev[key]) }));
    setIsDirty(true);
    setErrors((prev) => {
      // GH #840: no new object when there is nothing to clear — the memoized
      // children compare props by identity, and a fresh errors object on
      // every keystroke would defeat that.
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const handleChange = useCallback((key: string, value: unknown) => {
    updateField(key, () => value);
  }, [updateField]);

  // GH #840: stable per-section handlers — the memoized SpecialtyField /
  // NestedList / MaterialsField compare props by identity.
  const handleSpecialtyChange = useCallback(
    (v: string) => {
      if (SPECIALTY_FIELD) handleChange(SPECIALTY_FIELD.key, v);
    },
    [handleChange],
  );
  const handleTariffsChange: NestedListProps['onChange'] = useCallback(
    update => {
      if (NESTED_LIST_FIELD) {
        updateField(NESTED_LIST_FIELD.key, previous => update(previous as Record<string, unknown>[]));
      }
    },
    [updateField],
  );
  const handleMaterialsChange = useCallback(
    (links: MaterialLinkState[]) => {
      if (MATERIALS_FIELD) handleChange(MATERIALS_FIELD.key, links);
    },
    [handleChange],
  );

  const tariffsItemErrors = useMemo(
    () => (NESTED_LIST_FIELD ? errorsFrom(errors, NESTED_LIST_FIELD.key) : EMPTY_FIELD_ERRORS),
    [errors],
  );

  const validate = useCallback(() => {
    const newErrors: Record<string, string> = {};

    /** «Заполнено»: 0 is a VALID value — no truthy checks (GH #203). */
    const isFilled = (value: unknown) => value !== '' && value != null;

    const validateField = (field: (typeof SERVICE_FIELDS)[number], value: unknown, key: string) => {
      if ('required' in field && field.required) {
        if (!isFilled(value)) {
          newErrors[key] = 'Обязательное поле';
        }
      }
      if (field.type === 'number') {
        if (isFilled(value)) {
          const val = Number(value);
          if (!isNaN(val)) {
            if (field.min !== undefined && val < field.min) {
              newErrors[key] = `Минимум: ${field.min}`;
            }
            if (field.max !== undefined && val > field.max) {
              newErrors[key] = `Максимум: ${field.max}`;
            }
          }
        }
      }
    };

    SERVICE_FIELDS.forEach((field) => {
      if (field.type === 'nested-list') {
        // GH #203 rev4 «вариант B»: tariff items are validated against their
        // own itemFields configs (required + min/max — same mechanics as
        // top-level fields). Errors use composite keys (tariffs.<i>.<key>).
        const items = (formData[field.key] as Record<string, unknown>[]) ?? [];
        items.forEach((item, index) => {
          field.itemFields.forEach((itemField) => {
            validateField(itemField, item[itemField.key], `${field.key}.${index}.${itemField.key}`);
          });
        });
        return;
      }
      validateField(field, formData[field.key], field.key);
    });
    // Cross-field: min_age <= max_age — only when BOTH are filled; an empty
    // «до» (null max_age) must not trip the rule (the reported false error).
    const minAge = formData['min_age'];
    const maxAge = formData['max_age'];
    if (isFilled(minAge) && isFilled(maxAge) && Number(minAge) > Number(maxAge)) {
      newErrors['min_age'] = 'Не может быть больше возраста до';
      newErrors['max_age'] = 'Не может быть меньше возраста от';
    }
    if (formData.use_online_title === true) {
      const onlineTitle = String(formData.online_title ?? '').trim();
      if (!onlineTitle) newErrors.online_title = 'Укажите название для сайта';
      else if (onlineTitle.length > 200) newErrors.online_title = 'Не больше 200 символов';
    }
    setErrors(newErrors);
    return newErrors;
  }, [formData]);

  const handleSubmit = async () => {
    const validationErrors = Object.keys(validate());
    if (validationErrors.length > 0) {
      const tariffPrefix = `${NESTED_LIST_FIELD?.key}.`;
      setActiveTab(validationErrors.every((key) => key.startsWith(tariffPrefix)) ? 'tariffs' : 'main');
      revealAfterSubmit();
      return;
    }
    setIsSubmitting(true);
    try {
      // GH #223 T5: checkbox state → wire links ({material_id, note?}).
      // GH #203: '' → null ONLY for max_age (the one optional number; the
      // MyDataModal pattern — NOT generic, otherwise a cleared required field
      // could travel as null).
      const payload: Record<string, unknown> = {
        ...formData,
        max_age: formData['max_age'] === '' ? null : formData['max_age'],
        materials: toMaterialLinks((formData['materials'] as MaterialLinkState[]) ?? []),
        // GH #328: chips hold {id, title} objects; the wire wants bare ids —
        // without this the full PUT silently wipes service_tags.
        tag_ids: ((formData['tag_ids'] as { id: string }[]) ?? []).map((t) => t.id),
      };
      await onSubmit(payload);
      onClose();
    } catch {
      // Toast handled by caller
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

  return (
    <div className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center" role="dialog" aria-modal="true">
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-sm"
        onClick={handleClose}
      />
      <Modal
        title={title}
        context={subtitle}
        onClose={handleClose}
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
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
          <Tabs
            tabs={SERVICE_TABS}
            active={activeTab}
            onChange={setActiveTab}
            ariaLabel="Разделы настроек услуги"
            idPrefix={tabPrefix}
            className="grid grid-cols-2 shrink-0 border-b px-2"
          />
          <div
            ref={activeTab === 'main' ? activePanelRef : undefined}
            id={`${tabPrefix}-panel-main`}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-main`}
            tabIndex={activeTab === 'main' ? 0 : -1}
            hidden={activeTab !== 'main'}
            className="flex-1 overflow-y-auto px-6 py-4 space-y-4"
          >
            {SERVICE_FIELDS.map((field) => {
              if (field.type === 'nested-list') return null;
              if (field.type === 'materials') {
                return (
                  <MaterialsField
                    key={field.key}
                    field={field}
                    value={(formData[field.key] as MaterialLinkState[]) ?? []}
                    onChange={handleMaterialsChange}
                  />
                );
              }
              if (field.type === 'specialty') {
                return (
                  <SpecialtyField
                    key={field.key}
                    field={field}
                    value={(formData[field.key] as string) ?? ''}
                    onChange={handleSpecialtyChange}
                    error={errors[field.key]}
                  />
                );
              }
              return (
                <FieldRenderer
                  key={field.key}
                  field={field}
                  value={formData[field.key]}
                  onChange={handleChange}
                  error={errors[field.key]}
                />
              );
            })}
          </div>
          <div
            ref={activeTab === 'tariffs' ? activePanelRef : undefined}
            id={`${tabPrefix}-panel-tariffs`}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-tariffs`}
            tabIndex={activeTab === 'tariffs' ? 0 : -1}
            hidden={activeTab !== 'tariffs'}
            className="flex-1 overflow-y-auto px-6 py-4"
          >
            {NESTED_LIST_FIELD && (
              <NestedList
                field={NESTED_LIST_FIELD}
                items={(formData[NESTED_LIST_FIELD.key] as Record<string, unknown>[]) ?? []}
                onChange={handleTariffsChange}
                itemErrors={tariffsItemErrors}
              />
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
