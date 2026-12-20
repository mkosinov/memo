'use client';

import { useState, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChannelSchema } from '@memo/api-client';
import type { Channel, ClientWithStats, ClientUpdate, DependencyNode, VisitorResponse } from '@memo/api-client';
import { ApiError, getClientVisitors, createVisitor, patchClient } from '@memo/api-client';
import { useDeleteVisitor } from '@/hooks/useVisitorsMutations';
import { DeleteDialog } from '@/app/components/DeleteDialog';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { useUI } from '@/contexts/UIContext';
import { qk } from '@/lib/queryKeys';
import { ClientStatistics } from '@/app/components/shared/record/blocks/ClientStatistics';
import {
  PhoneField,
  phoneCompact,
  phoneIsComplete,
  phoneErrorText,
  type PhoneFieldValue,
} from '@memo/phone/components';
import { DEFAULT_PHONE_COUNTRY, parseStoredPhone } from '@memo/phone';

// #480 §3.4: the channel value domain derives from the contract schema —
// the stored field stays a string (legacy values, backend issue #60), the
// guard narrows it for the strict ClientUpdate.channel (Channel | null).
const CHANNEL_VALUES = ChannelSchema.options;
const isKnownChannel = (v: string): v is Channel =>
  (CHANNEL_VALUES as readonly string[]).includes(v);

/** Select labels — values come from ChannelSchema.options (client order). */
const CHANNEL_LABELS: Record<Channel, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'Max',
};

/** Stored channel → select state: legacy garbage maps to '' (Не указан). */
function channelToState(stored: string | null | undefined): Channel | '' {
  return stored && isKnownChannel(stored) ? stored : '';
}

// GH #414 (spec §Форматирование, валидация, хранение); GH #649 — the
// completeness validator's messages, applied to a CHANGED number only. The
// filled case is the package's unified error formula via phoneErrorText —
// the SAME source the PhoneField renders inline («Некорректный номер —
// введите его в формате +{код} {шаблон страны}», dictionary template; strict
// semantics: the number IS invalid, not «maybe incomplete»). No second
// hand-written copy of the formula.
const PHONE_NO_COUNTRY_ERROR = 'Выберите страну из списка';

/** Widget state from a stored string — pristine until the user edits it
 *  (spec §Инициализация существующих значений). */
function storedToPhoneValue(stored: string | null | undefined): PhoneFieldValue {
  return { ...parseStoredPhone(stored), pristine: true };
}

export interface ClientInfoTabHandle {
  save: () => Promise<void>;
  cancel: () => void;
}

interface ClientInfoTabProps {
  client: ClientWithStats | null;
  mode?: 'view' | 'create';
  onSave: (data: ClientUpdate) => Promise<void>;
  onHasChanges?: (hasChanges: boolean) => void;
}

export const ClientInfoTab = forwardRef<ClientInfoTabHandle, ClientInfoTabProps>(function ClientInfoTab(
  { client, mode = 'view', onSave, onHasChanges },
  ref,
) {
  const [name, setName] = useState(client?.name || '');
  // GH #414: the phone is the PhoneField widget state — parsed from the
  // stored string on open; `pristine` marks the untouched value that saves
  // to the DB verbatim (byte-identical legacy spellings survive a save).
  const [phone, setPhone] = useState<PhoneFieldValue>(() => storedToPhoneValue(client?.phone));
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [email, setEmail] = useState(client?.email || '');
  const [channel, setChannel] = useState<Channel | ''>(() => channelToState(client?.channel));
  const [hasChanges, setHasChanges] = useState(false);
  const [notificationEnabled, setNotificationEnabled] = useState(client?.notification_enabled ?? true);
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationError, setNotificationError] = useState('');

  // ── Visitors render source — #324 Task 8 review fix ───────────────────
  // The list now renders FROM REACT-QUERY (the ['visitors', clientId] family
  // — the same key the deferred-delete hook snapshots/restores), replacing
  // the former effect-driven local fetch: for a deferred delete the card and
  // the conveyor must share ONE state — the optimistic removal, the undo
  // restore and the commit invalidation then converge the visible rows by
  // construction (mirrors the tags/photos surfaces whose tables render from
  // their query families).
  const queryClient = useQueryClient();
  const { data: visitors = [], isLoading: visitorsLoading } = useQuery({
    queryKey: qk.visitors(client?.id ?? ''),
    queryFn: () => getClientVisitors(client!.id),
    enabled: mode === 'view' && !!client,
  });
  const [showVisitorForm, setShowVisitorForm] = useState(false);
  const [newVisitorName, setNewVisitorName] = useState('');
  const [newVisitorAge, setNewVisitorAge] = useState('');

  useEffect(() => {
    setName(client?.name || '');
    setPhone(storedToPhoneValue(client?.phone));
    setPhoneError(null);
    setEmail(client?.email || '');
    setChannel(channelToState(client?.channel));
    setHasChanges(false);
    setNotificationEnabled(client?.notification_enabled ?? true);
    setNotificationError('');
  }, [client]);

  const changeNotificationEnabled = async (enabled: boolean) => {
    if (!client || notificationSaving) return;
    const previous = notificationEnabled;
    setNotificationEnabled(enabled);
    setNotificationSaving(true);
    setNotificationError('');
    try {
      const saved = await patchClient(client.id, { notification_enabled: enabled });
      setNotificationEnabled(saved.notification_enabled);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.client(client.id) }),
        queryClient.invalidateQueries({ queryKey: qk.clients }),
      ]);
    } catch (error) {
      setNotificationEnabled(previous);
      setNotificationError(parseApiError(error).message);
    } finally { setNotificationSaving(false); }
  };

  // (Visitors need no reset effect — the query key swap refetches on its own.)

  const handleChange = useCallback(() => setHasChanges(true), []);

  // Every widget edit flips the dirty flag and clears a stale inline error
  // (re-validation happens at save time).
  const handlePhoneChange = useCallback(
    (value: PhoneFieldValue) => {
      setPhone(value);
      setPhoneError(null);
      handleChange();
    },
    [handleChange],
  );

  const handleSave = useCallback(async () => {
    // GH #414 (spec §Форматирование, валидация, хранение): the phone payload
    // — PRISTINE value goes to the DB AS STORED (no re-canonicalization, no
    // completeness check); a CHANGED number is validated and saved as the
    // compact «+<код><нац.>»; a CLEARED number saves as null (phone is
    // nullable). An invalid CHANGED number blocks the save with the inline
    // message below the field.
    let phonePayload: string | null;
    if (phone.pristine) {
      phonePayload = client?.phone || null;
    } else if (phone.national === '') {
      phonePayload = null;
    } else if (phone.country === null) {
      setPhoneError(PHONE_NO_COUNTRY_ERROR);
      return; // blocked — the parent modal's PUT never fires
    } else if (!phoneIsComplete(phone)) {
      setPhoneError(phoneErrorText(phone, DEFAULT_PHONE_COUNTRY));
      return; // blocked — the parent modal's PUT never fires
    } else {
      phonePayload = phoneCompact(phone);
    }

    await onSave({
      name: name || null,
      phone: phonePayload,
      email: email || null,
      channel: isKnownChannel(channel) ? channel : null,
    });
    setHasChanges(false);
  }, [name, phone, email, channel, client, onSave]);

  const handleCancel = useCallback(() => {
    setName(client?.name || '');
    setPhone(storedToPhoneValue(client?.phone));
    setPhoneError(null);
    setEmail(client?.email || '');
    setChannel(channelToState(client?.channel));
    setHasChanges(false);
  }, [client]);

  // Expose save/cancel to parent via ref
  useImperativeHandle(ref, () => ({ save: handleSave, cancel: handleCancel }), [handleSave, handleCancel]);

  // Notify parent when hasChanges changes
  useEffect(() => { onHasChanges?.(hasChanges); }, [hasChanges, onHasChanges]);

  const handleCreateVisitor = useCallback(async () => {
    if (!newVisitorName.trim() || !client) return;
    const age = newVisitorAge ? Number(newVisitorAge) : undefined;
    await createVisitor({ client_id: client.id, name: newVisitorName.trim(), age });
    setNewVisitorName('');
    setNewVisitorAge('');
    setShowVisitorForm(false);
    // Refresh the visitors query — the render source (#324 review fix:
    // the local setVisitors mirror is gone; invalidate the SAME family the
    // deferred-delete conveyor snapshots).
    await queryClient.invalidateQueries({ queryKey: qk.visitors(client.id) });
  }, [newVisitorName, newVisitorAge, client, queryClient]);

  // ── #324 Task 8: visitor delete on the deferred conveyor ──────────────
  // The × button goes through removeVisitor (dry-run first): a visit-less
  // visitor → 204 → optimistic row removal + 5s undo ring; with visits →
  // 409 rejection here → park the tree + open DeleteDialog «Посещения: N
  // будут удалены». NO instant delete path remains (bare DELETE → 422).
  // Review fix: the card renders from the ['visitors', clientId] query —
  // the hook's optimistic remove, UNDO RESTORE and commit invalidation all
  // converge the visible rows (no local list mirror to drift out of sync).
  const { removeVisitor, removeVisitorResolved } = useDeleteVisitor();
  const { showToast } = useUI();
  const [deleteTarget, setDeleteTarget] = useState<{ visitor: VisitorResponse; deps: DependencyNode[] } | null>(null);

  const handleDeleteVisitor = useCallback(async (visitor: VisitorResponse) => {
    try {
      // 204 → the hook removed the row from the query caches — the card's
      // useQuery observer re-renders it away at once (the ring's promise).
      await removeVisitor(visitor);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.dependencies) {
        setDeleteTarget({ visitor, deps: err.dependencies });
        return;
      }
      // Non-409 dry-run errors keep their error-toast surface.
      showToast(parseApiError(err).message, 'error');
    }
  }, [removeVisitor, showToast]);

  const handleDeleteVisitorResolved = useCallback(
    (visitor: VisitorResponse, resolutions: Record<string, string>, deps: DependencyNode[]) => {
      // Enqueue is synchronous — the hook's optimistic removal re-renders
      // the card, the dialog closes at once.
      void removeVisitorResolved(visitor, resolutions, deps);
    },
    [removeVisitorResolved],
  );

  const inputClass = 'w-full rounded-lg border px-3 py-2 text-sm bg-white';
  const inputStyle = { borderColor: 'var(--line)' };

  return (
    <div className="space-y-4 p-4">
      {mode === 'view' && client && <section className="rounded border p-3">
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Автоматические уведомления</span>
          <input type="checkbox" role="switch" data-testid="client-notification-enabled"
            checked={notificationEnabled} disabled={notificationSaving}
            onChange={event => void changeNotificationEnabled(event.target.checked)} />
        </label>
        {notificationError && <p role="alert" className="mt-2 text-sm text-red-600">{notificationError}</p>}
      </section>}
      {/* Contact data group */}
      <div>
        <h4 className="text-xs font-medium text-ink-mid mb-2">Контактные данные</h4>
        {/* GH #414 visual-gate fix: the composite PhoneField (country
            selector ~109px + remainder + ×) does not fit a single cell of
            this grid — at 1280×800 the modal content is 464px and an
            md:grid-cols-3 cell is 144px, leaving the remainder input ~16px
            (unreadable digits). The phone takes a dedicated full-width row
            (span 2 of the 2-col base grid, all 3 on md+) after the plain
            inputs; col-span-2 at md (304px) would still leave only ~165px,
            so the full row is the minimal layout that reaches the ≥200px
            input gate. */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="client-name" className="text-xs font-medium text-ink-mid block mb-1">Имя</label>
            <input
              id="client-name"
              className={inputClass}
              style={inputStyle}
              value={name}
              onChange={e => {
                setName(e.target.value);
                handleChange();
              }}
            />
          </div>
          <div>
            <label htmlFor="client-channel" className="text-xs font-medium text-ink-mid block mb-1">Канал</label>
            <select
              id="client-channel"
              className={`${inputClass} appearance-none`}
              style={inputStyle}
              value={channel}
              onChange={e => {
                // Options are the contract channels — narrow the DOM string
                // through the schema-derived list (#480 §3.4).
                setChannel(isKnownChannel(e.target.value) ? e.target.value : '');
                handleChange();
              }}
            >
              <option value="">Не указан</option>
              {CHANNEL_VALUES.map((value) => (
                <option key={value} value={value}>{CHANNEL_LABELS[value]}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="client-email" className="text-xs font-medium text-ink-mid block mb-1">Email</label>
            <input
              id="client-email"
              className={inputClass}
              style={inputStyle}
              value={email}
              onChange={e => {
                setEmail(e.target.value);
                handleChange();
              }}
            />
          </div>
          <div className="col-span-2 md:col-span-3">
            <label htmlFor="client-phone" className="text-xs font-medium text-ink-mid block mb-1">Телефон</label>
            {/* GH #414: PhoneField composite — country selector + grouped
                national remainder; inline completeness error under the field
                (changed numbers only) per the screen's error pattern. */}
            <PhoneField
              id="client-phone"
              value={phone}
              onChange={handlePhoneChange}
              inputTestId="client-phone-input"
            />
            {phoneError && (
              <span role="alert" className="text-xs block mt-1" style={{ color: 'var(--danger)' }}>
                {phoneError}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Statistics group (read-only, view mode only) */}
      {mode === 'view' && client && (
        <ClientStatistics
          stats={{
            recordsCount: client.records_count,
            missedRecords: client.missed_records,
            lastRecord: client.last_record,
            totalPaid: client.total_paid,
          }}
        />
      )}

      {/* Dates group (read-only, view mode only) */}
      {mode === 'view' && client && (
      <div>
        <h4 className="text-xs font-medium text-ink-mid mb-2">Даты</h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <span className="text-xs text-ink-light">Создан: </span>
            <span className="text-sm">
              {new Date(client.created_at).toLocaleDateString('ru-RU')}
            </span>
          </div>
          <div>
            <span className="text-xs text-ink-light">Обновлён: </span>
            <span className="text-sm">
              {new Date(client.updated_at).toLocaleDateString('ru-RU')}
            </span>
          </div>
        </div>
      </div>
      )}

      {/* Visitors section (view mode only) */}
      {mode === 'view' && client && (
      <div>
        <h4 className="text-xs font-medium text-ink-mid mb-2">Посетители</h4>
        <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--line)' }}>
          {visitorsLoading ? (
            <div className="text-xs text-ink-light">Загрузка...</div>
          ) : visitors.length === 0 && !showVisitorForm ? (
            <div className="text-xs text-ink-light">Нет посетителей</div>
          ) : (
            visitors.map((visitor) => (
              <div key={visitor.id} className="flex items-center justify-between text-sm py-1" data-testid="visitor-row">
                <span>
                  {visitor.name}
                  {visitor.age != null ? ` (${visitor.age} лет)` : ' (взр.)'}
                </span>
                <button
                  onClick={() => handleDeleteVisitor(visitor)}
                  className="text-red-400 hover:text-red-500 text-xs"
                  aria-label="Удалить посетителя"
                >
                  ×
                </button>
              </div>
            ))
          )}

          {showVisitorForm ? (
            <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--line)' }}>
              <div>
                <label htmlFor="visitor-name" className="text-xs font-medium text-ink-mid block mb-1">Имя</label>
                <input
                  id="visitor-name"
                  type="text"
                  className={inputClass}
                  style={inputStyle}
                  value={newVisitorName}
                  onChange={(e) => setNewVisitorName(e.target.value)}
                  data-testid="input-visitor-name"
                />
              </div>
              <div>
                <label htmlFor="visitor-age" className="text-xs font-medium text-ink-mid block mb-1">Возраст (опционально)</label>
                <input
                  id="visitor-age"
                  type="number"
                  className={inputClass}
                  style={inputStyle}
                  value={newVisitorAge}
                  onChange={(e) => setNewVisitorAge(e.target.value)}
                  data-testid="input-visitor-age"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleCreateVisitor}
                  className="px-3 py-1.5 text-xs text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand, #004D56)' }}
                  data-testid="btn-create-visitor"
                >
                  Создать
                </button>
                <button
                  onClick={() => {
                    setShowVisitorForm(false);
                    setNewVisitorName('');
                    setNewVisitorAge('');
                  }}
                  className="px-3 py-1.5 text-xs text-ink-mid rounded-lg hover:bg-gray-100"
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setShowVisitorForm(true)}
              className="text-brand text-xs hover:underline"
            >
              + Добавить посетителя
            </button>
          )}
        </div>
      </div>
      )}

      {/* Visitor delete dialog — GH #324 Task 8 (spec §9.3): opened on the
          dry-run 409; the confirm enqueues the cascade deferred delete
          (enqueue is synchronous — BOTH expected groups travel in the
          commit) and the dialog closes immediately via onDone. Visitors
          never hit Mode B — the visits tree's only allowed action is
          cascade. */}
      {deleteTarget && (
        <DeleteDialog
          entityName={deleteTarget.visitor.name}
          entityType="visitor"
          entityId={deleteTarget.visitor.id}
          dependencies={deleteTarget.deps}
          onResolve={async (_id, resolutions) => {
            // Enqueue is synchronous — no await, the dialog closes at once.
            handleDeleteVisitorResolved(deleteTarget.visitor, resolutions, deleteTarget.deps);
          }}
          onArchive={async () => { /* visitors have no archive flow — never Mode B */ }}
          onDone={() => setDeleteTarget(null)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
});
