'use client';

import { useRef } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: string;
}

/**
 * Accessible tab strip (#845 Task 4): the WAI-ARIA tablist used by the staff
 * card modal, shared with «Мои данные». Arrow keys / Home / End move focus;
 * Enter and Space select. IDs are `${idPrefix}-tab-${id}` and
 * `${idPrefix}-panel-${id}`, so a panel can link itself with aria-controls.
 */
export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
  ariaLabel,
  idPrefix,
  className,
}: {
  tabs: ReadonlyArray<TabItem<T>>;
  active: T;
  onChange: (tab: T) => void;
  ariaLabel: string;
  idPrefix: string;
  className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusTab = (index: number) => refs.current[index]?.focus();
  return (
    <div role="tablist" aria-label={ariaLabel} className={className}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => { refs.current[index] = node; }}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${tab.id}`}
          data-testid={`${idPrefix}-tab-${tab.id}`}
          aria-controls={`${idPrefix}-panel-${tab.id}`}
          aria-selected={active === tab.id}
          tabIndex={active === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            let next: number | null = null;
            if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
            if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = tabs.length - 1;
            if (next !== null) { event.preventDefault(); focusTab(next); }
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onChange(tab.id); }
          }}
          className="min-h-11 border-b-2 px-2 text-sm font-medium"
          style={{
            borderColor: active === tab.id ? 'var(--brand)' : 'transparent',
            color: active === tab.id ? 'var(--brand)' : 'var(--ink-light)',
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
