'use client';

import { MasterPicker } from '@/app/components/shared/MasterPicker';
import { useIsMobile } from '@/hooks/useIsMobile';
import { Combobox, type ComboboxOption } from '@/app/components/shared/Combobox';
import type { Master, Service, Location } from '@memo/domain';

/**
 * Controlled field values shared by both wirings (GH #280): edit feeds them
 * from the activity-prop-synced state, create from a local draft.
 */
export interface ActivityFormValues {
  /** datetime-local value 'YYYY-MM-DDTHH:MM'. */
  startDateTime: string;
  /** Duration display string «ЧЧ:ММ». */
  durationStr: string;
  isPrivate: boolean;
  serviceId: string;
  /** Create draft may be empty until autofilled from the service/location. */
  capacity: number | '';
  masterId: string;
  /** Single-mode (edit combobox) value; ignored by the multi checkbox group. */
  locationId: string;
}

/**
 * GH #595 §4.1: the location field wiring branches by mode — edit keeps the
 * single-select Combobox (markup byte-identical), create renders a checkbox
 * group (fieldset/legend, one <label>+checkbox per directory row).
 */
export type LocationFieldBinding =
  | { mode: 'single'; onLocationChange: (locationId: string) => void }
  | { mode: 'multi'; ids: string[]; onToggle: (locationId: string) => void };

interface ActivityFormProps {
  values: ActivityFormValues;
  services: Service[];
  masters: Master[];
  locations: Location[];
  /** Raw-value callbacks — mode semantics (instant patch vs local draft) live in the wrapper. */
  onDateTimeChange: (value: string) => void;
  onDurationChange: (value: string) => void;
  onPrivateToggle: () => void;
  onServiceChange: (serviceId: string) => void;
  onCapacityChange: (value: string) => void;
  onMasterChange: (masterId: string) => void;
  /** GH #595: location field wiring — 'single' (edit) or 'multi' (create). */
  locationField: LocationFieldBinding;
  /**
   * GH #595 §4.2: 2+ selected locations hide the capacity input (each created
   * activity takes its own location default); `capacityHint` renders in its
   * place, aria-live="polite" (a disabled button does not announce its reason).
   */
  capacityHidden?: boolean;
  capacityHint?: string;
  /**
   * GH #595 §4.3: the create tab locks every field and checkbox for the whole
   * N-request flight (saving until allSettled). Edit mode never passes it.
   */
  disabled?: boolean;
  /** data-testid on the root wrapper (Task-1 pattern: `settings-tab` today). */
  containerTestId?: string;
  /**
   * GH #280 create-mode anchors: a set field replaces the edit-mode anchor on
   * that element (e.g. `create-datetime`); an unset field keeps the edit
   * default, so edit-mode DOM is byte-identical. `tariffs`, the combobox
   * containers and the capacity hint have NO edit default — the attribute
   * renders only when set.
   */
  testIds?: ActivityFormTestIds;
}

/** Optional per-element testid overrides (see {@link ActivityFormProps.testIds}). */
export interface ActivityFormTestIds {
  datetime?: string;           // default 'input-datetime'
  duration?: string;           // default 'input-duration'
  privateToggle?: string;      // default 'toggle-private'
  capacity?: string;           // default 'input-capacity'
  tariffs?: string;            // no default (edit renders no tariffs testid)
  serviceContainer?: string;   // no default (Combobox containerTestId)
  masterContainer?: string;    // no default (MasterPicker containerTestId)
  locationContainer?: string;  // no default (fieldset in multi mode / Combobox containerTestId)
  /** No default — rendered only in create multi-location mode (capacityHidden). */
  capacityHint?: string;
}

/**
 * Shared rows 1–3 of the activity settings form (GH #280): datetime + duration
 * + private toggle; service + age (read-only) + capacity + tariffs; master +
 * location. Markup extracted verbatim from SettingsTab (the эталон) — the
 * edit/create difference is entirely in the props wiring, never in markup.
 */
export function ActivityForm({
  values,
  services,
  masters,
  locations,
  onDateTimeChange,
  onDurationChange,
  onPrivateToggle,
  onServiceChange,
  onCapacityChange,
  onMasterChange,
  locationField,
  capacityHidden,
  capacityHint,
  disabled,
  containerTestId,
  testIds,
}: ActivityFormProps) {
  const { isMobile } = useIsMobile();
  const serviceOptions: ComboboxOption[] = services.map((s) => ({ value: s.id, label: s.name }));
  const locationOptions: ComboboxOption[] = locations.map((l) => ({
    value: l.id,
    label: l.kind === 'art_point' ? `Арт-поинт · ${l.title}` : l.title,
    searchText: l.shortTitle ? `${l.title} ${l.shortTitle}` : l.title,
  }));

  // Selected service for display (domain Service carries tariffs, GH #142)
  const selectedService = services.find((s) => s.id === values.serviceId);
  const selectedLocationIds = locationField.mode === 'single' ? [values.locationId] : locationField.ids;
  const includesArtPoint = locations.some((location) =>
    selectedLocationIds.includes(location.id) && location.kind === 'art_point');

  // Age display: if maxAge > 0 → "{minAge}–{maxAge}", else → "{minAge}+"
  const ageDisplay = selectedService
    ? Number(selectedService.maxAge) > 0
      ? `${selectedService.minAge}–${selectedService.maxAge}`
      : `${selectedService.minAge}+`
    : null;

  // #808: inputs/selects are ≥44px tall below md (touch targets); desktop
  // padding (px-3 py-2) unchanged.
  const inputClass =
    'w-full rounded-lg border px-3 py-2 text-sm bg-white max-md:min-h-11';
  const inputStyle = { borderColor: 'var(--line)' };

  return (
    <div className="space-y-4 p-4 max-md:grid max-md:grid-cols-12 max-md:gap-x-3 max-md:gap-y-4 max-md:space-y-0" data-testid={containerTestId}>
      {/* Desktop: date/time alone. Mobile: date/time + private switch. */}
      <div className="min-w-0 max-md:order-1 max-md:col-span-9" data-testid="settings-row-datetime">
        <label className="text-xs font-medium text-ink-mid block mb-1">
          Дата и время
        </label>
        <input
          id="settings-datetime"
          type="datetime-local"
          className={`${inputClass} min-w-0 max-md:px-2`}
          style={inputStyle}
          value={values.startDateTime}
          onChange={(e) => onDateTimeChange(e.target.value)}
          disabled={disabled}
          data-testid={testIds?.datetime ?? 'input-datetime'}
        />
      </div>

      {/* Row 2: Service */}
      <div className="flex-1 min-w-0 max-md:order-3 max-md:col-span-12" data-testid="select-service">
        <label className="text-xs font-medium text-ink-mid block mb-1">
          Услуга
        </label>
        <Combobox
          clearLabel="Выберите"
          value={values.serviceId}
          options={serviceOptions}
          onChange={(v) => onServiceChange(v)}
          className={inputClass}
          ariaLabel="Услуга"
          disabled={disabled}
          containerTestId={testIds?.serviceContainer}
        />
      </div>

      {/* Desktop keeps the private/duration row; mobile promotes both
          children into their respective grid rows without duplicating inputs. */}
      <div className="flex gap-3 items-start max-md:contents" data-testid="settings-row-private-duration">
        <div className="flex flex-col items-start gap-1.5 flex-1 min-w-0 max-md:order-2 max-md:col-span-3 max-md:items-center">
          <span className="text-xs font-medium text-ink-mid">Приватное</span>
          <button
            type="button"
            role="switch"
            aria-checked={values.isPrivate}
            onClick={onPrivateToggle}
            disabled={disabled}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors max-md:mt-2 ${
              values.isPrivate ? 'bg-brand' : 'bg-ink-faint'
            }`}
            data-testid={testIds?.privateToggle ?? 'toggle-private'}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                values.isPrivate ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
        <div className={`flex-1 min-w-0 max-md:order-5 ${capacityHidden ? 'max-md:col-span-6' : 'max-md:col-span-4'}`}>
          <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="settings-duration">
            Длительность
          </label>
          <input
            id="settings-duration"
            type="text"
            placeholder="ЧЧ:ММ"
            className={inputClass}
            style={inputStyle}
            value={values.durationStr}
            onChange={(e) => onDurationChange(e.target.value)}
            disabled={disabled}
            data-testid={testIds?.duration ?? 'input-duration'}
          />
          {includesArtPoint && (
            <span className="text-xs text-ink-light" data-testid="art-point-duration-hint">
              Для арт-поинта укажите длительность смены больше 120 минут.
            </span>
          )}
        </div>
      </div>

      {/* Desktop: age/capacity. Mobile: capacity/duration/age. */}
      <div className="flex gap-3 max-md:contents" data-testid="settings-row-age-capacity">
        <div className={`flex-1 min-w-0 max-md:order-6 ${capacityHidden ? 'max-md:col-span-6' : 'max-md:col-span-4'}`}>
          <label className="text-xs font-medium text-ink-mid block mb-1">
            Возраст
          </label>
          <div
            className="w-full rounded-lg border px-3 py-2 text-sm bg-surface text-ink-light max-md:min-h-11 flex items-center"
            style={inputStyle}
            data-testid="age-display"
          >
            {ageDisplay || '—'}
          </div>
        </div>
        {/* GH #595 §4.2: при 2+ локациях поле скрыто — умолчание берёт каждый зал */}
        {!capacityHidden && (
          <div className="flex-1 min-w-0 max-md:order-4 max-md:col-span-4">
            <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="settings-capacity">
              {isMobile ? 'Мест' : 'Вместимость'}
            </label>
            {/* GH #551: границы 0–99 (0 = «запись закрыта» — легальное значение,
                прежний min 1 снят); состояние поля number | '' — пустое никогда
                не превращается в 0 (гейт живёт во вкладках-обёртках). */}
            <input
              id="settings-capacity"
              type="number"
              min={0}
              max={99}
              className={inputClass}
              style={inputStyle}
              value={values.capacity}
              onChange={(e) => onCapacityChange(e.target.value)}
              disabled={disabled}
              data-testid={testIds?.capacity ?? 'input-capacity'}
            />
            {includesArtPoint && (
              <span className="mt-1 block text-xs text-ink-light" data-testid="art-point-capacity-hint">
                Вместимость стола не ограничивает учёт визитов.
              </span>
            )}
          </div>
        )}
      </div>

      {/* GH #595 §4.2: подсказка вместо скрытого поля вместимости; aria-live —
          задизейбленная кнопка не анонсирует причину скринридеру. */}
      {capacityHidden && capacityHint && (
        <p data-testid={testIds?.capacityHint} aria-live="polite" className="text-xs max-md:order-7 max-md:col-span-12">
          {capacityHint}
        </p>
      )}

      {/* Tariffs */}
      {selectedService?.tariffs && selectedService.tariffs.length > 0 && (
        <div className="space-y-1 max-md:order-10 max-md:col-span-12" data-testid={testIds?.tariffs}>
          <span className="text-xs font-medium text-ink-mid">Тарифы:</span>
          {selectedService.tariffs.map((tariff) => (
            <div key={tariff.id} className="flex items-center justify-between text-sm px-2 py-1 bg-surface rounded">
              <span className="text-ink-mid">{tariff.title}</span>
              <span className="font-medium text-ink">{tariff.price.toLocaleString('ru-RU')} ₽</span>
            </div>
          ))}
        </div>
      )}

      {/* Row 5: Master + Location */}
      <div className="flex gap-3 max-md:contents" data-testid="settings-row-master-location">
        <div className="flex-1 min-w-0 max-md:order-9 max-md:col-span-12">
          <label className="text-xs font-medium text-ink-mid block mb-1" htmlFor="settings-master">
            Мастер
          </label>
          <MasterPicker
            masters={masters}
            value={values.masterId}
            onChange={(value) => onMasterChange(value)}
            className={`${inputClass} appearance-none`}
            disabled={disabled}
            containerTestId={testIds?.masterContainer}
          />
        </div>
        <div className="flex-1 min-w-0 max-md:order-8 max-md:col-span-12" data-testid="select-location">
          {locationField.mode === 'multi' ? (
            /* GH #595 §4.1: create — группа чекбоксов; имя группы через
               <fieldset><legend>, каждая строка — настоящий <label> (без
               дублирующего aria-label); состав/порядок — справочник locations
               (как у комбобокса), пока не загружен — группа пуста. */
            <fieldset
              data-testid={testIds?.locationContainer}
              className="rounded-lg border border-line px-3 pb-2 pt-1.5"
            >
              <legend className="px-1 text-xs font-medium text-ink-mid">Локация</legend>
              <ul className="space-y-0.5">
                {locations.map((loc) => (
                  <li key={loc.id}>
                    <label className="flex cursor-pointer items-center gap-2 py-0.5 text-sm text-ink max-md:min-h-11 max-md:py-2">
                      <input
                        type="checkbox"
                        data-testid="create-location-check"
                        className="accent-brand max-md:h-6 max-md:w-6"
                        checked={locationField.ids.includes(loc.id)}
                        onChange={() => locationField.onToggle(loc.id)}
                        disabled={disabled}
                      />
                      <span className="truncate">{loc.kind === 'art_point' ? `Арт-поинт · ${loc.title}` : loc.title}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          ) : (
            <>
              <label className="text-xs font-medium text-ink-mid block mb-1">
                Локация
              </label>
              <Combobox
                clearLabel="Выберите"
                value={values.locationId}
                options={locationOptions}
                onChange={(v) => locationField.onLocationChange(v)}
                className={inputClass}
                ariaLabel="Локация"
                disabled={disabled}
                containerTestId={testIds?.locationContainer}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
