'use client';

import React, { useState, useCallback } from 'react';
import { parseStoredPhone, phoneIsComplete } from '@memo/phone';
import PhoneInput, { type PickedClient } from '@/app/components/shared/PhoneInput';
import { StepperInput } from '@/app/components/shared/StepperInput';
import { getClientsPaged, ChannelSchema } from '@memo/api-client';
import type { Channel } from '@memo/api-client';
import type { Tariff } from '@memo/domain';
import type { CreateRecordInput } from '@/hooks/useRecordMutations';
import { useQuery } from '@tanstack/react-query';
import { getClientVisitors } from '@memo/api-client';
import { qk } from '@/lib/queryKeys';
import { VisitorSuggestions } from '@/app/components/shared/record/VisitorSuggestions';
import { resolveDefaultTariff } from '@/lib/tariff-resolver';

function PickedClientVisitorSuggestions({
  clientId,
  ...props
}: Omit<React.ComponentProps<typeof VisitorSuggestions>, 'visitors'> & { clientId: string }) {
  const { data = [] } = useQuery({
    queryKey: qk.visitors(clientId),
    queryFn: () => getClientVisitors(clientId),
  });

  return <VisitorSuggestions {...props} visitors={data.map((visitor) => [visitor.id, visitor] as const)} />;
}

interface NewVisitor {
  tempId: string;
  visitor_id?: string;
  name: string;
  age: string;
  tariffId: string;
}

/** Contract channel guard — narrows select change events (#480 §3.4). */
function isChannel(value: string): value is Channel {
  return (ChannelSchema.options as readonly string[]).includes(value);
}

/** Record submit payload — disjoint pick/unpicked union, defined once by
 *  the mutations hook (single source of truth for the save contract). */
export type NewRecordSubmitData = CreateRecordInput;

interface NewRecordTabProps {
  serviceTariffs: Tariff[];
  onSubmit: (data: NewRecordSubmitData) => void;
  showToast: (message: string) => void;
}

export function NewRecordTab({ serviceTariffs, onSubmit, showToast }: NewRecordTabProps) {
  const [pickedClient, setPickedClient] = useState<PickedClient | null>(null);
  const [phone, setPhone] = useState('');
  // «Без страны» with visible digits (out-of-list paste, GH #414 fix):
  // PhoneInput lifts this flag next to the compact — the compact alone is ''
  // in that state (indistinguishable from empty) and must not reach the
  // create path as a silent phone-less client.
  const [phoneNoCountry, setPhoneNoCountry] = useState(false);
  const [name, setName] = useState('');
  const [notify, setNotify] = useState(true);
  // #480 §3.4: typed against the contract union; the option list below stays
  // EXPLICIT (UI order telegram/max/whatsapp ≠ ChannelSchema declaration).
  const [channel, setChannel] = useState<Channel>('telegram');
  const [visitors, setVisitors] = useState<NewVisitor[]>([]);
  const [seatsCount, setSeatsCount] = useState(1);
  // #834: the record note — the backend has always accepted a comment at
  // creation; the form simply never had the field (it could only be typed
  // after the record existed, in its details).
  const [comment, setComment] = useState('');

  // GH #221: picking a suggestion binds the record to that client by id —
  // phone + name freeze read-only (decision 10: editing a client's name
  // belongs to the client card). × detaches the pick and restores typing.
  const handlePick = useCallback((client: PickedClient) => {
    setPickedClient(client);
    setVisitors((rows) => rows.filter((row) => !row.visitor_id));
  }, []);

  const handleClearPick = useCallback(() => {
    setPickedClient(null);
    setVisitors((rows) => rows.filter((row) => !row.visitor_id));
    setPhone('');
    setName('');
  }, []);

  // Compact «+<код><нац. цифры>» (GH #414): PhoneInput's onInputValueChange
  // lifts the compact of the selected country + typed remainder ('' in the
  // «no country» state and on a pick) — the unpicked save payload carries
  // it verbatim to the hook's сверка.
  const handlePhoneInput = useCallback((value: string) => {
    setPhone(value);
  }, []);

  // Stable search identity (RemoteSearchSelect memoizes `search` on it) —
  // an inline lambda here would churn the debounce closure every render.
  const searchClients = useCallback(
    ({ phone: digits, per_page }: { phone: string; per_page: number }) =>
      getClientsPaged({ phone: digits, per_page }).then((r) => r.items),
    [],
  );

  const addVisitor = useCallback(() => {
    setVisitors((prev) => [
      ...prev,
      // GH #284: default via the single resolver (empty age → adult side).
      {
        tempId: crypto.randomUUID(),
        name: '',
        age: '',
        tariffId: resolveDefaultTariff(serviceTariffs, null)?.id ?? '',
      },
    ]);
  }, [serviceTariffs]);

  const removeVisitor = useCallback((tempId: string) => {
    setVisitors((prev) => prev.filter((v) => v.tempId !== tempId));
  }, []);

  const updateVisitor = useCallback((tempId: string, field: keyof NewVisitor, value: string) => {
    setVisitors((prev) =>
      prev.map((v) => (v.tempId === tempId ? { ...v, [field]: value, visitor_id: field === 'name' ? undefined : v.visitor_id } : v)),
    );
  }, []);

  // GH #284 (spec §2.5): ANY age change re-substitutes the tariff via the
  // resolver — including clobbering a manual pick (owner decision, no undo).
  const updateVisitorAge = useCallback((tempId: string, age: string, currentTariffId: string) => {
    setVisitors((prev) =>
      prev.map((v) => {
        if (v.tempId !== tempId) return v;
        const resolved = resolveDefaultTariff(serviceTariffs, age === '' ? null : Number(age));
        // Only the typed age belongs to this row — resolve per visitor age.
        return { ...v, age, tariffId: resolved?.id ?? currentTariffId };
      }),
    );
  }, [serviceTariffs]);

  const handleSubmit = useCallback(() => {
    // If there are visitors, validate tariff is selected
    if (visitors.length > 0) {
      const hasMissingTariff = visitors.some((v) => !v.tariffId);
      if (hasMissingTariff && serviceTariffs.length > 0) {
        showToast('Выберите тариф для каждого посетителя');
        return;
      }
    }

    // Picked → bind by id; unpicked → the lifted COMPACT «+<код><нац.>» +
    // typed name name the (possibly new) client (spec #414 §Поиск и
    // привязка клиента). The `kind` tag makes the two branches disjoint
    // payloads, not placeholder empties.
    if (pickedClient) {
      onSubmit({
        kind: 'picked',
        client_id: pickedClient.id,
        visitors,
        notify,
        channel,
        seats: seatsCount,
        comment,
      });
    } else {
      // «Без страны» with digits (GH #414 fix — architect decision, spec
      // §Граничные случаи): an out-of-list international paste leaves the
      // number unbound, and its compact lift is '' BY DESIGN, so the
      // completeness guard below cannot catch it. Block BEFORE anything is
      // fetched or created, with the PhoneField message (client-card /
      // staff parity). An EMPTY field (no digits) stays allowed as today —
      // the phone-less quick-add predates #221 (spec §10).
      if (phoneNoCountry) {
        showToast('Выберите страну из списка');
        return; // nothing fetched, nothing created
      }
      // Completeness guard (GH #221 §2 decision 11 / #414 §Форматирование;
      // GH #649 — the package's parseStoredPhone + phoneIsComplete, the app
      // owns no phone-library code here): the lifted compact must parse as a
      // complete valid number OF ITS OWN country (parsed from the «+» —
      // a valid KZ/BY record passes; no hardcoded default country) before
      // anything is fetched or created (the compact is country-bound by
      // construction — a '' lift is the no-country/pick state). Picked
      // clients are never validated (stored data).
      // An EMPTY phone is NOT guarded: the phone-less quick-add predates
      // #221 (spec §10 — write paths untouched) and must keep working; the
      // guard targets TYPED-BUT-INCOMPLETE numbers only (its message says
      // «возможно, он введён не полностью»).
      if (phone.trim() && !phoneIsComplete(parseStoredPhone(phone))) {
        showToast('Проверьте номер телефона — возможно, он введён не полностью');
        return; // nothing fetched, nothing created
      }
      const trimmedName = name.trim();
      if (!trimmedName) {
        showToast('Укажите имя клиента');
        return;
      }
      onSubmit({
        kind: 'unpicked',
        phone,
        name: trimmedName,
        client_id: null,
        visitors,
        notify,
        channel,
        seats: seatsCount,
        comment,
      });
    }
  }, [phone, phoneNoCountry, name, pickedClient, visitors, notify, channel, seatsCount, comment, onSubmit, showToast, serviceTariffs]);

  // #808: inputs/selects are ≥44px tall below md (touch targets); desktop
  // padding (px-3 py-2) unchanged.
  const inputClass = 'w-full rounded-lg border px-3 py-2 text-sm bg-white max-md:min-h-11';
  const inputStyle = { borderColor: 'var(--line)' };

  return (
    <div className="space-y-4 p-4" data-testid="new-record-tab">
      {/* Phone — adaptive-mask typeahead (GH #221) */}
      <PhoneInput
        onSearch={searchClients}
        onPick={handlePick}
        onClear={handleClearPick}
        picked={pickedClient}
        onInputValueChange={handlePhoneInput}
        onNoCountryDigits={setPhoneNoCountry}
      />

      {/* Name — editable only for an unpicked (new) client; when a client is
          picked it displays the stored name read-only */}
      <div>
        <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="record-name">
          Имя
        </label>
        <input
          id="record-name"
          type="text"
          className={inputClass}
          style={{
            ...inputStyle,
            // #808 acceptance: a picked client freezes the name — muted text
            // and no caret, so the read-only state is visible on a phone.
            ...(pickedClient
              ? { color: 'var(--ink-light, #9ca3af)', caretColor: 'transparent' }
              : {}),
          }}
          value={pickedClient ? pickedClient.name || '' : name}
          onChange={(e) => setName(e.target.value)}
          readOnly={pickedClient !== null}
          data-testid="input-client-name"
        />
      </div>

      {/* Seats — the shared stepper (owner request 18.12): visible − / +
          on touch (native number spinners are desktop-only) and no
          stuck-«0» — an emptied field restores the last valid value on
          blur instead of snapping to 0 mid-edit. Desktop uses the same
          component, so the zero flaw is fixed there too. */}
      <div>
        <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="record-seats">
          Мест
        </label>
        <StepperInput
          value={seatsCount}
          onChange={setSeatsCount}
          min={1}
          max={10}
          id="record-seats"
          testId="input-seats"
          decrementLabel="Убрать место"
          incrementLabel="Добавить место"
        />
        {visitors.length > 0 && (
          <div className="text-[10px] mt-1" style={{ color: 'var(--ink-light)' }}>
            именованные посетители занимают места, остаток — гостями
          </div>
        )}
      </div>

      {/* Visitors — starts empty, shown after "Добавить посетителя" click */}
      <div>
        <h4 className="text-xs font-medium text-ink-mid mb-2">Посетители</h4>
        {visitors.map((visitor, index) => (
          <div key={visitor.tempId} className="flex items-center gap-2 mb-2 max-md:flex-wrap" data-testid="visitor-form-row">
            <input
              type="text"
              placeholder={`Посетитель ${index + 1}`}
              className="flex-1 rounded-lg border px-3 py-2 text-sm max-md:min-h-11 max-md:w-full max-md:flex-none"
              style={inputStyle}
              value={visitor.name}
              onChange={(e) => updateVisitor(visitor.tempId, 'name', e.target.value)}
            />
            {pickedClient && (
              <PickedClientVisitorSuggestions
                clientId={pickedClient.id}
                name={visitor.name}
                selectedId={visitor.visitor_id}
                usedIds={new Set(visitors.map((row) => row.visitor_id))}
                onSelect={(id, selected) => {
                  setVisitors((rows) => rows.map((row) => row.tempId === visitor.tempId ? {
                    ...row,
                    visitor_id: id,
                    name: selected.name,
                    age: selected.age?.toString() ?? '',
                    tariffId: resolveDefaultTariff(serviceTariffs, selected.age)?.id ?? row.tariffId,
                  } : row));
                }}
              />
            )}
            <input
              type="number"
              placeholder="Возраст"
              className="w-20 rounded-lg border px-3 py-2 text-sm max-md:min-h-11"
              style={inputStyle}
              value={visitor.age}
              disabled={!!visitor.visitor_id}
              onChange={(e) => updateVisitorAge(visitor.tempId, e.target.value, visitor.tariffId)}
            />
            <select
              className="w-28 rounded-lg border px-2 py-2 text-sm max-md:min-h-11"
              style={inputStyle}
              value={visitor.tariffId}
              onChange={(e) => updateVisitor(visitor.tempId, 'tariffId', e.target.value)}
            >
              {serviceTariffs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
            <button
              onClick={() => removeVisitor(visitor.tempId)}
              className="text-red-400 hover:text-red-500 text-sm max-md:min-h-11 max-md:min-w-11 max-md:flex max-md:items-center max-md:justify-center"
              aria-label="Удалить посетителя"
            >
              ×
            </button>
          </div>
        ))}
        <button
          onClick={addVisitor}
          className="text-brand text-xs hover:underline max-md:min-h-11 max-md:flex max-md:items-center max-md:text-sm"
        >
          + Добавить посетителя
        </button>
      </div>

      {/* Comment — #834: the record note at creation (the details view could
          always edit it afterwards; the backend accepts it from day one) */}
      <div>
        <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="record-comment">
          Комментарий
        </label>
        <textarea
          id="record-comment"
          rows={2}
          className={inputClass}
          style={inputStyle}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Например: придут с ребёнком, оплата на месте"
          data-testid="input-record-comment"
        />
      </div>

      {/* Channel — always visible */}
      <div>
        <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="record-channel">
          Предпочитаемый мессенджер
        </label>
        <select
          id="record-channel"
          className={inputClass}
          style={inputStyle}
          value={channel}
          onChange={(e) => {
            // Options are contract channels — narrow the DOM string through
            // the schema-derived set (#480 §3.4).
            if (isChannel(e.target.value)) setChannel(e.target.value);
          }}
          data-testid="select-channel"
        >
          <option value="telegram">Telegram</option>
          <option value="max">MAX</option>
          <option value="whatsapp">WhatsApp</option>
        </select>
      </div>

      {/* Notifications */}
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm cursor-pointer max-md:min-h-11">
          <input
            type="checkbox"
            checked={notify}
            onChange={(e) => setNotify(e.target.checked)}
            className="rounded max-md:h-6 max-md:w-6"
            aria-describedby={notify ? "record-notifications-channel" : undefined}
            data-testid="checkbox-notifications"
          />
          отправить оповещение
        </label>
      </div>

      {notify && (
        <p id="record-notifications-channel" className="text-xs text-ink-mid">
          {channel === 'max'
            ? 'Сначала отправим в MAX. При подтверждённом отказе попробуем другой канал.'
            : 'Канал отправки Memo выбирает автоматически.'}
        </p>
      )}

      {/* Submit */}
      <button
        onClick={handleSubmit}
        className="w-full py-2.5 text-sm font-medium text-white rounded-lg transition-colors max-md:min-h-11 max-md:flex max-md:items-center max-md:justify-center"
        style={{ backgroundColor: 'var(--brand, #004D56)' }}
        data-testid="btn-create-record"
      >
        Создать запись
      </button>
    </div>
  );
}
