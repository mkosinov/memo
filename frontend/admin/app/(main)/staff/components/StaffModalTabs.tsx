'use client';

import { useRef } from 'react';

export type StaffTab = 'staff' | 'master' | 'access';
const TABS: Array<{ id: StaffTab; label: string }> = [
  { id: 'staff', label: 'Сотрудник' },
  { id: 'master', label: 'Мастер' },
  { id: 'access', label: 'Доступ' },
];

export function StaffModalTabs({ active, onChange }: { active: StaffTab; onChange: (tab: StaffTab) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusTab = (index: number) => refs.current[index]?.focus();
  return (
    <div role="tablist" aria-label="Разделы карточки сотрудника" className="grid grid-cols-3 border-b px-2">
      {TABS.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => { refs.current[index] = node; }}
          type="button"
          role="tab"
          id={`staff-tab-${tab.id}`}
          aria-controls={`staff-panel-${tab.id}`}
          aria-selected={active === tab.id}
          tabIndex={active === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            let next: number | null = null;
            if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
            if (event.key === 'ArrowLeft') next = (index + TABS.length - 1) % TABS.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = TABS.length - 1;
            if (next !== null) { event.preventDefault(); focusTab(next); }
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onChange(tab.id); }
          }}
          className="min-h-11 border-b-2 px-2 text-sm font-medium"
          style={{ borderColor: active === tab.id ? 'var(--brand)' : 'transparent', color: active === tab.id ? 'var(--brand)' : 'var(--ink-light)' }}
        >{tab.label}</button>
      ))}
    </div>
  );
}
