'use client';

import React from 'react';

export interface Tab {
  id: string;
  label: React.ReactNode;
  sublabel?: React.ReactNode;
  color?: string;
}

interface TabNavProps {
  tabs: Tab[];
  activeTab: string;
  onTabChange: (id: string) => void;
  /** Optional — hidden when absent (create mode renders no «+ Запись»). */
  onAddClick?: () => void;
  /**
   * Extra classes on the root (#808 acceptance: create mode passes
   * max-md:hidden — a single-tab strip adds nothing on a phone, the modal
   * title already says what the tab said).
   */
  className?: string;
  /**
   * #808 (owner request 18.12): mobile tab mode — the strip is a fixed row of
   * equal underline tabs («Записи» / «Настройка») that always fits the phone
   * width: no per-record tabs, no horizontal scroll, no separate add-button
   * section. Owner request 18.12 (round 17): tabs, not filled buttons — the
   * active tab is brand text on a brand underline sitting on the strip's
   * bottom line. Desktop (md+) keeps the sidebar strip.
   */
  fixedRow?: boolean;
}

export function TabNav({ tabs, activeTab, onTabChange, onAddClick, className, fixedRow }: TabNavProps) {
  return (
    <div
      data-testid="tab-nav"
      className={`flex flex-col w-44 border-r shrink-0
                 max-md:flex-row max-md:w-full max-md:border-r-0 max-md:border-b${className ? ` ${className}` : ''}`}
      style={{ borderColor: 'var(--line)', backgroundColor: 'var(--surface)' }}
    >
      <div
        className={
          fixedRow
            ? 'flex flex-row flex-1'
            : 'flex flex-col gap-0.5 p-1.5 flex-1 overflow-y-auto max-md:flex-row max-md:overflow-x-auto max-md:overflow-y-hidden max-md:items-stretch'
        }
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => onTabChange(tab.id)}
            data-testid={tab.id === 'settings' ? 'tab-settings' : `tab-${tab.id}`}
            className={
              fixedRow
                ? `flex-1 min-w-0 flex items-center justify-center px-2 py-2.5 text-sm transition-colors max-md:min-h-11 max-md:whitespace-nowrap border-b-2 -mb-px ${
                    activeTab === tab.id
                      ? 'border-brand text-brand font-medium'
                      : 'border-transparent text-ink-mid'
                  }`
                : `text-left px-3 py-2 rounded-lg text-sm transition-colors
                        max-md:min-h-11 max-md:flex max-md:items-center max-md:whitespace-nowrap max-md:shrink-0 ${
                    activeTab === tab.id
                      ? 'bg-brand text-white font-medium'
                      : 'text-ink-mid hover:bg-white/60'
                  }`
            }
          >
            <div className="truncate">{tab.label}</div>
            {tab.sublabel && (
              <div
                className={`text-xs truncate mt-0.5 ${
                  activeTab === tab.id ? 'text-white/70' : 'text-ink-light'
                }`}
              >
                {tab.sublabel}
              </div>
            )}
          </button>
        ))}
      </div>

      {/* Add button at bottom — height matches ClientTab footer (py-3 + text content).
          Hidden in fixedRow mode: «Записать» is one of the three row buttons. */}
      {onAddClick && !fixedRow && (
        <div
          className="px-4 py-3 border-t max-md:border-t-0 max-md:border-l max-md:px-2 max-md:py-1.5 max-md:flex max-md:items-center"
          style={{ borderColor: 'var(--line)' }}
        >
          <button
            onClick={onAddClick}
            aria-label="Добавить запись"
            data-testid="tab-add"
            className="w-full flex items-center justify-center gap-1 h-5 text-sm
                       max-md:h-11 max-md:min-w-11 max-md:px-3
                       text-ink-light hover:bg-white/60 hover:text-brand transition-colors"
          >
            + Запись
          </button>
        </div>
      )}
    </div>
  );
}
