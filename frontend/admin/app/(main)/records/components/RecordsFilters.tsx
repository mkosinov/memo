'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRecords } from '@/contexts/RecordsContext';
import { displayMasterName } from '@/lib/utils';
import { StatusFiltersPicker } from '@/app/components/shared/StatusFiltersPicker';
import { Combobox, type ComboboxOption } from '@/app/components/shared/Combobox';
import { useLocationsRaw } from '@/hooks/useLocations';
import { useServicesRaw } from '@/hooks/useServices';
import { useMastersRaw } from '@/hooks/useMasters';
import type { VisitStatus } from '@memo/domain';

interface RecordsFiltersProps {
  locationId: string;
  serviceId: string;
  masterId: string;
  /** VisitStatus | '' (#480 §3.4) — '' = «Все статусы». */
  status: VisitStatus | '';
  search: string;
  onLocationChange: (v: string) => void;
  onServiceChange: (v: string) => void;
  onMasterChange: (v: string) => void;
  onStatusChange: (v: VisitStatus | '') => void;
  onSearchChange: (v: string) => void;
  onReset: () => void;
}

export function RecordsFilters({
  locationId,
  serviceId,
  masterId,
  status,
  search,
  onLocationChange,
  onServiceChange,
  onMasterChange,
  onStatusChange,
  onSearchChange,
  onReset,
}: RecordsFiltersProps) {
  // #349 Task 7: the date inputs write the URL period through the page's
  // SINGLE writer — the context (RecordsProvider → useRecordsUrlState), no
  // private hook instance. dateFrom/dateTo are the EFFECTIVE display values
  // (defaults for absent sides); an untouched ABSENT side stays absent (the
  // deliberate half-filter): handlers pass explicitTo/explicitFrom (null →
  // ''), NOT the defaulted display value. Gate B: the write is a push.
  const { dateFrom, dateTo, explicitFrom, explicitTo, setPeriod } = useRecords();

  // Selection data owned by this component (GH #213 §6.4, R2): the shared RAW
  // hooks (#140) on the CANONICAL keys — TanStack dedupes with every other
  // ['locations']/['services']/['masters'] consumer. Raw shapes keep the
  // `!archived` filter and name/title/first_name labels verbatim (the domain
  // hooks' transforms would drop `archived`).
  const { data: locations = [] } = useLocationsRaw();
  const { data: services = [] } = useServicesRaw();
  const { data: masters = [] } = useMastersRaw();

  const locationList = locations.filter(l => !l.archived);
  const serviceList = services.filter(s => !s.archived);
  // GH #266: the /masters view is acting-only server-side (masters.is_active
  // = true) — no client `!archived` filter (the view shape carries no
  // `archived`; an archived master simply leaves the list, S2).
  const masterList = masters;

  // GH #214 Task 8 (§6 rows 10-12): option arrays per spec §6.2 — queries,
  // keys and the `!archived` filters above are unchanged; only the control
  // swaps. Master label unifies to «Фамилия Имя» (§6.1) + swatch from color.
  const locationOptions: ComboboxOption[] = locationList.map((l) => ({
    value: l.id,
    label: l.title,
    searchText: `${l.title} ${l.short_title ?? ''}`.trim(),
  }));
  const serviceOptions: ComboboxOption[] = serviceList.map((s) => ({
    value: s.id,
    label: s.title,
  }));
  const masterOptions: ComboboxOption[] = masterList.map((m) => ({
    value: m.id,
    label: displayMasterName(m),
    color: m.color,
  }));

  // GH #212 Task 12 — search input: local draft echoes keystrokes instantly
  // while typing is debounced 300ms before reaching onSearchChange →
  // context setFilters({ search }) → server ?q=. Mirrors DataTable's
  // draft+debounce pattern (spec §6.7). External `search` changes (e.g. the
  // reset button clearing it) sync the draft and cancel a pending debounce.
  const [draft, setDraft] = useState(search);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setDraft(search);
    cancelTimer();
  }, [search, cancelTimer]);

  // No stale onSearchChange after unmount.
  useEffect(() => () => cancelTimer(), [cancelTimer]);

  const handleSearchChange = (value: string) => {
    setDraft(value);
    cancelTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onSearchChange(value);
    }, 300);
  };

  // Reset = today's behavior: remove BOTH period params AND clear the other
  // filters (via the page's onReset → context resetFilters).
  const handleReset = () => {
    onReset();
    setPeriod('', '');
  };

  // #808 (spec «Записи (/records)»): below Tailwind md the bar collapses into
  // a disclosure section, COLLAPSED by default. The collapsedness is
  // SESSION-ONLY useState — never written to the URL or any storage (a
  // reload starts collapsed again); the applied filter VALUES keep flowing
  // through the URL adapter exactly as before. Mechanism = CSS scoping, not
  // a useIsMobile branch: the toggle is `md:hidden`, the collapsed panel is
  // `max-md:hidden` (inert at md+ — the desktop toolbar tree stays
  // visually identical) and a phone paints the collapsed section from the
  // first CSS paint, before/independent of hydration (no desktop-bar flash).
  const [mobileOpen, setMobileOpen] = useState(false);

  // The count the component already knows: the five filter props + the URL
  // period (either explicit side counts the period as ONE applied filter).
  const appliedCount =
    [locationId, serviceId, masterId, status, search].filter((v) => v !== '').length +
    (explicitFrom || explicitTo ? 1 : 0);

  // Desktop: the same flex-wrap bar the toolbar row hosted before #808
  // (class moved verbatim from the former root). Below md: hidden while
  // collapsed, plain when open.
  const panelClasses = mobileOpen
    ? 'flex flex-wrap items-end gap-3'
    : 'flex flex-wrap items-end gap-3 max-md:hidden';

  return (
    <div data-testid="records-filters" className="flex flex-col gap-2">
      <button
        type="button"
        data-testid="records-filters-toggle"
        onClick={() => setMobileOpen((open) => !open)}
        aria-expanded={mobileOpen}
        aria-controls="records-filters-panel"
        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border px-4 text-sm font-medium transition-colors md:hidden"
        style={{ color: 'var(--brand)', borderColor: 'var(--brand)', backgroundColor: 'var(--white)' }}
      >
        {appliedCount > 0 ? `Фильтры · ${appliedCount}` : 'Фильтры'}
      </button>

      <div
        id="records-filters-panel"
        data-testid="records-filters-panel"
        className={panelClasses}
      >
          <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Поиск</label>
          <input
            type="text"
            value={draft}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Клиент или услуга..."
            className="rounded-lg border px-2 py-1.5 text-xs"
            style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)', backgroundColor: 'var(--white)' }}
            aria-label="Поиск по клиенту или услуге"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Дата от</label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setPeriod(e.target.value, explicitTo ?? '')}
            className="rounded-lg border px-2 py-1.5 text-xs"
            style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)', backgroundColor: 'var(--white)' }}
            aria-label="Фильтр по дате от"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Дата до</label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setPeriod(explicitFrom ?? '', e.target.value)}
            className="rounded-lg border px-2 py-1.5 text-xs"
            style={{ borderColor: 'var(--line)', color: 'var(--ink-mid)', backgroundColor: 'var(--white)' }}
            aria-label="Фильтр по дате до"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Локация</label>
          <Combobox
            clearLabel="Все локации"
            value={locationId}
            options={locationOptions}
            onChange={(v) => onLocationChange(v)}
            className="rounded-lg border px-2 py-1.5 text-xs"
            ariaLabel="Фильтр по локации"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Услуга</label>
          <Combobox
            clearLabel="Все услуги"
            value={serviceId}
            options={serviceOptions}
            onChange={(v) => onServiceChange(v)}
            className="rounded-lg border px-2 py-1.5 text-xs"
            ariaLabel="Фильтр по услуге"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Мастер</label>
          <Combobox
            clearLabel="Все мастера"
            value={masterId}
            options={masterOptions}
            onChange={(v) => onMasterChange(v)}
            className="rounded-lg border px-2 py-1.5 text-xs"
            ariaLabel="Фильтр по мастеру"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium" style={{ color: 'var(--ink-light)' }}>Статус</label>
          <StatusFiltersPicker
            value={status === '' ? null : status}
            onChange={(v) => onStatusChange(v ?? '')}
            size="md"
            testIdPrefix="records-filters-status"
          />
        </div>

        <button
          onClick={handleReset}
          className="px-3 py-1.5 text-xs font-medium transition-colors rounded-lg"
          style={{ color: 'var(--brand)', border: '1px solid var(--brand)' }}
        >
          Сбросить
        </button>
      </div>
    </div>
  );
}
