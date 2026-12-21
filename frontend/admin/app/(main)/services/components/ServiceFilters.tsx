'use client';

import React, { useCallback, useRef, useState } from 'react';
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback';
import type { MaterialResponse } from '@memo/api-client';

interface ServiceFiltersProps {
  search: string;
  status: string;
  onSearchChange: (v: string) => void;
  onStatusChange: (v: string) => void;
  onReset: () => void;
  /**
   * Material filter (GH #223 T7, spec §8) — optional so the shared bar keeps
   * serving MaterialsTable (no material filter there). Options come from the
   * ACTIVE materials list (useMaterialsRaw → /all?status=active); '' = «все»
   * and omits material_id from the server query.
   */
  materials?: MaterialResponse[];
  materialFilter?: string;
  onMaterialFilterChange?: (v: string) => void;
}

export function ServiceFilters({
  search,
  status,
  onSearchChange,
  onStatusChange,
  onReset,
  materials,
  materialFilter,
  onMaterialFilterChange,
}: ServiceFiltersProps) {
  // GH #239 — SSE invalidation can refetch the ACTIVE materials dict at any
  // moment, dropping an externally-archived material from the options while
  // its filter is still applied (links survive archive, spec §5). Without a
  // placeholder the controlled select silently DISPLAYS «все» while the list
  // stays filtered by the archived id — a lying UI. Keep the selection
  // visible (marked archived); it disappears naturally once the filter is
  // cleared (the '' value always matches the «все» option).
  const selectedMissing =
    !!materialFilter && !(materials ?? []).some((m) => m.id === materialFilter);

  // GH #840: local draft echoes keystrokes instantly while the send to
  // onSearchChange (→ URL ?q= → GET) is debounced 300 мс — the clients /
  // records filters precedent. Every letter used to navigate the URL and
  // refetch immediately. dirtyRef: while the user typed ahead, the armed
  // send is authoritative over an externally-changed committed value.
  const [draft, setDraft] = useState(search);
  const [prevCommitted, setPrevCommitted] = useState(search);
  const dirtyRef = useRef(false);
  const { debounced: debouncedSearch, cancel: cancelSearch } = useDebouncedCallback(
    (value: string) => {
      dirtyRef.current = false; // our send fired — the landing commit is expected
      onSearchChange(value);
    },
    300,
  );

  // Render-adjust (react.dev "adjust state during render"): a committed
  // search changed externally (reset, URL ?q=, restore) and the user has NOT
  // typed since our last send → sync the draft and cancel the armed timer.
  if (search !== prevCommitted) {
    setPrevCommitted(search);
    if (!dirtyRef.current) {
      setDraft(search);
      cancelSearch();
    }
  }

  const handleReset = useCallback(() => {
    cancelSearch();
    dirtyRef.current = false;
    setDraft('');
    onReset();
  }, [cancelSearch, onReset]);

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1">
        <label
          className="text-xs font-medium"
          style={{ color: 'var(--ink-light)' }}
        >
          Поиск
        </label>
        <input
          type="text"
          value={draft}
          onChange={(e) => {
            const value = e.target.value;
            setDraft(value);
            dirtyRef.current = true;
            debouncedSearch(value);
          }}
          placeholder="Название..."
          className="rounded-lg border px-2 py-1.5 text-xs"
          style={{
            borderColor: 'var(--line)',
            color: 'var(--ink-mid)',
            backgroundColor: 'var(--white)',
          }}
          aria-label="Поиск по названию"
        />
      </div>
      {onMaterialFilterChange && (
        <div className="flex flex-col gap-1">
          <label
            className="text-xs font-medium"
            style={{ color: 'var(--ink-light)' }}
          >
            Материал
          </label>
          <select
            value={materialFilter ?? ''}
            onChange={(e) => onMaterialFilterChange(e.target.value)}
            className="rounded-lg border px-2 py-1.5 text-xs"
            style={{
              borderColor: 'var(--line)',
              color: 'var(--ink-mid)',
              backgroundColor: 'var(--white)',
            }}
            aria-label="Фильтр по материалу"
          >
            <option value="">все</option>
            {selectedMissing && (
              <option value={materialFilter}>Материал в архиве</option>
            )}
            {(materials ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label
          className="text-xs font-medium"
          style={{ color: 'var(--ink-light)' }}
        >
          Статус
        </label>
        <select
          value={status}
          onChange={(e) => onStatusChange(e.target.value)}
          className="rounded-lg border px-2 py-1.5 text-xs"
          style={{
            borderColor: 'var(--line)',
            color: 'var(--ink-mid)',
            backgroundColor: 'var(--white)',
          }}
          aria-label="Фильтр по статусу"
        >
          <option value="active">Активные</option>
          <option value="all">Все</option>
          <option value="archived">Архив</option>
        </select>
      </div>
      <button
        onClick={handleReset}
        className="px-3 py-1.5 text-xs font-medium transition-colors rounded-lg"
        style={{ color: 'var(--brand)', border: '1px solid var(--brand)' }}
      >
        Сбросить
      </button>
    </div>
  );
}
