'use client';

// GH #262 T7 — MyDataModal (spec §5.2, D2/D4/D7/D12), reshaped by #845 §4.
//
// «Мои данные» — the cabinet form over GET/PUT /api/v1/my. Three tabs on the
// shared Tabs (#845): «Основное» (identity, read-only account data, portrait),
// «Личное», «Паспорт». Inactive panels stay mounted with `hidden`, so typed
// values survive switching tabs.
//
// Visibility and editability (#845):
//  - the card identity (name, portrait) shows whenever the card EXISTS, an
//    archived card included; it is editable only while the card is active
//    (has_staff). An archived card with a live account is read-only there;
//  - role, phone, email, positions are read-only (`disabled`);
//  - positions: null (no card) → no element; [] → «—»;
//  - master section (specialties, colour): read-only, only when present;
//  - portrait upload/delete buttons — only with an active card.
//
// PUT semantics (domain-rules/profile.md): only CHANGED keys are sent — an
// omitted key keeps its value, a cleared text field travels as an explicit
// null. Read-only keys are never in the payload.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { Modal } from '@/app/components/shared/modal/Modal';
import { Tabs } from '@/app/components/shared/Tabs';
import { CalendarPopover } from '@/app/components/shared/CalendarPopover';
import { useMyProfile, useUpdateMyProfile, useUploadAvatar } from '@/hooks/useMyProfile';
import { useAuth } from '@/contexts/AuthContext';
import { useUI } from '@/contexts/UIContext';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { toISODate } from '@/lib/datetime';
import { toAvatarSrc } from '@/lib/avatar';
import { useErrorReveal } from '@/app/components/shared/errorReveal';
import type { MyStaffProfile, MyProfileUpdate } from '@memo/api-client';
import {
  MYDATA_MAIN_FIELDS,
  MYDATA_PASSPORT_FIELDS,
  PASSPORT_PHOTO_PLACEHOLDER,
  type MyDataFieldConfig,
} from './myDataFields';

export interface MyDataModalProps {
  onClose: () => void;
}

type TabId = 'main' | 'personal' | 'passport';

/** The three sections of «Мои данные» (#845 §4). */
const MYDATA_TABS = [
  { id: 'main', label: 'Основное' },
  { id: 'personal', label: 'Личное' },
  { id: 'passport', label: 'Паспорт' },
] as const satisfies ReadonlyArray<{ id: TabId; label: string }>;

/** The editable private-half keys (personal + passport tabs). */
const PRIVATE_KEYS = [...MYDATA_MAIN_FIELDS, ...MYDATA_PASSPORT_FIELDS].map((f) => f.key);

type FormState = Record<string, string>;

function initialForm(profile: MyStaffProfile): FormState {
  // The card names are kept in the form whatever has_staff is: the inputs
  // are only editable when the card is active, and buildPayload() sends
  // them only then.
  const form: FormState = {
    first_name: profile.first_name ?? '',
    last_name: profile.last_name ?? '',
  };
  for (const key of PRIVATE_KEYS) {
    form[key] = (profile[key as keyof MyStaffProfile] as string | null) ?? '';
  }
  return form;
}

/** Parse a 'YYYY-MM-DD' key into a LOCAL Date (CalendarPopover input). */
function parseISODate(iso: string): Date {
  if (!iso) return new Date();
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

const inputClasses = 'w-full rounded-lg border px-3 py-2 text-sm transition-colors';
const readOnlyClasses = `${inputClasses} opacity-60 cursor-not-allowed`;

function inputStyle(error?: string): React.CSSProperties {
  return {
    borderColor: error ? 'var(--danger)' : 'var(--line)',
    backgroundColor: 'var(--white)',
    color: 'var(--ink)',
  };
}

function FieldLabel({ htmlFor, label, required }: { htmlFor: string; label: string; required?: boolean }) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>
      {label}
      {required && <span className="text-red-500 ml-0.5">*</span>}
    </label>
  );
}

function FieldError({ testId, error }: { testId: string; error?: string }) {
  if (!error) return null;
  return (
    <span
      className="text-xs"
      style={{ color: 'var(--danger)' }}
      // id = the input's aria-describedby target (PhotoModal/PasswordModal
      // pattern) — fix-round issue 2.
      id={testId}
      data-testid={testId}
    >
      {error}
    </span>
  );
}

/* ── Inner form (mounted only once the profile query resolved) ─────── */

function MyDataForm({ profile, onClose }: { profile: MyStaffProfile; onClose: () => void }) {
  const { refresh } = useAuth();
  const { showToast } = useUI();
  const updateProfile = useUpdateMyProfile();
  const uploadAvatar = useUploadAvatar();
  const [form, setForm] = useState<FormState>(() => initialForm(profile));
  const initial = useRef<FormState>(form).current;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<TabId>('main');
  // Portrait preview is local state so an upload/delete updates the block
  // immediately (the query refetch converges in the background).
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile.avatar_url);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const calendarOpenRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // GH #839: failed save → scroll to the first errored field + shake it.
  const { ref: dialogRef, revealAfterSubmit } = useErrorReveal();

  // Effect-synced ref: when Escape fires, the CalendarPopover's own document
  // handler closes the popover first — this ref still reads "open" inside the
  // same event (effects flush afterwards), so the modal swallows that Escape
  // instead of closing on top of the popover.
  useEffect(() => {
    calendarOpenRef.current = calendarOpen;
  }, [calendarOpen]);

  const buildPayload = useCallback((): MyProfileUpdate => {
    const payload: MyProfileUpdate = {};
    // Card names are part of the PUT only while the card is active.
    const keys: string[] = profile.has_staff
      ? ['first_name', 'last_name', ...PRIVATE_KEYS]
      : PRIVATE_KEYS;
    for (const key of keys) {
      if (form[key] !== initial[key]) {
        // A cleared field travels as an explicit null (clears server-side);
        // an untouched key is omitted (keeps its value).
        Object.assign(payload, { [key]: form[key] === '' ? null : form[key] });
      }
    }
    // Read-only account data and the master section are structurally never
    // part of the payload.
    return payload;
    // `initial` is useRef(form).current — captured once on mount, referential
    // identity never changes, so listing it is lint-honest and behavior-free.
  }, [form, initial, profile.has_staff]);

  const isDirty = Object.keys(buildPayload()).length > 0;

  const handleChange = useCallback((key: string, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  /** Returns the first invalid field key, or null. Errors survive tab switches. */
  const validate = useCallback((): string | null => {
    // Required: only Имя/Фамилия, and only while the card is active.
    if (!profile.has_staff) return null;
    const next: Record<string, string> = {};
    if (!form.first_name.trim()) next.first_name = 'Обязательное поле';
    if (!form.last_name.trim()) next.last_name = 'Обязательное поле';
    setErrors(next);
    return Object.keys(next)[0] ?? null;
  }, [profile.has_staff, form.first_name, form.last_name]);

  const handleClose = useCallback(() => {
    if (isDirty && !window.confirm('Есть несохранённые изменения. Закрыть?')) return;
    onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (calendarOpenRef.current) return; // the popover consumes this Escape
      handleClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleClose]);

  const handleSubmit = useCallback(async () => {
    const invalid = validate();
    if (invalid) {
      // A validation error opens «Основное» and focuses the first bad field.
      // The focus waits one tick so the panel is visible first.
      setActiveTab('main');
      revealAfterSubmit();
      window.setTimeout(() => document.getElementById(`mydata-${invalid}`)?.focus(), 0);
      return;
    }
    try {
      await updateProfile.mutateAsync(buildPayload());
      // Pinned T7 decision: the plate reads the snapshot STATE — refresh it
      // so the new name shows without a reload.
      await refresh();
      showToast('Данные сохранены', 'success');
      onClose();
    } catch (err) {
      // Modal stays open so the error is actionable (PhotoModal pattern).
      showToast(parseApiError(err).message, 'error');
    }
  }, [validate, revealAfterSubmit, updateProfile, buildPayload, refresh, showToast, onClose]);

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = ''; // allow re-picking the same file after an error
      if (!file) return;
      try {
        const res = await uploadAvatar.mutateAsync(file);
        setAvatarUrl(res.avatar_url);
        await refresh(); // the plate avatar updates immediately (pinned T7)
      } catch (err) {
        showToast(parseApiError(err).message, 'error');
      }
    },
    [uploadAvatar, refresh, showToast],
  );

  const handleDeleteAvatar = useCallback(async () => {
    try {
      await updateProfile.mutateAsync({ avatar_url: null });
      setAvatarUrl(null);
      await refresh();
    } catch (err) {
      showToast(parseApiError(err).message, 'error');
    }
  }, [updateProfile, refresh, showToast]);

  const busy = updateProfile.isPending;
  // The card identity (name, portrait) exists only for a user with a card
  // (archived included). No card → the form is role + private fields only (S6).
  const hasCard = profile.first_name !== null;
  // Fix-round issue 4: BOTH portrait buttons disable while ANY portrait
  // mutation is in flight — the upload (uploadAvatar) and the delete
  // (updateProfile with avatar_url:null) share one busy flag.
  const portraitBusy = busy || uploadAvatar.isPending;

  const renderField = (field: MyDataFieldConfig) => {
    const testId = `mydata-${field.key}`;
    const value = form[field.key] ?? '';
    const error = errors[field.key];

    if (field.type === 'calendar') {
      // Дата рождения — read-only display + CalendarPopover (spec §5.2).
      return (
        <div key={field.key} className="flex flex-col gap-1">
          <FieldLabel htmlFor={testId} label={field.label} />
          <div className="relative">
            <input
              id={testId}
              data-testid={testId}
              type="text"
              readOnly
              value={value}
              placeholder="гггг-мм-дд"
              className={inputClasses}
              style={inputStyle(error)}
              aria-invalid={!!error}
              aria-describedby={error ? `${testId}-error` : undefined}
            />
            <button
              type="button"
              data-testid={`${testId}-toggle`}
              aria-label={`Выбрать ${field.label.toLowerCase()}`}
              onClick={() => setCalendarOpen((prev) => !prev)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-light hover:text-ink"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </button>
            <CalendarPopover
              isOpen={calendarOpen}
              onClose={() => setCalendarOpen(false)}
              onSelectDate={(date) => handleChange(field.key, toISODate(date))}
              selectedDate={parseISODate(value)}
            />
          </div>
          <FieldError testId={`${testId}-error`} error={error} />
        </div>
      );
    }

    return (
      <div key={field.key} className="flex flex-col gap-1">
        <FieldLabel htmlFor={testId} label={field.label} />
        <input
          id={testId}
          data-testid={testId}
          type={field.type === 'date' ? 'date' : 'text'}
          value={value}
          onChange={(e) => handleChange(field.key, e.target.value)}
          className={inputClasses}
          style={inputStyle(error)}
          aria-invalid={!!error}
          aria-describedby={error ? `${testId}-error` : undefined}
        />
        <FieldError testId={`${testId}-error`} error={error} />
      </div>
    );
  };

  /** A read-only account or card value: disabled, never in the payload. */
  const readOnlyField = (id: string, label: string, value: string) => (
    <div key={id} className="flex flex-col gap-1">
      <FieldLabel htmlFor={`mydata-${id}`} label={label} />
      <input
        id={`mydata-${id}`}
        data-testid={`mydata-${id}`}
        type="text"
        value={value}
        disabled
        className={readOnlyClasses}
        style={inputStyle()}
      />
    </div>
  );

  /** Имя / Фамилия: editable only while the card is active (has_staff). */
  const nameField = (key: 'first_name' | 'last_name', label: string) => {
    if (!profile.has_staff) return readOnlyField(key, label, profile[key] ?? '');
    const testId = `mydata-${key}`;
    const error = errors[key];
    return (
      <div key={key} className="flex flex-col gap-1">
        <FieldLabel htmlFor={testId} label={label} required />
        <input
          id={testId}
          data-testid={testId}
          type="text"
          value={form[key] ?? ''}
          onChange={(e) => handleChange(key, e.target.value)}
          className={inputClasses}
          style={inputStyle(error)}
          aria-invalid={!!error}
          aria-describedby={error ? `${testId}-error` : undefined}
        />
        <FieldError testId={`${testId}-error`} error={error} />
      </div>
    );
  };

  /** Props shared by the three tab panels (`hidden` keeps them mounted). */
  const panelProps = (tab: TabId) => ({
    id: `mydata-panel-${tab}`,
    role: 'tabpanel' as const,
    'aria-labelledby': `mydata-tab-${tab}`,
    tabIndex: activeTab === tab ? 0 : -1,
    hidden: activeTab !== tab,
    className: 'space-y-4',
  });

  return (
    <div ref={dialogRef} className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={handleClose} />
      <Modal
        title="Мои данные"
        onClose={handleClose}
        testId="mydata-modal"
        fullScreenOnMobile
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
              data-testid="mydata-submit"
              onClick={() => void handleSubmit()}
              disabled={busy}
              className="px-4 py-2 text-sm rounded-lg text-white transition-colors disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              {busy ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        }
      >
        {/* The Modal body is a ROW (flex); tabs and the form must stack in a
            column so the tab strip sits above the active section. */}
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
        {/* Three equal columns, no horizontal scroll (#825), 44 px tall tabs. */}
        <div data-testid="mydata-tabs" className="shrink-0">
          <Tabs<TabId>
            tabs={MYDATA_TABS}
            active={activeTab}
            onChange={setActiveTab}
            ariaLabel="Разделы «Мои данные»"
            idPrefix="mydata"
            className="grid grid-cols-3 border-b px-2"
          />
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4" data-testid="mydata-form">
          {/* ── «Основное»: identity, account data, portrait ── */}
          <section {...panelProps('main')}>
            {hasCard && (
            <div className="flex items-center gap-4" data-testid="mydata-portrait-block">
              {avatarUrl ? (
                /* GH #301: optimized Image (spec §4.3). toAvatarSrc
                 * absolutizes the RELATIVE /api/v1/files/avatar/… path so
                 * the optimizer fetches it from the backend host. */
                <Image
                  data-testid="mydata-avatar-preview"
                  src={toAvatarSrc(avatarUrl)}
                  alt="Портрет"
                  width={64}
                  height={64}
                  className="w-16 h-16 rounded-full object-cover flex-shrink-0"
                />
              ) : (
                <div
                  data-testid="mydata-avatar-empty"
                  className="w-16 h-16 rounded-full flex items-center justify-center text-lg flex-shrink-0"
                  style={{ backgroundColor: 'var(--surface)', color: 'var(--ink-light)' }}
                >
                  {(form.first_name || 'А').charAt(0).toUpperCase()}
                </div>
              )}
              {/* Portrait changes need an active card (D7). */}
              {profile.has_staff && (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={portraitBusy}
                    className="px-3 py-1.5 text-xs rounded-lg border transition-colors disabled:opacity-50"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
                  >
                    {uploadAvatar.isPending ? 'Загрузка...' : 'Загрузить фото'}
                  </button>
                  {avatarUrl && (
                    <button
                      type="button"
                      data-testid="mydata-portrait-delete"
                      onClick={() => void handleDeleteAvatar()}
                      disabled={portraitBusy}
                      className="px-3 py-1.5 text-xs rounded-lg border transition-colors disabled:opacity-50"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      Удалить
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    data-testid="mydata-portrait-file"
                    onChange={(e) => void handleFileChange(e)}
                    className="hidden"
                  />
                </div>
              )}
            </div>
            )}

            {readOnlyField('role', 'Роль', profile.role)}
            {hasCard && nameField('first_name', 'Имя')}
            {hasCard && nameField('last_name', 'Фамилия')}

            {/* Positions: null = no card (no element); [] = «—». */}
            {profile.positions !== null &&
              readOnlyField(
                'positions',
                'Должности',
                profile.positions.length > 0 ? profile.positions.join(', ') : '—',
              )}

            {readOnlyField('phone', 'Телефон', profile.phone)}
            {readOnlyField('email', 'Почта', profile.email ?? '—')}

            {/* Master section: specialties and colour, read-only, only when present. */}
            {profile.master_section && (
              <div className="space-y-4" data-testid="mydata-master-block">
                {readOnlyField(
                  'specialties',
                  'Специализация',
                  profile.master_section.specialties.join(', '),
                )}
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="mydata-color" label="Цвет" />
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      data-testid="mydata-color-swatch"
                      className="w-5 h-5 rounded-full border flex-shrink-0"
                      style={{ backgroundColor: profile.master_section.color, borderColor: 'var(--line)' }}
                    />
                    <input
                      id="mydata-color"
                      data-testid="mydata-color"
                      type="text"
                      value={profile.master_section.color}
                      disabled
                      className={readOnlyClasses}
                      style={inputStyle()}
                    />
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ── «Личное» ── */}
          <section {...panelProps('personal')}>
            {MYDATA_MAIN_FIELDS.map(renderField)}
          </section>

          {/* ── «Паспорт» ── */}
          <section {...panelProps('passport')}>
            {MYDATA_PASSPORT_FIELDS.map(renderField)}
            {/* Placeholder row — v1 has no passport-file infrastructure
                (domain-rules/profile.md): disabled, no interaction. */}
            <div
              data-testid="mydata-passport-photo-placeholder"
              aria-disabled="true"
              className="rounded-lg border border-dashed px-3 py-2 text-sm select-none"
              style={{ borderColor: 'var(--line)', color: 'var(--ink-light)' }}
            >
              {PASSPORT_PHOTO_PLACEHOLDER}
            </div>
          </section>
        </div>
        </div>
      </Modal>
    </div>
  );
}

/* ── Modal shell — owns the profile query ─────────────────────────── */

/** A small centred status card (loading / error) with the shared backdrop.
 *  Both states are dismissible (fix-round issue 1): «Закрыть» → onClose and
 *  Escape closes, so a failed GET never leaves a stuck «Загрузка...». */
function StatusCard({
  testId,
  children,
  onClose,
}: {
  testId: string;
  children: React.ReactNode;
  onClose?: () => void;
}) {
  useEffect(() => {
    if (!onClose) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" />
      <div
        data-testid={testId}
        className="relative bg-white rounded-xl shadow-2xl px-6 py-5 text-sm max-w-sm w-full mx-4 space-y-3"
        style={{ backgroundColor: 'var(--white)', color: 'var(--ink-mid)' }}
      >
        {children}
        {onClose && (
          <div className="flex justify-end">
            <button
              type="button"
              data-testid={`${testId}-close`}
              onClick={onClose}
              className="px-4 py-2 text-sm rounded-lg border transition-colors"
              style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
            >
              Закрыть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function MyDataModal({ onClose }: MyDataModalProps) {
  const { data: profile, isError } = useMyProfile();

  // Fix-round issue 1 (BLOCKER): a failed GET /my (401/500/network) used to
  // fall through to a permanent, non-dismissible «Загрузка...». Render a
  // dismissible error state instead.
  if (isError) {
    return (
      <StatusCard testId="mydata-error" onClose={onClose}>
        <p style={{ color: 'var(--ink)' }}>Не удалось загрузить данные. Попробуйте позже.</p>
      </StatusCard>
    );
  }

  if (!profile) {
    // Loading is transient (the query either resolves or errors), but it is
    // still dismissible so a hung request can never trap the user.
    return (
      <StatusCard testId="mydata-loading" onClose={onClose}>
        <p>Загрузка...</p>
      </StatusCard>
    );
  }

  return <MyDataForm profile={profile} onClose={onClose} />;
}
